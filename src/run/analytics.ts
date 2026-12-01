/** Local-only run analytics and inline feedback. Nothing here enters git. */
import { existsSync, mkdirSync, readFileSync, appendFileSync } from "node:fs";
import { z } from "zod";
import { PATHS } from "../config.js";
import { XOutreachFile, type OutreachEntry } from "../sources/xSchema.js";
import { loadEmailEvalRuns, type EmailEvalSummary } from "../analytics/emailEval.js";
import { gpuSnapshotSync, type GpuSnapshot } from "../util/gpuTelemetry.js";
import { loadDraftEvalRuns, type DraftEvalSummary } from "../analytics/draftEvalSuite.js";
import { loadWriterEval, type WriterBenchmark, type WriterEvalSample } from "../analytics/writerEval.js";
export type { WriterEvalSample };
import { withStore } from "../util/store.js";

const DiscoverStat = z.object({ at: z.string(), collected: z.number(), preFiltered: z.number(), geoDropped: z.number(), rated: z.number(), queued: z.number(), jevCalls: z.number() });
const FeedbackSchema = z.object({ at: z.string(), id: z.string(), verdict: z.enum(["correct", "wrong_geo", "too_senior", "wrong_stack", "wrong_field"]) });
export type DiscoverStat = z.infer<typeof DiscoverStat>;
export type FeedbackRecord = z.infer<typeof FeedbackSchema>;
export type FeedbackKind = FeedbackRecord["verdict"];

function append(file: string, value: unknown): void {
  withStore(() => {
    mkdirSync(PATHS.runs, { recursive: true });
    appendFileSync(file, `${JSON.stringify(value)}\n`);
  });
}

export function recordDiscoverStat(stat: Omit<DiscoverStat, "at">, now = new Date(), file = PATHS.discoverStats): void {
  append(file, DiscoverStat.parse({ ...stat, at: now.toISOString() }));
}

export function recordFeedback(id: string, verdict: FeedbackKind, now = new Date(), file = PATHS.feedback): void {
  append(file, FeedbackSchema.parse({ id, verdict, at: now.toISOString() }));
}

function readLines(file: string): unknown[] {
  if (!existsSync(file)) return [];
  try { return readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line)); }
  catch { return []; }
}

export type OutreachQuality = {
  mxPassRate: number;
  evalPassRate: number;
  topRejections: { reason: string; count: number }[];
  bySource: Record<string, { total: number; replies: number; bounced: number; replyRate: number; bounceRate: number }>;
  playbook: {
    delivered: number;
    byTemplate: Record<string, PlaybookConversion>;
    bySource: Record<string, PlaybookConversion>;
  };
};

export type PlaybookConversion = {
  delivered: number; replies: number; positive: number; outcome: number;
  replyRate: number; positiveReplyRate: number; outcomeRate: number;
};

/** Quality and conversion of stored outreach leads, grouped by how each lead was found. */
export function outreachQuality(entries: OutreachEntry[]): OutreachQuality {
  const checked = entries.filter((e) => e.mxStatus === "valid" || e.mxStatus === "invalid");
  const evaluated = entries.filter((e) => e.draftEval);
  const counts = new Map<string, number>();
  for (const e of evaluated) {
    // A deterministic failure is a real blocker and belongs in the rejection counts. A quality
    // shortfall only asks the person to polish the draft, so it is reported separately.
    if (e.draftEval?.deterministicPassed) continue;
    for (const reason of e.draftEval?.reasons ?? []) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  const topRejections = [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 5);
  const bySource: OutreachQuality["bySource"] = {};
  for (const e of entries) {
    const key = e.sourceKind;
    const row = bySource[key] ?? { total: 0, replies: 0, bounced: 0, replyRate: 0, bounceRate: 0 };
    row.total++;
    if (e.status === "replied" || e.status === "interview") row.replies++;
    if (e.status === "bounced") row.bounced++;
    bySource[key] = row;
  }
  for (const row of Object.values(bySource)) {
    row.replyRate = row.total ? row.replies / row.total : 0;
    row.bounceRate = row.total ? row.bounced / row.total : 0;
  }
  const row = (): PlaybookConversion => ({ delivered: 0, replies: 0, positive: 0, outcome: 0, replyRate: 0, positiveReplyRate: 0, outcomeRate: 0 });
  const byTemplate: Record<string, PlaybookConversion> = {};
  const playbookBySource: Record<string, PlaybookConversion> = {};
  let delivered = 0;
  for (const e of entries) {
    if (!e.followUps.some((f) => f.deliveryTier === "tier3_send")) continue;
    delivered++;
    const key = e.draft?.templateUsed ?? "legacy";
    const source = e.sourceKind;
    const templateRow = byTemplate[key] ?? row();
    const sourceRow = playbookBySource[source] ?? row();
    for (const r of [templateRow, sourceRow]) {
      r.delivered++;
      if (e.status === "replied" || e.status === "interview") r.replies++;
      if (/interest|positive|interview/i.test(e.replyKind ?? "") || e.status === "interview") r.positive++;
      if (/interview|call/i.test(e.replyKind ?? "")) r.outcome++;
    }
    byTemplate[key] = templateRow;
    playbookBySource[source] = sourceRow;
  }
  const finish = (m: Record<string, PlaybookConversion>): void => {
    for (const r of Object.values(m)) {
      const d = Math.max(1, r.delivered);
      r.replyRate = r.replies / d;
      r.positiveReplyRate = r.positive / d;
      r.outcomeRate = r.outcome / d;
    }
  };
  finish(byTemplate);
  finish(playbookBySource);

  return {
    mxPassRate: checked.length ? checked.filter((e) => e.mxStatus === "valid").length / checked.length : 0,
    evalPassRate: evaluated.length ? evaluated.filter((e) => e.draftEval?.deterministicPassed).length / evaluated.length : 0,
    topRejections, bySource,
    playbook: { delivered, byTemplate, bySource: playbookBySource },
  };
}


/** Summary of local records for the compact dashboard sub-tab. */
export function loadAnalytics(files: { stats?: string; feedback?: string; usage?: string; xEval?: string; outreach?: string; emailEval?: string } = {}): {
  runs: DiscoverStat[];
  feedback: FeedbackRecord[];
  latency: { p50: number; p95: number; max: number; samples: number };
  cacheHitRate: number;
  xPrecision: { total: number; humans: number };
  outreach: OutreachQuality;
  emailEval: EmailEvalSummary | null;
  gpu: GpuSnapshot;
  draftEval: DraftEvalSummary | null;
  writerEval: { at: string; models: WriterBenchmark[]; samples: WriterEvalSample[] };
} {
  const runs = z.array(DiscoverStat).parse(readLines(files.stats ?? PATHS.discoverStats).filter((v) => DiscoverStat.safeParse(v).success));
  const feedback = z.array(FeedbackSchema).parse(readLines(files.feedback ?? PATHS.feedback).filter((v) => FeedbackSchema.safeParse(v).success));
  const usage = readLines(files.usage ?? PATHS.jevUsage).filter((v): v is Record<string, unknown> => !!v && typeof v === "object");
  const latencies = usage.map((u) => u.latencyMs).filter((n): n is number => typeof n === "number").sort((a, b) => a - b);
  const at = (q: number) => latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(q * (latencies.length - 1)))] ?? 0 : 0;
  const xLines = readLines(files.xEval ?? PATHS.xEval).filter((v): v is Record<string, unknown> => !!v && typeof v === "object");
  const humans = xLines.filter((v) => v.kind === "founder_or_hiring_manager" || v.kind === "recruiter").length;
  const outreachFile = files.outreach ?? PATHS.outreach;
  const leads = existsSync(outreachFile) ? XOutreachFile.safeParse(JSON.parse(readFileSync(outreachFile, "utf8"))) : null;
  return {
    runs, feedback,
    latency: { p50: at(0.5), p95: at(0.95), max: latencies.at(-1) ?? 0, samples: latencies.length },
    cacheHitRate: runs.length ? Math.max(0, 1 - runs.reduce((n, r) => n + r.jevCalls, 0) / Math.max(1, runs.reduce((n, r) => n + r.rated, 0))) : 0,
    xPrecision: { total: xLines.length, humans },
    outreach: outreachQuality(leads?.success ? leads.data.entries : []),
    emailEval: loadEmailEvalRuns(files.emailEval).at(-1) ?? null,
    gpu: gpuSnapshotSync(),
    draftEval: loadDraftEvalRuns().at(-1) ?? null,
    writerEval: { at: new Date().toISOString(), models: loadWriterEval(), samples: [] },
  };
}
