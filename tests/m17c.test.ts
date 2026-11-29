/** Milestone 17c: local analytics and feedback records, offline. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAnalytics, recordDiscoverStat, recordFeedback } from "../src/run/analytics.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("analytics", () => {
  it("records a discover funnel and feedback and reads a compact summary", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-analytics-"));
    dirs.push(dir);
    const stats = path.join(dir, "discover-stats.jsonl");
    const feedback = path.join(dir, "feedback.jsonl");
    const usage = path.join(dir, "jev-usage.jsonl");
    const xEval = path.join(dir, "x-eval.jsonl");
    writeFileSync(usage, `${JSON.stringify({ latencyMs: 100, input_tokens: 50 })}\n${JSON.stringify({ latencyMs: 300, input_tokens: 50 })}\n`);
    writeFileSync(xEval, `${JSON.stringify({ at: "2026-11-29T00:00:00Z", handle: "a", kind: "founder_or_hiring_manager" })}\n`);
    recordDiscoverStat({ collected: 100, preFiltered: 40, geoDropped: 10, rated: 20, queued: 2, jevCalls: 5 }, new Date("2026-11-29T00:00:00Z"), stats);
    recordFeedback("j1", "wrong_geo", new Date("2026-11-29T00:00:00Z"), feedback);
    const a = loadAnalytics({ stats, feedback, usage, xEval });
    expect(a.runs[0]?.geoDropped).toBe(10);
    expect(a.feedback[0]?.verdict).toBe("wrong_geo");
    expect(a.latency.p50).toBeGreaterThanOrEqual(100);
    expect(a.latency.samples).toBe(2);
    expect(a.xPrecision.humans).toBe(1);
  });
});
