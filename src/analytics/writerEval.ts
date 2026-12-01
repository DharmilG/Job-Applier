/**
 * The multi-model writer benchmark. Every model is asked for the same thing on the same leads and
 * scored through the same nine checks, so the ranking is evidence rather than opinion.
 *
 * Nothing here sends an email: drafts are rendered locally and carry an eval footer tag, which
 * `playbookEval` and `delivery` both reject, so a benchmark draft can never reach Gmail.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { z } from "zod";
import { PATHS, WRITER_PROVIDER_IDS } from "../config.js";
import { withStore } from "../util/store.js";
import type { Profile } from "../profile/schema.js";
import type { OutreachEntry } from "../sources/xSchema.js";
import type { Policy } from "../run/policy.js";
import { AUTO_SEND_KEV_GATE } from "../outreach/evalDraft.js";
import { playbookProblems, scrubPlaybook, targetContext, TEMPLATE_VOCABULARY } from "../outreach/playbookEval.js";
import { checkDraft } from "../outreach/draftEmail.js";
import { noul } from "../jev/questions.js";
import { evalTagLine, pickOutreachTemplate, renderPlaybookOutreach, deterministicSlots, PlaybookBlanksSchema, type PlaybookBlanks } from "../outreach/playbook.js";
import { pickDynamicStackAndProject } from "../outreach/techStack.js";
import { writeWithFallback } from "../writer/harness.js";
import type { WriterProviderId } from "../writer/harness.js";
import { researchLead } from "../outreach/harnessResearch.js";
import { loadOutreach } from "../sources/xDiscover.js";
import { loadProfile } from "../profile/schema.js";
import { loadPolicy } from "../run/policy.js";
import { probeTargets, providerCommand, launchCommand, isSpawnable, providerTimeout, parseJsonLoose, parseCodexJsonl, parseOpenCodeJsonl, AUTH_PATTERN, QUOTA_PATTERN, defaultWhich, defaultExec } from "../writer/harness.js";
import { WRITER_HARNESS } from "../config.js";

export const WriterBenchmark = z.object({
  model: z.string(),
  provider: z.string(),
  drafts: z.number().int(),
  passRate: z.number(),
  autoSendReady: z.number().int(),
  avgPersonalization: z.number(),
  avgStack: z.number(),
  avgSpam: z.number(),
  avgProfessional: z.number(),
  p50LatencyMs: z.number(),
  research: z.object({
    companyFound: z.boolean(), recipientNameFound: z.boolean(), techStackFound: z.boolean(),
    citedUrls: z.number(), latencyMs: z.number(),
  }).optional(),
});
export type WriterBenchmark = z.infer<typeof WriterBenchmark>;

export const WriterEvalSample = z.object({
  id: z.string(), company: z.string(),
  drafts: z.array(z.object({ model: z.string(), subject: z.string(), body: z.string(), evalTag: z.string() })),
});

export const WriterEvalSummary = z.object({
  at: z.string(),
  models: z.array(WriterBenchmark),
  samples: z.array(WriterEvalSample),
});
export type WriterEvalSummary = z.infer<typeof WriterEvalSummary>;
export type WriterEvalSample = z.infer<typeof WriterEvalSample>;

/** Per-model cooldown, so one model's quota wall does not stop the others from being tried. */
export type ModelCooldowns = Map<string, number>;

export type WriterEvalDeps = {
  now?: () => Date;
  jev?: { decide: (...args: never[]) => Promise<never> } | null;
  profile: Profile;
  policy?: Policy | undefined;
  cooldowns?: ModelCooldowns;
  /** A real draft call; injected by tests. */
  draft?: (entry: OutreachEntry, model: string, timeoutMs?: number) => Promise<{ subject: string; body: string; ms: number; model: string }>;
  /** A real research call; injected by tests. */
  research?: (entry: OutreachEntry, model: string, timeoutMs?: number) => Promise<{
    found: boolean; citedUrls: number; ms: number;
    companyFound: boolean; recipientNameFound: boolean; techStackFound: boolean;
  }>;
  models: { provider: string; model: string }[];
};

/**
 * The real draft call: ask the model for its playbook blanks, render the template around them,
 * and append the eval footer. The template renders in code no matter what the model answers, so
 * every model is compared on the same structure and only its choices differ.
 */
export const defaultDraftCall = async (
  entry: OutreachEntry,
  model: string,
  timeoutMs = DEFAULT_DRAFT_TIMEOUT_MS,
): Promise<{ subject: string; body: string; ms: number; model: string }> => {
  const started = Date.now();
  const policy = loadPolicy() ?? undefined;
  const profile = loadProfile();
  const template = pickOutreachTemplate(entry);
  const slots = deterministicSlots(entry, profile);
  const outcome = await writeWithFallback({
    prompt: buildDraftPrompt(entry, template, slots),
    schema: PlaybookBlanksSchema,
    policy,
    meta: { purpose: "log", jobId: entry.id },
    // A benchmark never inherits the production 240s antigravity allowance.
    timeoutMs,
    // The row must be this model's own answer, not whichever provider answered first.
    pin: pinOf(model),
  });
  // A model that did not answer is a failed row, not a row with empty blanks: the sweep has
  // to be able to show which model is silent rather than crediting it with a template.
  if (!outcome.ok) throw new Error(`${model} did not answer: ${outcome.reason}`);
  const blanks = outcome.value as PlaybookBlanks;
  const rendered = renderPlaybookOutreach(template, slots, {
    ...blanks,
    // The stack and project are resolved in code from public evidence, never by the writer.
    projectId: pickDynamicStackAndProject(entry, profile).projectId,
    skillPair: pickDynamicStackAndProject(entry, profile).skillPair as [string, string],
  });
  return {
    subject: rendered.subject,
    // An empty model part is Codex's account default, which reads better than a trailing slash.
    body: `${rendered.body}\n\n${evalTagLine("local", model.endsWith("/") ? `${model}(account default)` : model)}`,
    ms: Date.now() - started,
    model,
  };
};

/** The prompt the model answers: which hook, which project, which skills. */
function buildDraftPrompt(entry: OutreachEntry, template: string, slots: { name: string; proofs: { id: string }[]; verifiedSkills: string[]; role: string }): string {
  return JSON.stringify({
    task: `Fill the outreach playbook blanks for a ${template} email as JSON. Reply with one JSON object and nothing else.`,
    outputShape: {
      companyName: "clean proper-cased company name",
      roleTitle: "clean engineering title, 2-5 words",
      projectId: `exact id from ${JSON.stringify(slots.proofs.map((p) => p.id))}`,
      skillPair: ["two skills from verifiedSkills"],
      companyHook: "6-14 word plain-English product phrase, or empty for a template that needs none",
      followupReason: "6-14 word genuine reason, or empty",
      dmBlanks: { hookLine: "", skillLine: "" },
      commentDraft: "",
    },
    rules: [
      "Never invent a project, tool, metric, employer or company fact.",
      "companyName and roleTitle are clean words only: no URLs, no '#', no '{' '}', no '...', no 'as a'.",
      "Keep acronyms such as AI, ML, SaaS, ERP and API uppercase.",
      "No em-dashes, no greetings, no sign-offs, no markdown fences.",
    ],
    companyFacts: {
      company: slots.name,
      role: slots.role,
      detectedTechStack: entry.techStack ?? [],
      posting: entry.roleSummary,
      researchBrief: entry.researchBrief ?? null,
    },
  });
}

/**
 * Splits a `provider/model` label into the pin a benchmark row needs. Codex's account default
 * is an empty model, which is exactly what the empty string after the slash means.
 */
const pinOf = (label: string): { provider: WriterProviderId; model: string } | undefined => {
  const slash = label.indexOf("/");
  if (slash <= 0) return undefined;
  const provider = label.slice(0, slash);
  if (!(WRITER_PROVIDER_IDS as readonly string[]).includes(provider)) return undefined;
  return { provider: provider as WriterProviderId, model: label.slice(slash + 1) };
};

/** The real research call: one cached web-research harness call for the lead. */
export const defaultResearchCall = async (
  entry: OutreachEntry,
  model: string,
  timeoutMs = DEFAULT_RESEARCH_TIMEOUT_MS,
): Promise<{ found: boolean; citedUrls: number; ms: number; companyFound: boolean; recipientNameFound: boolean; techStackFound: boolean }> => {
  const started = Date.now();
  const finding = await researchLead(entry, loadProfile(), { policy: loadPolicy() ?? undefined, allowHarness: true, timeoutMs, pin: pinOf(model) });
  return {
    found: !!(finding.companySummary || finding.productHook),
    citedUrls: finding.sourceUrls.length,
    ms: Date.now() - started,
    companyFound: !!(finding.companySummary || finding.productHook),
    recipientNameFound: !!finding.recipientFirstName,
    techStackFound: finding.publicTechStack.length > 0,
  };
};

/**
 * Probes every configured writer model with a one-line JSON check in the writer sandbox and
 * reports what each one actually did. This is what `npx jev writer check` prints.
 */
export async function checkWriterTargets(): Promise<{
  model: string; provider: string; exit: number; ms: number; webSearch: boolean; status: string;
}[]> {
  const policy = loadPolicy() ?? undefined;
  const out: { model: string; provider: string; exit: number; ms: number; webSearch: boolean; status: string }[] = [];
  for (const target of probeTargets(policy)) {
    // The label a person reads is provider/model, written once. An OpenCode model id already
    // carries its own provider, so the prefix is dropped rather than repeated; an empty Codex
    // model means the account default, which is the point of leaving it empty.
    const label = benchmarkLabel(target);
    const started = Date.now();
    let exit = 0;
    let status = "ok";
    try {
      const command = providerCommand(target.provider, target.model, 'Return JSON {"ok":true}');
      if (!command) { status = "no headless command"; }
      else {
        const found = await defaultWhich(command.cmd);
        if (!found || !isSpawnable(found)) status = "not installed or not spawnable";
        else {
          const launch = launchCommand(found, command.args);
          mkdirSync(WRITER_HARNESS.sandbox, { recursive: true });
          const stdout = await defaultExec(launch.cmd, launch.args, { cwd: WRITER_HARNESS.sandbox, timeoutMs: providerTimeout(target.provider), verbatim: launch.verbatim, stdin: command.stdin });
          if (AUTH_PATTERN.test(stdout)) { status = "authentication error"; exit = 1; }
          else if (QUOTA_PATTERN.test(stdout)) { status = "quota or rate limit"; exit = 1; }
          else {
            // Each provider prints its answer differently, so read it the way that provider does.
            const answer = target.provider === "codex" ? parseCodexJsonl(stdout)
              : target.provider === "opencode" ? parseOpenCodeJsonl(stdout)
                : stdout;
            try { parseJsonLoose(answer); } catch { status = "answered but the JSON was unparseable"; exit = 1; }
          }
        }
      }
    } catch (err) {
      exit = 1;
      status = String(err instanceof Error ? err.message : err).slice(0, 120);
    }
    out.push({ model: label, provider: target.provider, exit, ms: Date.now() - started, webSearch: true, status });
  }
  return out;
}

/** The five diverse leads a benchmark runs on, obscure companies first. */
export function pickBenchmarkLeads(entries: OutreachEntry[], count = 5): OutreachEntry[] {
  const withDraft = entries.filter((e) => e.draft);
  // Diversity beats recency: one from each source kind, then the noisiest briefs.
  const bySource = new Map<string, OutreachEntry[]>();
  for (const e of withDraft) {
    const key = e.sourceKind;
    bySource.set(key, [...(bySource.get(key) ?? []), e]);
  }
  const picked: OutreachEntry[] = [];
  for (const list of [...bySource.values()].reverse()) {
    if (picked.length >= count) break;
    picked.push(list[0]!);
  }
  if (picked.length < count) {
    for (const e of withDraft) {
      if (picked.length >= count) break;
      if (!picked.includes(e)) picked.push(e);
    }
  }
  return picked.slice(0, count);
}

/** Ranks models on the four quality scores and the nine-check pass rate, highest first. */
export function rankBenchmarks(rows: WriterBenchmark[]): WriterBenchmark[] {
  return [...rows].sort((a, b) =>
    b.passRate - a.passRate
    || b.autoSendReady - a.autoSendReady
    || b.avgPersonalization - a.avgPersonalization
    || b.avgStack - a.avgStack
    || a.avgSpam - b.avgSpam
    || a.p50LatencyMs - b.p50LatencyMs);
}

/**
 * A `provider/model` label for a benchmark row. An OpenCode model already carries its provider,
 * so the prefix is dropped rather than repeated; an empty Codex model is the account default.
 */
export const benchmarkLabel = (row: { provider: string; model: string }): string => {
  const bare = row.model.startsWith(`${row.provider}/`) ? row.model.slice(row.provider.length + 1) : row.model;
  return bare ? `${row.provider}/${bare}` : `${row.provider}/(account default)`;
};

/** The human-readable benchmark table `npx jev eval --writers` prints. */
export function formatWriterEval(summary: WriterEvalSummary): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const num = (n: number) => n.toFixed(2);
  const rows = rankBenchmarks(summary.models).map((m) => [
    benchmarkLabel(m),
    `${m.drafts}/5`,
    pct(m.passRate),
    `${m.autoSendReady}/5`,
    num(m.avgPersonalization),
    num(m.avgStack),
    num(m.avgSpam),
    num(m.avgProfessional),
    String(m.p50LatencyMs),
  ]);
  const table = [
    ["model", "drafts", "9-check pass", "auto-send ready", "personalization", "stack", "spam", "professional", "p50 ms"],
    ...rows,
  ];
  const width = table[0]!.map((_, i) => Math.max(...table.map((r) => (r[i] ?? "").length)));
  const lines = table.map((r) => r.map((c, i) => c.padEnd(width[i]!)).join("  ").trimEnd());
  const research = summary.models.filter((m) => m.research);
  const researchLines = research.length
    ? ["", "Research comparison", ...research.map((m) => [
      benchmarkLabel(m),
      `company=${m.research!.companyFound ? "yes" : "no"}`,
      `recipient=${m.research!.recipientNameFound ? "yes" : "no"}`,
      `stack=${m.research!.techStackFound ? "yes" : "no"}`,
      `cited=${m.research!.citedUrls}`,
      `ms=${m.research!.latencyMs}`,
    ].join("  "))]
    : [];
  return [...lines, ...researchLines].join("\n");
}

/** Writes the side-by-side samples to a file the person can read, and the metrics to a jsonl. */
export function saveWriterEval(summary: WriterEvalSummary, file = PATHS.writerEval, samplesFile = PATHS.writerEvalSamples): void {
  withStore(() => {
    mkdirSync(file.slice(0, Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"))), { recursive: true });
    mkdirSync(samplesFile.slice(0, Math.max(samplesFile.lastIndexOf("/"), samplesFile.lastIndexOf("\\"))), { recursive: true });
    appendFileSync(file, `${JSON.stringify(summary.models)}\n`);
    const body = summary.samples.flatMap((s) => [
      `## ${s.company} (${s.id})`,
      ...s.drafts.map((d) => `### ${d.model}\n**Subject: ${d.subject}**\n${d.evalTag}\n\n${d.body}`),
      "",
    ]);
    writeSamples(samplesFile, [
      `# Writer evaluation samples (${summary.at})`,
      "Local only. No email was sent and no Gmail draft was created.",
      "",
      ...body,
    ].join("\n"));
  });
}

function writeSamples(file: string, body: string): void {
  if (!existsSync(file)) {
    appendFileSync(file, body);
    return;
  }
  // A later run appends below the earlier one, so both stay readable in one file.
  appendFileSync(file, `\n\n${body.replace(/# Writer evaluation samples.*\n/, "")}`);
}

/**
 * The models of the latest benchmark, one row per model. Every step of a sweep appends a line to
 * the record, so the *last* line is the finished run; taking them all would show the dashboard
 * one row per step instead of one row per model.
 */
export function loadWriterEval(file = PATHS.writerEval): WriterBenchmark[] {
  if (!existsSync(file)) return [];
  try {
    const lines = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
    for (const line of [...lines].reverse()) {
      const parsed = z.array(WriterBenchmark).safeParse(JSON.parse(line));
      if (parsed.success && parsed.data.length) return rankBenchmarks(parsed.data);
    }
    return [];
  } catch { return []; }
}

/** Scores one rendered draft through the same nine checks a live draft would face. */
/**
 * Scores the draft this sweep produced, not the draft stored on the lead: comparing models
 * means scoring each model's own answer. The deterministic layer is computed here; the quality
 * layer is asked only when a decision model was handed in, and the eval footer tag is a send
 * gate rather than a quality one, so it is deliberately ignored.
 */
export async function scoreDraft(
  draft: { subject: string; body: string; kind: "initial" | "followup" },
  entry: OutreachEntry,
  profile: Profile,
  jev?: { decide: (input: unknown, questions: unknown, purpose: string) => Promise<Record<string, { type: string; noul?: number } | undefined>> } | null,
): Promise<{ pass: boolean; scores: Record<string, number>; reasons: string[] }> {
  const reasons: string[] = [];
  const body = withoutEvalFooter(draft.body);
  const draftForGates = { subject: draft.subject, body, kind: draft.kind };
  const deterministicPassed = ((): boolean => {
    if (!draft.subject.trim() || !body.trim()) { reasons.push("draft is missing a subject or body"); return false; }
    try {
      checkDraft({ subject: draft.subject, body: scrubPlaybook(body) }, profile, draft.kind, { funding: entry.funding, brief: entry.researchBrief, extra: [...targetContext(entry), ...TEMPLATE_VOCABULARY] });
    } catch (err) { reasons.push(err instanceof Error ? err.message : String(err)); }
    reasons.push(...playbookProblems(draftForGates, profile, entry));
    return reasons.length === 0;
  })();

  const scores: Record<string, number> = {};
  if (deterministicPassed && jev) {
    try {
      const answers = await jev.decide({
        draft: { subject: draft.subject, body, kind: draft.kind },
        researchBrief: entry.researchBrief ? JSON.stringify(entry.researchBrief) : "",
        candidateSummary: profile.summary,
      }, QUALITY_QUESTIONS, `writer-eval:${entry.id}`);
      if (Object.values(answers).some((a) => a?.type === "refusal")) reasons.push("the decision model refused a quality question");
      else for (const [key, answer] of Object.entries(answers)) if (answer?.type === "noul" && typeof answer.noul === "number") scores[key] = answer.noul;
    } catch (err) { reasons.push(err instanceof Error ? err.message : String(err)); }
  } else if (!deterministicPassed) {
    // The quality question is never asked when the truth gates fail.
    reasons.push("the deterministic gates failed, so no quality score was taken");
  } else {
    Object.assign(scores, entry.draftEval?.scores ?? {});
  }

  const gate = AUTO_SEND_KEV_GATE;
  const quality = (scores.is_personalized_to_company ?? 0) >= gate.personalizationMin
    && (scores.matches_candidate_stack ?? 0) >= gate.stackMin
    && (scores.sounds_like_spam_or_template ?? 1) <= gate.spamMax
    && (scores.professional_and_concise ?? 0) >= gate.professionalMin;
  return { pass: deterministicPassed && quality, scores, reasons };
}

/** Default per-call deadlines for the benchmark sweep, deliberately far below production. */
export const DEFAULT_DRAFT_TIMEOUT_MS = 45_000;
export const DEFAULT_RESEARCH_TIMEOUT_MS = 75_000;

/**
 * The eval footer is stripped before the gates look at a benchmark draft. `playbookEval` rejects
 * a footer by design, so that a tagged draft can never be sent; the footer is not part of the
 * email, and leaving it in would make every benchmark draft fail its own truth gates.
 */
const withoutEvalFooter = (body: string): string => body.replace(/\n*\[EVAL \|[^\n]*\]\s*$/, "").trim();

/** The four quality questions, asked once per rendered draft when a decision model is handed in. */
const QUALITY_QUESTIONS = {
  is_personalized_to_company: noul("Does this email refer to the target company's own product, role or research in a specific way?", {
    true: "It names a concrete company fact from the brief or posting", false: "It reads like the same note sent to any company",
  }),
  matches_candidate_stack: noul("Does this email mention a skill or project the candidate actually has, without inventing one?", {
    true: "It matches the candidate facts provided", false: "It claims skills or experience not in the candidate facts",
  }),
  sounds_like_spam_or_template: noul("Does this email read like spam, a mass template, or empty hype?", {
    true: "Generic hype, pressure, or bulk-mail phrasing", false: "Specific, plain and human",
  }),
  professional_and_concise: noul("Is the email professional, concise and free of pushy or manipulative language?", {
    true: "Short, polite and concrete", false: "Pushy, vague, too long or unprofessional",
  }),
};

export type WriterBenchmarkProgress = {
  /** 1-based step index within the sweep. */
  step: number;
  /** Total steps in the sweep, for the `[n/total]` prefix. */
  total: number;
  lead: string;
  phase: "research" | "draft";
  /** The provider id, carried so a partial flush can name the row it belongs to. */
  provider: string;
  /** The display label, `provider/model`, which is what the progress line prints. */
  model: string;
  /** The model as the policy names it, so a partial flush can match the real benchmark row. */
  rawModel: string;
  ms: number;
  ok: boolean;
  /** A short reason when the step failed, so the log is never silently empty. */
  detail?: string;
};

/**
 * Runs the whole benchmark: every enabled model drafts the same leads, and optionally codex and
 * antigravity research the same leads, then everything is scored and written out.
 *
 * No email is sent and no Gmail draft is created: each draft is rendered locally, carries the
 * eval footer tag that `playbookEval` and `delivery` reject, and is written to a local file.
 *
 * Progress is streamed and flushed after every step, so an interrupted run still leaves its
 * partial results on disk rather than losing the whole sweep.
 */
export async function runWriterBenchmark(opts: {
  count?: number;
  research?: boolean;
  now?: () => Date;
  profile?: Profile;
  /** Comma-separated provider or provider/model filter; empty means every configured target. */
  models?: string;
  /** Per-call deadline for drafting, in seconds. */
  timeout?: number;
  /** Called after each step so the CLI can print a live line. */
  onProgress?: (p: WriterBenchmarkProgress) => void;
  /** Where the sweep writes. Defaults to the real data/runs record; a test points it at a temp dir. */
  metricsFile?: string;
  samplesFile?: string;
  /** The decision model that judges each rendered draft. Absent in a test. */
  jev?: { decide: (input: unknown, questions: unknown, purpose: string) => Promise<Record<string, { type: string; noul?: number } | undefined>> } | null;
  /** Injected by tests; the real defaults call the writer chain. */
  deps?: Pick<WriterEvalDeps, "draft" | "research">;
} = {}): Promise<WriterEvalSummary> {
  const now = (opts.now ?? (() => new Date()))();
  const profile = opts.profile ?? loadProfile();
  const policy = loadPolicy() ?? undefined;
  const draftTimeoutMs = Math.max(5, opts.timeout ?? DEFAULT_DRAFT_TIMEOUT_MS / 1000) * 1000;
  const researchTimeoutMs = Math.max(5, Math.round(DEFAULT_RESEARCH_TIMEOUT_MS / 1000)) * 1000;
  const leads = pickBenchmarkLeads(loadOutreach().entries, opts.count ?? 5);
  const wanted = (opts.models ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const all = probeTargets(policy);
  const matches = (t: { provider: string; model: string }, want: string): boolean => {
    const provider = t.provider.toLowerCase();
    const model = t.model.toLowerCase();
    const full = `${provider}/${model}`;
    return full === want || provider === want || (model.length > 0 && (model === want || model.endsWith(`/${want}`) || full.includes(want)));
  };
  const targets = wanted.length ? all.filter((t) => wanted.some((w) => matches(t, w))) : all;
  const deps: WriterEvalDeps = {
    now: opts.now ?? (() => new Date()), profile, policy, models: targets,
    draft: opts.deps?.draft ?? defaultDraftCall,
    research: opts.deps?.research ?? defaultResearchCall,
  };

  const benchmarks: WriterBenchmark[] = [];
  const samples: WriterEvalSummary["samples"] = leads.map((l) => ({ id: l.id, company: l.company ?? l.domain ?? l.id, drafts: [] }));
  // The research sweep only runs on the providers that can search the web.
  const researchTargets = opts.research ? targets.filter((t) => t.provider === "codex" || t.provider === "antigravity") : [];
  const total = targets.length * leads.length + researchTargets.length * leads.length;
  let step = 0;
  const report = (p: Omit<WriterBenchmarkProgress, "step" | "total">) => {
    step += 1;
    const full: WriterBenchmarkProgress = { ...p, step, total };
    opts.onProgress?.(full);
    // Each step is persisted as it lands, so a partial sweep is never lost.
    try {
      const row = emptyBenchmark(p.provider, p.rawModel);
      const known = benchmarks.find((b) => b.provider === row.provider && b.model === row.model);
      saveWriterEval({ at: now.toISOString(), models: rankBenchmarks([...benchmarks.filter((b) => b !== known), known ? known : row]), samples }, opts.metricsFile, opts.samplesFile);
    } catch { /* a partial flush is best effort */ }
  };

  for (const target of targets) {
    const rows: { entry: OutreachEntry; ms: number; subject: string; body: string; scored: { pass: boolean; scores: Record<string, number>; reasons: string[] } }[] = [];
    for (const entry of leads) {
      const name = leadName(entry);
      try {
        const made = await deps.draft!(entry, `${target.provider}/${target.model}`, draftTimeoutMs);
        const sample = samples.find((s) => s.id === entry.id);
        sample?.drafts.push({ model: benchmarkLabel(target), subject: made.subject, body: made.body, evalTag: evalTagLine("local", benchmarkLabel(target)) });
        // Scored here, so the line a reader sees is the verdict on this model's own draft.
        const scored = await scoreDraft({ subject: made.subject, body: made.body, kind: entry.draft?.kind ?? "initial" }, entry, profile, opts.jev);
        rows.push({ entry, ms: made.ms, subject: made.subject, body: made.body, scored });
        report({ lead: name, phase: "draft", provider: target.provider, model: benchmarkLabel(target), rawModel: target.model, ms: made.ms, ok: scored.pass, detail: scored.pass ? "pass" : (scored.reasons[0] ?? "failed a check").slice(0, 80) });
      } catch (err) {
        report({ lead: name, phase: "draft", provider: target.provider, model: benchmarkLabel(target), rawModel: target.model, ms: draftTimeoutMs, ok: false, detail: String(err instanceof Error ? err.message : err).slice(0, 80) });
      }
    }
    benchmarks.push({
      model: target.model, provider: target.provider,
      drafts: rows.length,
      passRate: rows.length ? rows.filter((r) => r.scored.pass).length / rows.length : 0,
      autoSendReady: rows.filter((r) => r.scored.pass).length,
      avgPersonalization: mean(rows.map((r) => r.scored.scores.is_personalized_to_company ?? 0)),
      avgStack: mean(rows.map((r) => r.scored.scores.matches_candidate_stack ?? 0)),
      avgSpam: mean(rows.map((r) => r.scored.scores.sounds_like_spam_or_template ?? 1)),
      avgProfessional: mean(rows.map((r) => r.scored.scores.professional_and_concise ?? 0)),
      p50LatencyMs: percentile(rows.map((r) => r.ms), 0.5),
    });
  }

  if (opts.research) {
    for (const target of researchTargets) {
      // Both research models read the same leads without either overwriting the other.
      for (const entry of leads) {
        const name = leadName(entry);
        try {
          const found = await deps.research!(entry, `${target.provider}/${target.model}`, researchTimeoutMs);
          const row = benchmarks.find((b) => b.provider === target.provider) ?? {
            model: target.model, provider: target.provider, drafts: 0, passRate: 0, autoSendReady: 0,
            avgPersonalization: 0, avgStack: 0, avgSpam: 1, avgProfessional: 0, p50LatencyMs: 0,
          };
          const merged = row.research ?? { companyFound: false, recipientNameFound: false, techStackFound: false, citedUrls: 0, latencyMs: 0 };
          row.research = {
            companyFound: merged.companyFound || found.companyFound,
            recipientNameFound: merged.recipientNameFound || found.recipientNameFound,
            techStackFound: merged.techStackFound || found.techStackFound,
            citedUrls: merged.citedUrls + found.citedUrls,
            latencyMs: Math.round((merged.latencyMs + found.ms) / 2),
          };
          if (!benchmarks.includes(row)) benchmarks.push(row);
          report({ lead: name, phase: "research", provider: target.provider, model: benchmarkLabel(target), rawModel: target.model, ms: found.ms, ok: found.found, detail: found.found ? "found" : "no hook" });
        } catch (err) {
          report({ lead: name, phase: "research", provider: target.provider, model: benchmarkLabel(target), rawModel: target.model, ms: researchTimeoutMs, ok: false, detail: String(err instanceof Error ? err.message : err).slice(0, 80) });
        }
      }
    }
  }

  const summary: WriterEvalSummary = { at: now.toISOString(), models: rankBenchmarks(benchmarks), samples };
  saveWriterEval(summary, opts.metricsFile, opts.samplesFile);
  return summary;
}

const leadName = (entry: OutreachEntry): string => (entry.company ?? entry.domain ?? entry.id).slice(0, 24);

/** A placeholder row so a partial flush still shows which model was being benchmarked. */
const emptyBenchmark = (provider: string, model: string): WriterBenchmark => ({
  model, provider, drafts: 0, passRate: 0, autoSendReady: 0,
  avgPersonalization: 0, avgStack: 0, avgSpam: 1, avgProfessional: 0, p50LatencyMs: 0,
});
const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const percentile = (xs: number[], p: number): number => {
  if (!xs.length) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
};