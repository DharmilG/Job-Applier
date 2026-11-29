/** Local-only run analytics and inline feedback. Nothing here enters git. */
import { existsSync, mkdirSync, readFileSync, appendFileSync } from "node:fs";
import { z } from "zod";
import { PATHS } from "../config.js";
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

/** Summary of local records for the compact dashboard sub-tab. */
export function loadAnalytics(files: { stats?: string; feedback?: string; usage?: string; xEval?: string } = {}): {
  runs: DiscoverStat[];
  feedback: FeedbackRecord[];
  latency: { p50: number; p95: number; max: number; samples: number };
  cacheHitRate: number;
  xPrecision: { total: number; humans: number };
} {
  const runs = z.array(DiscoverStat).parse(readLines(files.stats ?? PATHS.discoverStats).filter((v) => DiscoverStat.safeParse(v).success));
  const feedback = z.array(FeedbackSchema).parse(readLines(files.feedback ?? PATHS.feedback).filter((v) => FeedbackSchema.safeParse(v).success));
  const usage = readLines(files.usage ?? PATHS.jevUsage).filter((v): v is Record<string, unknown> => !!v && typeof v === "object");
  const latencies = usage.map((u) => u.latencyMs).filter((n): n is number => typeof n === "number").sort((a, b) => a - b);
  const at = (q: number) => latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(q * (latencies.length - 1)))] ?? 0 : 0;
  const xLines = readLines(files.xEval ?? PATHS.xEval).filter((v): v is Record<string, unknown> => !!v && typeof v === "object");
  const humans = xLines.filter((v) => v.kind === "founder_or_hiring_manager" || v.kind === "recruiter").length;
  return {
    runs, feedback,
    latency: { p50: at(0.5), p95: at(0.95), max: latencies.at(-1) ?? 0, samples: latencies.length },
    cacheHitRate: runs.length ? Math.max(0, 1 - runs.reduce((n, r) => n + r.jevCalls, 0) / Math.max(1, runs.reduce((n, r) => n + r.rated, 0))) : 0,
    xPrecision: { total: xLines.length, humans },
  };
}
