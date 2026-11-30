/**
 * The dashboard server: serves the page and the records from your own machine, and takes what
 * the page sends: a status change, an answer to an open question, your daily policy, the
 * schedule. It listens on localhost only, answers only its own page, and takes a change only with
 * the token it gave that page when it started.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { z } from "zod";
import { DAILY, FUNDED, LIVE, PATHS, PACE_PRESETS, REPORT, ROOT, jevEndpoint, writerBackend } from "../config.js";
import { loadQueue, mutateQueue, Response as ReplyKind, RUN_OWNED, updateEntry } from "../jobs/queue.js";
import { loadRows, saveRows, upsertEntry } from "../log/csv.js";
import { loadDaily, localDay, requestStop, stopRequested } from "../run/daily.js";
import { recordReplies, settleReview } from "../run/inbox.js";
import { gmailClient } from "../mail/gmail.js";
import { readInbox } from "../mail/status.js";
import { loadPolicy, Policy } from "../run/policy.js";
import { installSchedule, nextRun, removeSchedule, scheduleStatus } from "../run/schedule.js";
import { acquireRun, currentRun, withStore, writeAtomic } from "../util/store.js";
import { buildByHand, buildCompanies, buildOutreach, buildQueue, buildReport, StatusChange, type OutreachSort } from "./data.js";
import { isPreconditionError } from "./httpErrors.js";
import { loadAnalytics, recordFeedback } from "../run/analytics.js";
import { writerStatus } from "../writer/harness.js";
import { DELIVERY_TIERS, OUTREACH_STATUSES, XOutreachFile, XWatchlistFile, type PublicPerson } from "../sources/xSchema.js";
import { loadOutreach, mutateOutreach, saveOutreachCsv } from "../sources/xDiscover.js";
import { findContacts, normalizeDomain } from "../outreach/findContacts.js";
import { researchCompany } from "../outreach/research.js";
import { checkDraft, draftEmail } from "../outreach/draftEmail.js";
import { deliver } from "../outreach/delivery.js";
import { verifyOutreachTarget } from "../outreach/verify.js";
import { evalOutreachDraft } from "../outreach/evalDraft.js";
import { runOutreach } from "../outreach/autoSend.js";
import { outreachSearch } from "../outreach/search.js";
import { runGullyhire } from "../sources/gullyhire.js";
import { draftPlaybook } from "../outreach/playbookDraft.js";
import { findPeopleFor, loadDiscoverMeta, recordPackRun, runDorkPack, searchStatus } from "../sources/searchDorks.js";
import { runFundedRadar } from "../sources/fundedStartups.js";
import { buildNeeds, saveAnswers, showForm, Stale } from "./needs.js";
import { writeBackAnswers } from "../browser/writeBack.js";
import { reportPage } from "./page.js";
import { loadProfile, ProfileSchema } from "../profile/schema.js";
import { defaultStore } from "../accounts/secrets.js";
import { discover } from "../discover.js";
import { addJob } from "../jobs/addJob.js";
import { JevClient } from "../jev/client.js";
import { loadTargets, TargetFile } from "../sources/companiesTarget.js";
import { pipeline, submitAndRecord, takeJobs } from "../run/pipeline.js";
import { emit, subscribe } from "../run/events.js";
import { listJobs, startJob } from "../run/jobs.js";
import { bothLocal, closeRunnerChrome, releaseDecision, releaseWriter } from "../util/gpuSlot.js";
import { listTargets, Page } from "../browser/cdp.js";

/** Applies one change from the page: the queue entry and the record row both move. A job a live run is working on is refused. */
export function applyStatusChange(c: StatusChange, files: { queue?: string; rows?: string } = {}): { company: string; title: string } {
  return withStore(() => {
    const e = mutateQueue((q) => {
      const was = q.entries.find((x) => x.job.id === c.id);
      if (c.status && was && RUN_OWNED.includes(was.status) && currentRun()) throw new Busy(`a run is working on ${was.job.company} right now`);
      // The page may be old: a status is changed only from the one the person was looking at.
      if (c.status && was && c.was !== undefined && c.was !== was.status) throw new Busy(`${was.job.company} changed since this page was loaded. Nothing was changed. Reload the page.`);
      return updateEntry(q, c.id, {
        ...(c.status ? { status: c.status, statusReason: c.reason ?? null, waitingFor: null } : {}),
        ...(c.notes !== undefined ? { notes: c.notes } : {}),
        ...(c.status === "applied" ? { appliedAt: new Date().toISOString() } : {}),
      });
    }, files.queue);
    saveRows(upsertEntry(loadRows(files.rows), e, c.notes !== undefined ? { Notes: c.notes } : {}), files.rows);
    return { company: e.job.company, title: e.job.title };
  });
}

/** A change that cannot be made now because a run owns the job. */
export class Busy extends Error {}

/** What the Automation screen shows: the policy, the fixed limits, the schedule and its next run, and today's runs. */
export function automation(now = new Date()) {
  const schedule = scheduleStatus();
  let policy: Policy | null = null;
  let policyError = "";
  try {
    policy = loadPolicy();
  } catch (err) {
    policyError = err instanceof Error ? err.message : String(err);
  }
  return {
    policy,
    policyError,
    defaults: Policy.parse({}),
    limits: { maxTarget: DAILY.maxTarget, perBoard: DAILY.perBoard, perEmployerPerDay: DAILY.perEmployerPerDay, gapMinutes: DAILY.gapMs.map((ms) => ms / 60_000), maxMinutes: DAILY.maxMinutes },
    schedule: { on: schedule.installed && schedule.loaded, at: schedule.at ?? DAILY.at, next: schedule.installed && schedule.at ? (nextRun(schedule.at, now)?.toISOString() ?? null) : null },
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    today: loadDaily(localDay(now)),
    /** True while a daily run is working, and whether it was asked to stop after its current application. */
    running: (currentRun()?.command ?? "").startsWith("daily"),
    stopAsked: stopRequested(),
  };
}

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let body = "";
    req.on("data", (d: Buffer) => {
      body += d.toString();
      if (body.length > 100_000) reject(new Error("too large"));
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });

const send = (res: ServerResponse, status: number, type: string, body: string | Buffer) => {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
};

/**
 * True for a request from the dashboard's own page: the Host is this server on this machine, and
 * a request that names where it came from (every POST from a browser does) names this server too.
 */
export function fromThisPage(req: Pick<IncomingMessage, "headers">, port: number): boolean {
  const here = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!here.includes(String(req.headers.host ?? ""))) return false;
  const origin = req.headers.origin;
  return origin === undefined || here.some((h) => origin === `http://${h}`);
}

/** True when a request carries the token this server gave its page. */
export function hasToken(req: Pick<IncomingMessage, "headers">, token: string): boolean {
  const given = Buffer.from(String(req.headers["x-jev-token"] ?? ""));
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}

const Answers = z.object({ id: z.string().min(1).max(64), answers: z.array(z.object({ question: z.string().min(1).max(700), answer: z.string().min(1).max(4000), remember: z.boolean().default(false) })).min(1).max(30) });
const LiveAnswers = z.object({ id: z.string().min(1).max(64), answers: z.array(z.object({ question: z.string().min(1).max(700), answer: z.string().min(1).max(4000) })).min(1).max(30) });
const Show = z.object({ id: z.string().min(1).max(64) });
const Schedule = z.object({ on: z.boolean(), at: z.string().max(5).optional() });
const MailAnswer = z.object({ id: z.string().min(1).max(128), jobId: z.string().max(64).optional(), kind: ReplyKind.optional() });
const OutreachChange = z.object({ id: z.string().min(1).max(512), status: z.enum(OUTREACH_STATUSES) });
const OutreachAdd = z.object({ input: z.string().min(1).max(4000), company: z.string().max(120).optional(), email: z.string().email().optional(), note: z.string().max(500).optional() });
const OutreachId = z.object({ id: z.string().min(1).max(512), roleUrl: z.string().url().max(2000).optional() });
const OutreachDraftRequest = z.object({ id: z.string().min(1).max(512), kind: z.enum(["initial", "followup"]), subject: z.string().min(1).max(300).optional(), body: z.string().min(1).max(5000).optional(), approved: z.boolean().optional() });
const OutreachDeliver = z.object({ id: z.string().min(1).max(512), tier: z.enum(DELIVERY_TIERS), to: z.string().email().optional(), subject: z.string().min(1).max(300).optional(), body: z.string().min(1).max(5000).optional(), markSent: z.boolean().optional(), inReplyTo: z.string().max(300).optional(), references: z.string().max(300).optional() });
const DiscoverRequest = z.object({ source: z.enum(["all", "greenhouse", "lever", "ashby", "yc", "indiaLists", "remoteApis", "jobswithpay"]).default("all"), company: z.string().min(1).max(120).optional(), limit: z.number().int().min(1).max(200).optional() });
const CompanyRequest = z.object({ action: z.enum(["add", "toggle"]), ats: z.enum(["greenhouse", "lever", "ashby"]).optional(), slug: z.string().min(1).max(120), company: z.string().min(1).max(120).optional(), region: z.string().max(120).optional() });
const AddJobRequest = z.object({ url: z.string().url().max(2000) });
const FillRequest = z.object({ ids: z.array(z.string().min(1).max(64)).max(50).optional(), count: z.number().int().min(1).max(25).optional(), mode: z.enum(["manual", "auto", "hands_free"]).optional(), resume: z.enum(["default", "go"]).optional() });
const ApproveRequest = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(50) });
const SendRequest = z.object({ ids: z.array(z.string().min(1).max(64)).max(50).optional() });
const ProfileRequest = z.object({ section: z.enum(["profile", "bank", "voice", "policy", "targets"]), value: z.unknown() });

const UI_DIST = path.join(ROOT, "ui", "dist");

/** Serves the built React app when present. Static paths are confined to ui/dist. */
function serveUi(res: ServerResponse, pathname: string, token: string, dist: string = UI_DIST): boolean {
  const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  const file = path.resolve(dist, rel);
  if (!existsSync(dist) || !file.startsWith(path.resolve(dist) + path.sep)) return false;
  if (!existsSync(file) || !statSync(file).isFile()) return false;
  const body = readFileSync(file);
  if (file.endsWith(".html")) {
    const html = body.toString("utf8").replace("__JEV_TOKEN__", token);
    send(res, 200, "text/html; charset=utf-8", html);
  } else {
    const type = file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : file.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
    send(res, 200, type, body);
  }
  return true;
}

/** Starts the server and returns the address it listens on. */
export function startReportServer(port: number = REPORT.port, uiDist: string = UI_DIST, onServer?: (server: ReturnType<typeof createServer>) => void): Promise<string> {
  const token = randomBytes(24).toString("hex");
  const json = (res: ServerResponse, body: unknown, status = 200) => send(res, status, "application/json", JSON.stringify(body));
  const liveClients = new Set<ServerResponse>();
  let stopScreencast: (() => Promise<void>) | undefined;
  subscribe((event) => {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of liveClients) client.write(line);
  });
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      // Only this machine's own page may talk to the server: a web page elsewhere must not be able to read the records or change anything.
      if (!fromThisPage(req, port)) return send(res, 403, "text/plain", "forbidden");
      if (req.method === "GET") {
        if (url.pathname === "/") {
          if (serveUi(res, "/", token, uiDist)) return;
          return send(res, 200, "text/html; charset=utf-8", reportPage(null, token));
        }
        if (url.pathname.startsWith("/api/")) {
          // API routes continue below; static assets are served only from ui/dist.
        } else if (serveUi(res, url.pathname, token, uiDist)) return;
        if (url.pathname === "/api/live/stream") {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
          res.write(": connected\n\n");
          liveClients.add(res);
          if (!stopScreencast) {
            const targets = (await listTargets()) ?? [];
            const page = targets[0] ? await Page.attach(targets[0]) : null;
            if (page) stopScreencast = await page.startScreencast((frame) => emit({ type: "frame", data: frame.data, url: frame.url, jobId: "", at: new Date().toISOString() }));
          }
          const heartbeat = setInterval(() => res.write(": ping\n\n"), LIVE.heartbeatMs);
          res.on("close", () => {
            clearInterval(heartbeat);
            liveClients.delete(res);
            if (!liveClients.size && stopScreencast) {
              void stopScreencast();
              stopScreencast = undefined;
            }
          });
          return;
        }
        if (url.pathname === "/api/engine/status") {
          const rows = loadRows();
          const today = localDay(new Date());
          let reachable = false;
          try {
            const r = await fetch(jevEndpoint(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "probe", state: "ok", questions: { ok: { type: "noul", instructions: "Is the text ok?" } } }), signal: AbortSignal.timeout(2500) });
            reachable = r.status < 500;
          } catch {
            reachable = false;
          }
          const sentToday = rows.filter((r) => r["Applied On"].slice(0, 10) === today).length;
          return json(res, {
            decisionServer: { reachable, endpoint: jevEndpoint() }, writer: writerBackend(), gpu: { bothLocal: bothLocal() },
            pace: loadPolicy()?.pace ?? null, preset: loadPolicy()?.pace ? PACE_PRESETS[loadPolicy()?.pace as keyof typeof PACE_PRESETS] : null,
            today: { sent: sentToday, limit: loadPolicy()?.target ?? DAILY.target }, run: currentRun(), jobs: listJobs(),
            // No key value is ever returned: only whether one is configured and how much is used.
            search: searchStatus(),
            funded: { includeBootstrapped: FUNDED.includeBootstrapped, feeds: [...FUNDED.feeds.map((f) => f.name), "entrackr"] },
            discoverMeta: loadDiscoverMeta(),
          });
        }
        if (url.pathname === "/api/jobs") return json(res, listJobs());
        if (url.pathname === "/api/analytics") return json(res, loadAnalytics());
        if (url.pathname === "/api/writer/status") return json(res, await writerStatus({ policy: loadPolicy() ?? undefined }));
        if (url.pathname === "/api/profile") {
          return json(res, {
            profile: loadProfile(),
            bank: existsSync(PATHS.bank) ? JSON.parse(readFileSync(PATHS.bank, "utf8")) : {},
            voice: existsSync(PATHS.voice) ? readFileSync(PATHS.voice, "utf8") : "",
            policy: loadPolicy(),
            targets: existsSync(PATHS.companiesTarget) ? JSON.parse(readFileSync(PATHS.companiesTarget, "utf8")) : {},
          });
        }
        const resumeMatch = /^\/api\/resume\/(default|go)$/.exec(url.pathname);
        if (resumeMatch) {
          const profile = loadProfile();
          const file = resumeMatch[1] === "go" ? profile.resumeVariants?.go?.path : profile.resume.path;
          if (!file || !existsSync(file)) return send(res, 404, "text/plain", "no such resume");
          return send(res, 200, "application/pdf", readFileSync(file));
        }
        const report = () => ({ ...buildReport(loadRows()), run: currentRun() });
        if (url.pathname === "/api/data" || url.pathname === "/api/report") return json(res, report());
        if (url.pathname === "/api/companies") return json(res, { boards: buildCompanies(loadRows()), ycSlugs: loadTargets().ycSlugs });
        if (url.pathname === "/api/watchlist") {
          let watch = XWatchlistFile.parse({});
          if (existsSync(PATHS.xWatchlist)) {
            try { watch = XWatchlistFile.parse(JSON.parse(readFileSync(PATHS.xWatchlist, "utf8"))); } catch { watch = XWatchlistFile.parse({}); }
          }
          return json(res, watch);
        }
        if (url.pathname === "/api/needs") return json(res, buildNeeds(loadQueue().entries));
        if (url.pathname === "/api/queue") return json(res, buildQueue(loadQueue().entries));
        if (url.pathname === "/api/outreach") {
          const sort = (url.searchParams.get("sort") ?? "score") as OutreachSort;
          const allowed: OutreachSort[] = ["score", "status", "updated", "lastContacted", "followUps"];
          return json(res, buildOutreach(PATHS.outreach, allowed.includes(sort) ? sort : "score", url.searchParams.get("status") ?? ""));
        }
        if (url.pathname === "/api/hand") return json(res, buildByHand(loadRows()));
        if (url.pathname === "/api/automation") return json(res, automation());
        return send(res, 404, "text/plain", "not found");
      }
      if (req.method !== "POST") return send(res, 405, "text/plain", "not allowed");
      // A change needs the token the page was given, as JSON: a form on another site can send neither.
      if (!hasToken(req, token)) return send(res, 403, "text/plain", "forbidden");
      if (!/^application\/json/.test(String(req.headers["content-type"] ?? ""))) return send(res, 415, "text/plain", "send JSON");
      const body: unknown = JSON.parse(await readBody(req));
      const bad = (e: z.ZodError) => json(res, { error: e.issues.map((i) => i.message).join("; ") }, 400);
      if (url.pathname === "/api/status") {
        const p = StatusChange.safeParse(body);
        if (!p.success) return bad(p.error);
        // The page says which status it was showing, so an old page cannot move a job that has moved on.
        if (p.data.status && p.data.was === undefined) return json(res, { error: "say which status the job had" }, 400);
        const changed = applyStatusChange(p.data);
        console.log(`${changed.company} | ${changed.title} → ${p.data.status ?? "notes"}`);
        return json(res, { ok: true });
      }
      if (url.pathname === "/api/answer") {
        const p = Answers.safeParse(body);
        if (!p.success) return bad(p.error);
        const saved = saveAnswers(p.data.id, p.data.answers);
        console.log(`${saved.company} | ${saved.title} → answered, back in the queue${saved.kept ? ` (${saved.kept} kept for other forms)` : ""}`);
        return json(res, { ok: true });
      }
      if (url.pathname === "/api/write") {
        const p = LiveAnswers.safeParse(body);
        if (!p.success) return bad(p.error);
        const live = await writeBackAnswers(p.data.id, p.data.answers);
        if (live.written) return json(res, { ok: true, via: "live" });
        // A closed tab is normal after a phased run: save the answer and let the next apply fill it.
        const saved = saveAnswers(p.data.id, p.data.answers.map((a) => ({ ...a, remember: false })));
        console.log(`${saved.company} | ${saved.title} → answer queued (${live.failed[0] ?? "form not open"})`);
        return json(res, { ok: true, via: "queue" });
      }
      if (url.pathname === "/api/feedback") {
        const p = z.object({ id: z.string().min(1).max(64), verdict: z.enum(["correct", "wrong_geo", "too_senior", "wrong_stack", "wrong_field"]) }).safeParse(body);
        if (!p.success) return bad(p.error);
        recordFeedback(p.data.id, p.data.verdict);
        return json(res, { ok: true });
      }
      if (url.pathname === "/api/gullyhire") {
        const job = startJob("gullyhire", async () => {
          const result = await runGullyhire({ limit: 30 });
          emit({ type: "job", jobId: job.id, state: "gullyhire complete", at: new Date().toISOString() });
          return { jobs: result.jobs.length, companies: result.companies.length, seeds: result.seeds, hand: result.hand };
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/discover/dorks") {
        const p = z.object({ pack: z.enum(["india_roles", "global_remote", "email_hiring"]).default("india_roles") }).safeParse(body);
        if (!p.success) return bad(p.error);
        const job = startJob("dorks", async () => {
          const { results, routed } = await runDorkPack(p.data.pack);
          const counts = {
            queued: routed.queued, companiesAdded: routed.slugs, outreachAdded: routed.leads,
            peopleAdded: routed.people, skipped: 0, queriesUsed: 1,
          };
          recordPackRun(p.data.pack, counts);
          emit({ type: "job", jobId: job.id, state: "dorks complete", counts, pack: p.data.pack, at: new Date().toISOString() });
          return { found: results.length, ...routed, ...counts };
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/outreach/funded") {
        const p = z.object({
          limit: z.number().int().min(1).max(40).optional(),
          enrich: z.boolean().default(true),
          resolveDomains: z.boolean().default(false),
        }).safeParse(body);
        if (!p.success) return bad(p.error);
        const job = startJob("funded", async () => {
          const summary = await runFundedRadar({
            profile: loadProfile(), jev: new JevClient(),
            ...(p.data.limit !== undefined ? { limit: p.data.limit } : {}),
            enrich: p.data.enrich, resolveDomains: p.data.resolveDomains,
          });
          const counts = {
            queued: 0, companiesAdded: summary.boards, outreachAdded: summary.leads,
            peopleAdded: 0, skipped: summary.screened - summary.kept, queriesUsed: 0,
          };
          recordPackRun("funded", counts);
          emit({ type: "job", jobId: job.id, state: "funded complete", counts, pack: "funded", at: new Date().toISOString() });
          return { ...summary, ...counts };
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/outreach/find-people") {
        const p = z.object({ id: z.string().min(1).max(512) }).safeParse(body);
        if (!p.success) return bad(p.error);
        const lead = loadOutreach().entries.find((e) => e.id === p.data.id);
        if (!lead) return send(res, 404, "text/plain", "no such lead");
        const job = startJob("find-people", async () => {
          const found = await findPeopleFor(lead.company ?? lead.domain ?? "", lead.domain);
          const people: PublicPerson[] = found.people;
          let added = 0;
          mutateOutreach((list) => {
            const entry = list.entries.find((e) => e.id === p.data.id);
            if (entry) {
              for (const person of people) {
                if (entry.people.some((x) => x.profileUrl === person.profileUrl)) continue;
                entry.people.push(person);
                added++;
              }
              entry.updatedAt = new Date().toISOString();
            }
            return list.entries;
          });
          saveOutreachCsv(loadOutreach().entries);
          const counts = { queued: 0, companiesAdded: 0, outreachAdded: 0, peopleAdded: added, skipped: people.length - added, queriesUsed: found.queriesUsed };
          emit({ type: "job", jobId: job.id, state: "people found", counts, at: new Date().toISOString() });
          return { people, ...counts };
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/outreach/set-domain") {
        const p = z.object({ id: z.string().min(1).max(512), domain: z.string().min(3).max(200) }).safeParse(body);
        if (!p.success) return bad(p.error);
        const lead = loadOutreach().entries.find((e) => e.id === p.data.id);
        if (!lead) return send(res, 404, "text/plain", "no such lead");
        const domain = normalizeDomain(p.data.domain);
        const job = startJob("set-domain", async () => {
          const scans = await findContacts([domain]);
          const scan = scans[0];
          const brief = await researchCompany(domain);
          let added = 0;
          mutateOutreach((list) => {
            const entry = list.entries.find((e) => e.id === p.data.id);
            if (entry) {
              if (!entry.domain) added = 1;
              entry.domain = domain;
              entry.contacts = scan?.contacts ?? [];
              entry.people = scan?.people ?? [];
              entry.researchBrief = brief;
              entry.updatedAt = new Date().toISOString();
            }
            return list.entries;
          });
          saveOutreachCsv(loadOutreach().entries);
          const counts = { queued: 0, companiesAdded: 0, outreachAdded: added, peopleAdded: scan?.people.length ?? 0, skipped: 0, queriesUsed: 0 };
          emit({ type: "job", jobId: job.id, state: "domain enriched", counts, at: new Date().toISOString() });
          return { domain, contacts: scan?.contacts.length ?? 0, people: scan?.people.length ?? 0, ...counts };
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/outreach/add") {
        const p = OutreachAdd.safeParse(body);
        if (!p.success) return bad(p.error);
        const job = startJob("outreach-add", async () => {
          const scans = await findContacts(p.data.input);
          const at = new Date().toISOString();
          for (const scan of scans) {
            const brief = await researchCompany(scan.domain);
            const id = `domain:${scan.domain}`;
            mutateOutreach((list) => {
              const entry = XOutreachFile.parse({ version: 1, entries: [{
                id, tweetUrl: `https://${scan.domain}`, founderHandle: p.data.company ?? scan.domain, company: p.data.company ?? scan.domain,
                domain: scan.domain, sourceKind: "manual_domain", contacts: scan.contacts, people: scan.people, atsLinks: scan.atsLinks,
                researchBrief: brief, email: p.data.email, roleSummary: p.data.note ?? "", status: "new", discoveredAt: at, updatedAt: at,
              }] }).entries[0]!;
              const i = list.entries.findIndex((e) => e.id === id);
              if (i >= 0) list.entries[i] = { ...entry, status: list.entries[i]?.status ?? "new" };
              else list.entries.push(entry);
              return list.entries;
            });
          }
          saveOutreachCsv(loadOutreach().entries);
          return scans.map((s) => s.domain);
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/outreach/find") {
        const p = OutreachId.safeParse(body);
        if (!p.success) return bad(p.error);
        const lead = loadOutreach().entries.find((e) => e.id === p.data.id);
        if (!lead) return send(res, 404, "text/plain", "no such lead");
        const job = startJob("outreach-find", async () => {
          const scans = await findContacts(lead.domain ?? lead.company ?? "");
          const scan = scans[0];
          if (scan) mutateOutreach((list) => {
            const e = list.entries.find((x) => x.id === p.data.id);
            if (e) { e.contacts = scan.contacts; e.people = scan.people; e.updatedAt = new Date().toISOString(); }
            return list.entries;
          });
          saveOutreachCsv(loadOutreach().entries);
          return scan?.domain ?? "";
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/outreach/research") {
        const p = OutreachId.safeParse(body);
        if (!p.success) return bad(p.error);
        const lead = loadOutreach().entries.find((e) => e.id === p.data.id);
        if (!lead) return send(res, 404, "text/plain", "no such lead");
        const job = startJob("outreach-research", async () => {
          const brief = await researchCompany(lead.domain ?? lead.company ?? "", p.data.roleUrl);
          mutateOutreach((list) => {
            const e = list.entries.find((x) => x.id === p.data.id);
            if (e) { e.researchBrief = brief; e.updatedAt = new Date().toISOString(); }
            return list.entries;
          });
          saveOutreachCsv(loadOutreach().entries);
          return brief;
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/outreach/search") {
        const p = z.object({ pack: z.enum(["all", "email_hiring", "funded", "local"]).default("all") }).safeParse(body);
        if (!p.success) return bad(p.error);
        const job = startJob("outreach-search", async () => {
          const result = await outreachSearch(p.data.pack);
          emit({ type: "job", jobId: job.id, state: "search only complete", at: new Date().toISOString() });
          return result;
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/outreach/harness") {
        const p = z.object({ id: z.string().min(1).max(64) }).safeParse(body);
        if (!p.success) return bad(p.error);
        const lead = loadOutreach().entries.find((e) => e.id === p.data.id);
        if (!lead) return send(res, 404, "text/plain", "no such lead");
        const job = startJob("outreach-harness", async () => {
          const result = await draftPlaybook(lead, loadProfile(), { policy: loadPolicy() ?? undefined });
          if (result.ok) {
            mutateOutreach((list) => {
              const e = list.entries.find((x) => x.id === lead.id);
              if (e) { e.draft = result.draft; e.sendStatus = "drafted"; e.updatedAt = new Date().toISOString(); }
              return list.entries;
            });
            saveOutreachCsv(loadOutreach().entries);
          }
          return { ok: result.ok, reason: result.ok ? undefined : result.reason, template: result.template, provider: result.outcome?.provider };
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/outreach/verify") {
        const p = z.object({ id: z.string().min(1).max(64) }).safeParse(body);
        if (!p.success) return bad(p.error);
        const all = loadOutreach().entries;
        const lead = all.find((e) => e.id === p.data.id);
        if (!lead) return send(res, 404, "text/plain", "no such lead");
        const result = await verifyOutreachTarget(lead, all);
        mutateOutreach((list) => {
          const e = list.entries.find((x) => x.id === p.data.id);
          if (e) { e.mxStatus = result.mxStatus; e.mxCheckedAt = new Date().toISOString(); }
          return list.entries;
        });
        saveOutreachCsv(loadOutreach().entries);
        return json(res, result);
      }
      if (url.pathname === "/api/outreach/eval") {
        const p = z.object({ id: z.string().min(1).max(64) }).safeParse(body);
        if (!p.success) return bad(p.error);
        const lead = loadOutreach().entries.find((e) => e.id === p.data.id);
        if (!lead) return send(res, 404, "text/plain", "no such lead");
        if (!lead.draft) return send(res, 400, "text/plain", "write a draft for this lead first");
        let jev: JevClient;
        try { jev = new JevClient(); }
        catch (err) { return send(res, 400, "text/plain", err instanceof Error ? err.message : String(err)); }
        const draftEval = await evalOutreachDraft(lead, loadProfile(), jev);
        return json(res, { ok: true, draftEval });
      }
      if (url.pathname === "/api/outreach/run") {
        const p = z.object({ dry: z.boolean().default(false), count: z.number().int().min(1).max(25).optional() }).safeParse(body);
        if (!p.success) return bad(p.error);
        const job = startJob("outreach", async () => {
          const summary = await runOutreach({
            ...(p.data.dry ? { dry: true } : {}),
            ...(p.data.count !== undefined ? { count: p.data.count } : {}),
          });
          emit({ type: "job", jobId: job.id, state: "outreach complete", counts: { drafted: summary.drafted, sent: summary.sent, held: summary.held.length }, at: new Date().toISOString() });
          return summary;
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/outreach/draft") {
        const p = OutreachDraftRequest.safeParse(body);
        if (!p.success) return bad(p.error);
        const lead = loadOutreach().entries.find((e) => e.id === p.data.id);
        if (!lead) return send(res, 404, "text/plain", "no such lead");
        const profile = loadProfile();
        let subject = p.data.subject ?? "";
        let draftBody = p.data.body ?? "";
        let resumeVariant = lead.resumeVariant;
        if (!subject || !draftBody) {
          const draft = await draftEmail({ kind: p.data.kind, company: lead.company ?? lead.domain ?? "", contactName: lead.contacts[0]?.name, roleSummary: lead.roleSummary, brief: lead.researchBrief, funding: lead.funding, previousSubject: lead.followUps.at(-1)?.subject, previousAt: lead.followUps.at(-1)?.sentAt }, profile);
          subject = draft.subject;
          draftBody = draft.body;
          resumeVariant = draft.resumeVariant;
        }
        checkDraft({ subject, body: draftBody }, profile, p.data.kind, { funding: lead.funding, brief: lead.researchBrief });
        mutateOutreach((list) => {
          const e = list.entries.find((x) => x.id === p.data.id);
          if (e) {
            e.draft = { subject, body: draftBody, kind: p.data.kind, createdAt: new Date().toISOString(), approved: p.data.approved ?? false };
            e.resumeVariant = resumeVariant; e.sendStatus = "drafted"; e.updatedAt = new Date().toISOString();
          }
          return list.entries;
        });
        saveOutreachCsv(loadOutreach().entries);
        return json(res, { ok: true, subject, body: draftBody, resumeVariant });
      }
      if (url.pathname === "/api/outreach/deliver") {
        const p = OutreachDeliver.safeParse(body);
        if (!p.success) return bad(p.error);
        const result = await deliver({ id: p.data.id, tier: p.data.tier, to: p.data.to ?? "", subject: p.data.subject ?? "", body: p.data.body ?? "", markSent: p.data.markSent, inReplyTo: p.data.inReplyTo, references: p.data.references }, {}, { store: defaultStore() });
        return json(res, { ok: true, ...result });
      }
      if (url.pathname === "/api/outreach") {
        const p = OutreachChange.safeParse(body);
        if (!p.success) return bad(p.error);
        const entries = mutateOutreach((list) => {
          const found = list.entries.find((e) => e.id === p.data.id);
          if (!found) return list.entries;
          found.status = p.data.status;
          found.updatedAt = new Date().toISOString();
          return list.entries;
        });
        saveOutreachCsv(entries);
        console.log(`outreach ${p.data.id} → ${p.data.status}`);
        return json(res, { ok: true });
      }
      if (url.pathname === "/api/discover") {
        const p = DiscoverRequest.safeParse(body);
        if (!p.success) return bad(p.error);
        const job = startJob("discover", async () => discover(loadProfile(), new JevClient(), { ...(p.data.limit !== undefined ? { limit: p.data.limit } : {}), log: (line) => emit({ type: "job", jobId: job.id, state: line.slice(0, 200), at: new Date().toISOString() }) }));
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/companies") {
        const p = CompanyRequest.safeParse(body);
        if (!p.success) return bad(p.error);
        const file = PATHS.companiesTarget;
        withStore(() => {
          let target: z.infer<typeof TargetFile> = TargetFile.parse({});
          if (existsSync(file)) {
            try { target = TargetFile.parse(JSON.parse(readFileSync(file, "utf8"))); } catch { target = TargetFile.parse({}); }
          }
          const found = target.boards.find((b) => b.slug.toLowerCase() === p.data.slug.toLowerCase());
          if (p.data.action === "toggle" && found) found.region = found.region ? "" : "enabled";
          if (p.data.action === "add" && !found && p.data.ats) target.boards.push({ ats: p.data.ats, slug: p.data.slug, company: p.data.company ?? p.data.slug, region: p.data.region ?? "" });
          writeAtomic(file, JSON.stringify(target, null, 2));
        });
        return json(res, { ok: true });
      }
      if (url.pathname === "/api/jobs/add") {
        const p = AddJobRequest.safeParse(body);
        if (!p.success) return bad(p.error);
        const entry = await addJob(new JevClient(), loadProfile(), p.data.url);
        return json(res, { ok: true, jobId: entry.job.id });
      }
      if (url.pathname === "/api/apply/fill") {
        const p = FillRequest.safeParse(body);
        if (!p.success) return bad(p.error);
        const job = startJob("apply-fill", async () => {
          const release = acquireRun("api-fill");
          try {
            const entries = takeJobs(p.data.ids ?? [], { count: p.data.count ?? 1, dry: false });
            return pipeline(entries, { submit: false, dry: false, fresh: false, quiet: true, mode: p.data.mode ?? "manual", phase: "fill" });
          } finally {
            release();
          }
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/apply/approve" || url.pathname === "/api/apply/undo") {
        const p = ApproveRequest.safeParse(body);
        if (!p.success) return bad(p.error);
        const approve = url.pathname.endsWith("approve");
        mutateQueue((q) => {
          for (const e of q.entries) if (p.data.ids.includes(e.job.id)) e.approvedAt = approve ? new Date().toISOString() : null;
          return q;
        });
        return json(res, { ok: true });
      }
      if (url.pathname === "/api/apply/send") {
        const p = SendRequest.safeParse(body);
        if (!p.success) return bad(p.error);
        const job = startJob("apply-send", async () => {
          const release = acquireRun("api-send");
          try {
            const jev = new JevClient();
            const ids = p.data.ids ?? loadQueue().entries.filter((e) => e.approvedAt && !["applied", "submission_unknown"].includes(e.status)).map((e) => e.job.id);
            const sent: string[] = [];
            for (const id of ids) if (await submitAndRecord(jev, id, false)) sent.push(id);
            return { sent };
          } finally {
            release();
          }
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/profile") {
        const p = ProfileRequest.safeParse(body);
        if (!p.success) return bad(p.error);
        withStore(() => {
          if (p.data.section === "profile") writeAtomic(PATHS.profile, JSON.stringify(ProfileSchema.parse(p.data.value), null, 2) + "\n");
          else if (p.data.section === "bank") writeAtomic(PATHS.bank, JSON.stringify(z.record(z.string(), z.string()).parse(p.data.value), null, 2) + "\n");
          else if (p.data.section === "voice") writeAtomic(PATHS.voice, z.string().min(1).parse(p.data.value));
          else if (p.data.section === "policy") writeAtomic(PATHS.policy, JSON.stringify(Policy.parse(p.data.value), null, 2) + "\n");
          else writeAtomic(PATHS.companiesTarget, JSON.stringify(TargetFile.parse(p.data.value), null, 2) + "\n");
        });
        return json(res, { ok: true });
      }
      if (url.pathname === "/api/show") {
        const p = Show.safeParse(body);
        if (!p.success) return bad(p.error);
        return json(res, { ok: await showForm(p.data.id) });
      }
      if (url.pathname === "/api/policy") {
        const p = Policy.safeParse(body);
        if (!p.success) return bad(p.error);
        writeAtomic(PATHS.policy, JSON.stringify(p.data, null, 2) + "\n");
        console.log("daily policy saved");
        return json(res, { ok: true });
      }
      if (url.pathname === "/api/schedule") {
        const p = Schedule.safeParse(body);
        if (!p.success) return bad(p.error);
        if (p.data.on) {
          if (!loadPolicy()) return json(res, { error: "save your daily rules first" }, 400);
          const s = installSchedule(p.data.at ?? DAILY.at);
          console.log(`daily run scheduled at ${s.at}`);
        } else {
          removeSchedule();
          console.log("daily run schedule removed");
        }
        return json(res, { ok: true });
      }
      if (url.pathname === "/api/stop") {
        requestStop();
        console.log("the daily run was asked to stop after its current application");
        return json(res, { ok: true });
      }
      if (url.pathname === "/api/gpu/release") {
        await releaseWriter();
        await releaseDecision();
        console.log("the local GPU slot was released from the dashboard");
        return json(res, { ok: true });
      }
      if (url.pathname === "/api/chrome/close") {
        await closeRunnerChrome();
        console.log("the runner's Chrome was closed from the dashboard");
        return json(res, { ok: true });
      }
      if (url.pathname === "/api/inbox/check") {
        const client = gmailClient(defaultStore());
        if (!client) return json(res, { error: "Gmail is not connected. Connect it with npx jev gmail connect" }, 400);
        const job = startJob("inbox-check", async () => {
          const placed = await readInbox(client, new JevClient(), loadQueue().entries, { outreach: loadOutreach().entries });
          const summary = recordReplies(placed, { outreach: PATHS.outreach, outreachCsv: PATHS.outreachCsv });
          emit({ type: "job", jobId: job.id, state: "replies checked", at: new Date().toISOString() });
          return summary;
        });
        return json(res, { ok: true, jobId: job.id });
      }
      if (url.pathname === "/api/mail") {
        const p = MailAnswer.safeParse(body);
        if (!p.success) return bad(p.error);
        return json(res, { ok: settleReview(p.data.id, p.data.jobId && p.data.kind ? { jobId: p.data.jobId, kind: p.data.kind } : null) });
      }
      send(res, 404, "text/plain", "not found");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Expected configuration/precondition failures are client errors, not server crashes.
      const precondition = isPreconditionError(message);
      const status = err instanceof Busy || err instanceof Stale ? 409 : precondition ? 422 : 500;
      json(res, { error: message, ...(precondition ? { code: "precondition_failed" } : {}) }, status);
    }
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      onServer?.(server);
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}
