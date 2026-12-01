/**
 * What the dashboard shows: every record as one list of plain rows, and the totals above them.
 * Pure over the rows, so the same numbers come out of a test and of the page.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { PATHS, REPORT } from "../config.js";
import { QueueStatus } from "../jobs/queue.js";
import { parseCsv, statusKeyOf, takehomeRecords, toRecord, type Row } from "../log/csv.js";
import { XOutreachFile, type FundingInfo } from "../sources/xSchema.js";
import { loadTargets } from "../sources/companiesTarget.js";
import { loadReport } from "../browser/report.js";
import type { QueueEntry } from "../jobs/queue.js";
import { safeUrl } from "../util/redact.js";

/** One job as the page shows it. status_key is the status itself; status is the words in the record. */
export type ReportRow = ReturnType<typeof toRecord> & { takehome_link: string; status_key: string };

export type OutreachView = {
  id: string; tweetUrl: string; founderHandle: string; company: string; domain: string; sourceKind: string;
  email: string; dmMethod: string;
  contacts: {
    email: string; roleKind: string; sourceUrl: string;
    discoveredVia?: string; evidenceSource?: string; confidence?: number; mxStatus?: string;
  }[];
  people: { name: string; title: string; profileUrl: string; platform: string; roleKind: string }[];
  atsLinks: string[];
  researchBrief: string; resumeVariant: string; draftSubject: string; draftBody: string; draftApproved: boolean;
  sendStatus: string; followUpCount: number; lastContactedAt: string; threadId: string;
  mxStatus: string; mxCheckedAt: string;
  draftEval: { passed: boolean; deterministicPassed: boolean; kevPassed: boolean; kevReasons: string[]; reasons: string[]; scores: Record<string, number>; evaluatedAt: string } | null;
  templateUsed: string; writerUsed: string; playbookGate: string;
  rfcMessageId: string;
  funding: FundingInfo | null;
  followUps: { sentAt: string; subject: string; deliveryTier: string; messageId?: string; threadId?: string }[];
  roleSummary: string; score: number; status: string; replyKind: string; replySnippet: string; updatedAt: string;
};
export type OutreachSort = "score" | "status" | "updated" | "lastContacted" | "followUps";
export type ByHandView = { id: string; company: string; role: string; link: string; reason: string; source: string; fit: string; status: string };
export type CompanyView = { company: string; ats: string; slug: string; region: string; openRoles: number; source: "target" | "discovered" };
export type QueueView = {
  id: string; company: string; title: string; url: string; ats: string; location: string;
  status: string; statusReason: string; fit: number | null; matchBand: string; approved: boolean;
  updatedAt: string; appliedAt: string; answers: { question: string; answer: string }[];
  fields: { label: string; shown: string; note: string; action: string; required: boolean }[];
  leftBlank: string[]; missingRequired: string[]; ready: boolean; resumeVariant: string;
};

export type Report = {
  rows: ReportRow[];
  outreach: OutreachView[];
  byHand: ByHandView[];
  totals: { applied: number; appliedToday: number; unconfirmed: number; waitingForYou: number; leftForYou: number; queued: number; skipped: number; considered: number };
  byStatus: Record<string, number>;
  byBoard: Record<string, number>;
  byDay: { day: string; applied: number }[];
  generatedAt: string;
};

/** Outreach entries are sorted by score, then by most recent update. URLs are sanitized for the page. */
export function buildOutreach(file = PATHS.outreach, sort: OutreachSort = "score", status = ""): OutreachView[] {
  let entries: XOutreachFile = XOutreachFile.parse({});
  if (existsSync(file)) {
    try {
      entries = XOutreachFile.parse(JSON.parse(readFileSync(file, "utf8")));
    } catch {
      entries = XOutreachFile.parse({});
    }
  }
  const key = (e: OutreachView): string | number => {
    if (sort === "status") return e.status;
    if (sort === "updated") return e.updatedAt;
    if (sort === "lastContacted") return e.lastContactedAt || "";
    if (sort === "followUps") return e.followUpCount;
    return e.score;
  };
  return entries.entries
    .filter((e) => !status || e.status === status)
    .map((e) => ({
      id: e.id, tweetUrl: safeUrl(e.tweetUrl), founderHandle: e.founderHandle.replace(/^@/, ""),
      company: e.company ?? "", domain: e.domain ?? "", sourceKind: e.sourceKind,
      email: e.email ?? "", dmMethod: e.dmMethod ?? "",
      contacts: e.contacts.map((c) => ({
        email: c.email, roleKind: c.roleKind, sourceUrl: c.sourceUrl,
        ...(c.discoveredVia ? { discoveredVia: c.discoveredVia } : {}),
        ...(c.evidenceSource ? { evidenceSource: c.evidenceSource } : {}),
        ...(c.confidence !== undefined ? { confidence: c.confidence } : {}),
        ...(c.mxStatus ? { mxStatus: c.mxStatus } : {}),
      })),
      people: e.people.map((p) => ({ name: p.name, title: p.title ?? "", profileUrl: p.profileUrl, platform: p.platform, roleKind: p.roleKind })),
      atsLinks: e.atsLinks,
      researchBrief: e.researchBrief ? `${e.researchBrief.companySummary} ${e.researchBrief.productNotes}`.trim().slice(0, 400) : "",
      resumeVariant: e.resumeVariant, draftSubject: e.draft?.subject ?? "", draftBody: e.draft?.body ?? "", draftApproved: e.draft?.approved ?? false,
      sendStatus: e.sendStatus, followUpCount: e.followUpCount, lastContactedAt: e.lastContactedAt ?? "", threadId: e.threadId ?? "",
      mxStatus: e.mxStatus ?? "unchecked", mxCheckedAt: e.mxCheckedAt ?? "",
      draftEval: e.draftEval ?? null, rfcMessageId: e.rfcMessageId ?? "",
      templateUsed: e.draft?.templateUsed ?? "", writerUsed: e.draft?.writerUsed ?? "",
      // A deterministic failure is unsendable in every mode; a quality shortfall is only a review
      // flag, because in manual mode the draft still goes to Gmail for the person to polish.
      playbookGate: !e.draft ? "no draft" : e.draftEval ? (e.draftEval.passed ? "pass" : e.draftEval.deterministicPassed ? "review" : "hold") : "pending",
      funding: e.funding ?? null,
      followUps: e.followUps.map((f) => ({ sentAt: f.sentAt, subject: f.subject, deliveryTier: f.deliveryTier, ...(f.messageId ? { messageId: f.messageId } : {}), ...(f.threadId ? { threadId: f.threadId } : {}) })),
      roleSummary: e.roleSummary, score: e.score ?? 0, status: e.status,
      replyKind: e.replyKind ?? "", replySnippet: e.replySnippet ?? "", updatedAt: e.updatedAt,
    }))
    .sort((a, b) => {
      const av = key(a);
      const bv = key(b);
      const primary = typeof av === "number" && typeof bv === "number" ? bv - av : String(bv).localeCompare(String(av));
      if (primary) return primary;
      // Funded rounds rank ahead of bootstrapped leads, and both ahead of unfunded leads.
      const rank = (e: OutreachView) => !e.funding ? 2 : e.funding.stage === "bootstrapped" ? 1 : 0;
      return rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt);
    });
}

const PortalRow = z.object({
  Company: z.string().default(""), "Role / Title": z.string().default(""), "Job Link": z.string().default(""),
  Source: z.string().default(""), Reason: z.string().default(""), "Fit Score": z.string().default(""),
});

/** Partial matches and assisted portal CSV rows, kept clearly labelled for the person to apply to. */
export function buildByHand(rows: Row[], dir = PATHS.imports): ByHandView[] {
  const out: ByHandView[] = [];
  for (const r of rows) {
    const reason = r["Skip Reason"] || r["App. Status"].replace(/^[^:]*:\s*/, "");
    if (/^partial match:/.test(reason) || LEFT_FOR_YOU.includes(statusKeyOf(r["App. Status"]) ?? "")) {
      out.push({
        id: r["Job ID"], company: r.Company, role: r["Role / Title"], link: safeUrl(r["Job Link"]),
        reason, source: r.ATS || "queue", fit: r["Fit Score"], status: r["App. Status"],
      });
    }
  }
  if (existsSync(dir)) {
    for (const name of readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".csv")).sort()) {
      const table = parseCsv(readFileSync(path.join(dir, name), "utf8"));
      const [header = [], ...body] = table;
      for (const cells of body) {
        const raw: Record<string, string> = {};
        header.forEach((h, i) => { raw[h] = cells[i] ?? ""; });
        const parsed = PortalRow.safeParse(raw);
        if (!parsed.success || !(raw.Company || raw["Role / Title"])) continue;
        const p = parsed.data;
        out.push({
          id: `${name}:${p["Job Link"]}`, company: p.Company, role: p["Role / Title"],
          link: safeUrl(p["Job Link"]), reason: p.Reason || `imported from ${name}`,
          source: p.Source || path.basename(name, ".csv"), fit: p["Fit Score"], status: "by hand",
        });
      }
    }
  }
  return out.sort((a, b) => (Number(b.fit) || 0) - (Number(a.fit) || 0) || a.company.localeCompare(b.company));
}

/** The review queue: plain fields plus the last fill's verified values. A missing report is not an error. */
export function buildQueue(entries: QueueEntry[], report: typeof loadReport = loadReport): QueueView[] {
  return entries.map((e) => {
    let fields: QueueView["fields"] = [];
    let leftBlank: string[] = [];
    let missingRequired: string[] = [];
    let ready = false;
    let resumeVariant = "default";
    try {
      const r = report(e.job.id);
      fields = [...r.earlier, ...r.fields].map((f) => ({ label: f.label, shown: f.shown, note: f.note ?? "", action: f.action, required: f.required }));
      leftBlank = r.leftBlank.map((f) => f.label);
      missingRequired = r.missingRequired;
      ready = r.ready;
      resumeVariant = r.resumeVariant ?? "default";
    } catch {
      /* no fill report yet: the queue entry still has its own facts */
    }
    return {
      id: e.job.id, company: e.job.company, title: e.job.title, url: safeUrl(e.job.url),
      ats: e.job.ats, location: e.job.locations.join(", "),
      status: e.status, statusReason: e.statusReason ?? "", fit: e.fit?.score ?? null,
      matchBand: e.matchBand ?? "none", approved: !!e.approvedAt,
      updatedAt: e.updatedAt, appliedAt: e.appliedAt ?? "",
      answers: e.answers.map((a) => ({ question: a.question, answer: a.answer })),
      fields, leftBlank, missingRequired, ready, resumeVariant,
    };
  });
}

/** The companies directory: seed boards plus employers seen in the record, with their queued roles. */
export function buildCompanies(rows: Row[], file = PATHS.companiesTarget): CompanyView[] {
  const out = new Map<string, CompanyView>();
  for (const b of loadTargets(file).boards) {
    out.set(b.company.trim().toLowerCase(), { company: b.company, ats: b.ats, slug: b.slug, region: b.region, openRoles: 0, source: "target" });
  }
  for (const r of rows) {
    const key = r.Company.trim().toLowerCase();
    if (!key || statusKeyOf(r["App. Status"]) !== "queued") continue;
    const found = out.get(key);
    if (found) found.openRoles += 1;
    else out.set(key, { company: r.Company, ats: r.ATS || "other", slug: "", region: r.Location || "", openRoles: 1, source: "discovered" });
  }
  return [...out.values()].sort((a, b) => b.openRoles - a.openRoles || a.company.localeCompare(b.company));
}

export function buildReport(rows: Row[], today = new Date()): Report {
  const takehome = new Map(takehomeRecords(rows).map((t) => [t.job_id, t.takehome_link]));
  const all = rows.map((r) => ({ ...toRecord(r), takehome_link: takehome.get(r["Job ID"]) ?? "", status_key: statusKeyOf(r["App. Status"]) ?? "" }));
  const day = (iso: string) => iso.slice(0, 10);
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const count = (f: (r: ReportRow) => boolean) => all.filter(f).length;
  const tally = (key: (r: ReportRow) => string, only?: (r: ReportRow) => boolean) => {
    const out: Record<string, number> = {};
    for (const r of all) if (!only || only(r)) out[key(r)] = (out[key(r)] ?? 0) + 1;
    return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
  };
  const applied = all.filter((r) => r.status_key === "applied");
  const days: Record<string, number> = {};
  for (const r of applied) if (r.applied_on) days[day(r.applied_on)] = (days[day(r.applied_on)] ?? 0) + 1;
  return {
    rows: all,
    totals: {
      applied: applied.length,
      appliedToday: applied.filter((r) => day(r.applied_on) === todayKey).length,
      unconfirmed: count((r) => r.status_key === "submission_unknown"),
      waitingForYou: count((r) => r.status_key === "awaiting_user_action" || r.status_key === "awaiting_email_verification"),
      leftForYou: count((r) => LEFT_FOR_YOU.includes(r.status_key)),
      queued: count((r) => r.status_key === "queued"),
      skipped: count((r) => r.status_key === "skipped"),
      considered: all.length,
    },
    byStatus: tally((r) => r.status.replace(/:.*$/, "")),
    byBoard: tally((r) => r.ats || "other", (r) => r.status_key === "applied"),
    byDay: Object.entries(days).sort(([a], [b]) => a.localeCompare(b)).map(([d, n]) => ({ day: d, applied: n })),
    outreach: buildOutreach(),
    byHand: buildByHand(rows),
    generatedAt: new Date().toISOString(),
  };
}

/** Statuses that put a job in front of the person: on the by-hand list, or open and waiting. */
export const LEFT_FOR_YOU: readonly string[] = ["needs_review", "blocked", "login_required", "awaiting_user_action", "awaiting_email_verification", "submission_unknown"];

/** A status change sent from the page. */
export const StatusChange = z.object({
  id: z.string().min(1).max(64),
  status: QueueStatus.refine((s) => (REPORT.statuses as readonly string[]).includes(s), "not a status the page offers").optional(),
  reason: z.string().max(500).optional(),
  notes: z.string().max(2000).optional(),
  /** The status the page was showing when the person chose. A change is refused when the job has moved on since. */
  was: z.string().max(40).optional(),
});
export type StatusChange = z.infer<typeof StatusChange>;
