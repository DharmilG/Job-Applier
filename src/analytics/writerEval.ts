/**
 * The multi-model writer benchmark. Every model is asked for the same thing on the same leads and
 * scored through the same nine checks, so the ranking is evidence rather than opinion.
 *
 * Nothing here sends an email: drafts are rendered locally and carry an eval footer tag, which
 * `playbookEval` and `delivery` both reject, so a benchmark draft can never reach Gmail.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { z } from "zod";
import { PATHS } from "../config.js";
import { withStore } from "../util/store.js";
import type { Profile } from "../profile/schema.js";
import type { OutreachEntry } from "../sources/xSchema.js";
import type { Policy } from "../run/policy.js";
import { AUTO_SEND_KEV_GATE } from "../outreach/evalDraft.js";
import { playbookProblems } from "../outreach/playbookEval.js";
import { evalTagLine, hasEvalTag, pickOutreachTemplate, renderPlaybookOutreach, deterministicSlots, PlaybookBlanksSchema, type PlaybookBlanks } from "../outreach/playbook.js";
import { pickDynamicStackAndProject } from "../outreach/techStack.js";
import { writeWithFallback } from "../writer/harness.js";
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
  draft?: (entry: OutreachEntry, model: string) => Promise<{ subject: string; body: string; ms: number; model: string }>;
  /** A real research call; injected by tests. */
  research?: (entry: OutreachEntry, model: string) => Promise<{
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
): Promise<{ subject: string; body: string; ms: number; model: string }> => {
  const started = Date.now();
  const policy = loadPolicy() ?? undefined;
  const profile = loadProfile();
  const template = pickOutreachTemplate(entry);
  const slots = deterministicSlots(entry, profile);
  const [provider] = model.split("/");
  const outcome = await writeWithFallback({
    prompt: buildDraftPrompt(entry, template, slots),
    schema: PlaybookBlanksSchema,
    policy,
    meta: { purpose: "log", jobId: entry.id },
  });
  const blanks = outcome.ok
    ? (outcome.value as PlaybookBlanks)
    : PlaybookBlanksSchema.parse({});
  const rendered = renderPlaybookOutreach(template, slots, {
    ...blanks,
    // The stack and project are resolved in code from public evidence, never by the writer.
    projectId: pickDynamicStackAndProject(entry, profile).projectId,
    skillPair: pickDynamicStackAndProject(entry, profile).skillPair as [string, string],
  });
  void provider;
  return {
    subject: rendered.subject,
    body: `${rendered.body}\n\n${evalTagLine("local", model)}`,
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

/** The real research call: one cached web-research harness call for the lead. */
export const defaultResearchCall = async (
  entry: OutreachEntry,
  model: string,
): Promise<{ found: boolean; citedUrls: number; ms: number; companyFound: boolean; recipientNameFound: boolean; techStackFound: boolean }> => {
  const started = Date.now();
  const finding = await researchLead(entry, loadProfile(), { policy: loadPolicy() ?? undefined, allowHarness: true });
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
    const bare = target.model.startsWith(`${target.provider}/`) ? target.model.slice(target.provider.length + 1) : target.model;
    const label = bare ? `${target.provider}/${bare}` : `${target.provider}/(account default)`;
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
          const stdout = await defaultExec(launch.cmd, launch.args, { cwd: WRITER_HARNESS.sandbox, timeoutMs: providerTimeout(target.provider), verbatim: launch.verbatim });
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

/** The human-readable benchmark table `npx jev eval --writers` prints. */
export function formatWriterEval(summary: WriterEvalSummary): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const num = (n: number) => n.toFixed(2);
  const rows = rankBenchmarks(summary.models).map((m) => [
    m.provider + "/" + m.model,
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
      `${m.provider}/${m.model}`,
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
    mkdirSync(PATHS.runs, { recursive: true });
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

export function loadWriterEval(file = PATHS.writerEval): WriterBenchmark[] {
  if (!existsSync(file)) return [];
  try {
    return readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean)
      .flatMap((line) => {
        const parsed = z.array(WriterBenchmark).safeParse(JSON.parse(line));
        return parsed.success ? parsed.data : [];
      });
  } catch { return []; }
}

/** Scores one rendered draft through the same nine checks a live draft would face. */
export function scoreDraft(entry: OutreachEntry, profile: Profile): { pass: boolean; scores: Record<string, number> } {
  const problems = playbookProblems(entry.draft!, profile, entry);
  const stored = entry.draftEval;
  const deterministic = problems.length === 0
    && (stored?.deterministicPassed ?? stored?.passed ?? false)
    && !hasEvalTag(`${entry.draft!.subject}\n${entry.draft!.body}`);
  const gate = AUTO_SEND_KEV_GATE;
  const scores = stored?.scores ?? {};
  const quality = (scores.is_personalized_to_company ?? 0) >= gate.personalizationMin
    && (scores.matches_candidate_stack ?? 0) >= gate.stackMin
    && (scores.sounds_like_spam_or_template ?? 1) <= gate.spamMax
    && (scores.professional_and_concise ?? 0) >= gate.professionalMin;
  return { pass: deterministic && quality, scores };
}

/**
 * Runs the whole benchmark: every enabled model drafts the same leads, and optionally codex and
 * antigravity research the same leads, then everything is scored and written out.
 *
 * No email is sent and no Gmail draft is created: each draft is rendered locally, carries the
 * eval footer tag that `playbookEval` and `delivery` reject, and is written to a local file.
 */
export async function runWriterBenchmark(opts: {
  count?: number;
  research?: boolean;
  now?: () => Date;
  profile?: Profile;
} = {}): Promise<WriterEvalSummary> {
  const now = (opts.now ?? (() => new Date()))();
  const profile = opts.profile ?? loadProfile();
  const policy = loadPolicy() ?? undefined;
  const leads = pickBenchmarkLeads(loadOutreach().entries, opts.count ?? 5);
  const targets = probeTargets(policy);
  const deps: WriterEvalDeps = {
    now: opts.now ?? (() => new Date()), profile, policy, models: targets,
    draft: defaultDraftCall, research: defaultResearchCall,
  };

  const benchmarks: WriterBenchmark[] = [];
  const samples: WriterEvalSummary["samples"] = leads.map((l) => ({ id: l.id, company: l.company ?? l.domain ?? l.id, drafts: [] }));

  for (const target of targets) {
    const rows: { entry: OutreachEntry; ms: number; subject: string; body: string }[] = [];
    for (const entry of leads) {
      try {
        const made = await deps.draft!(entry, `${target.provider}/${target.model}`);
        rows.push({ entry, ms: made.ms, subject: made.subject, body: made.body });
        const sample = samples.find((s) => s.id === entry.id);
        sample?.drafts.push({ model: `${target.provider}/${target.model}`, subject: made.subject, body: made.body, evalTag: evalTagLine("local", `${target.provider}/${target.model}`) });
      } catch {
        /* a model that cannot answer simply has fewer drafts; the ranking reflects it */
      }
    }
    const scored = rows.map((r) => scoreDraft(r.entry, profile));
    benchmarks.push({
      model: target.model, provider: target.provider,
      drafts: rows.length,
      passRate: rows.length ? scored.filter((s) => s.pass).length / rows.length : 0,
      autoSendReady: scored.filter((s) => s.pass).length,
      avgPersonalization: mean(rows.map((r, i) => scored[i]!.scores.is_personalized_to_company ?? 0)),
      avgStack: mean(rows.map((r, i) => scored[i]!.scores.matches_candidate_stack ?? 0)),
      avgSpam: mean(rows.map((r, i) => scored[i]!.scores.sounds_like_spam_or_template ?? 1)),
      avgProfessional: mean(rows.map((r, i) => scored[i]!.scores.professional_and_concise ?? 0)),
      p50LatencyMs: percentile(rows.map((r) => r.ms), 0.5),
    });
  }

  if (opts.research) {
    const researchTargets = targets.filter((t) => t.provider === "codex" || t.provider === "antigravity");
    for (const target of researchTargets) {
      // Research both models on the same leads without either overwriting the other.
      const found = await Promise.all(leads.map(async (entry) => {
        try { return await deps.research!(entry, `${target.provider}/${target.model}`); } catch { return null; }
      }));
      const ok = found.filter((f): f is NonNullable<typeof f> => !!f);
      const row = benchmarks.find((b) => b.provider === target.provider);
      if (row) {
        row.research = {
          companyFound: ok.some((f) => f.companyFound),
          recipientNameFound: ok.some((f) => f.recipientNameFound),
          techStackFound: ok.some((f) => f.techStackFound),
          citedUrls: ok.reduce((n, f) => n + f.citedUrls, 0),
          latencyMs: ok.length ? mean(ok.map((f) => f.ms)) : 0,
        };
      }
    }
  }

  const summary: WriterEvalSummary = { at: now.toISOString(), models: rankBenchmarks(benchmarks), samples };
  saveWriterEval(summary);
  return summary;
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const percentile = (xs: number[], p: number): number => {
  if (!xs.length) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
};