/** Local engine modes, pace presets and the event/job plumbing for the dashboard API. */
import { describe, expect, it } from "vitest";
import { LIVE, PACE_PRESETS } from "../src/config.js";
import { Policy, policyRefuses } from "../src/run/policy.js";
import { getJob, listJobs, startJob } from "../src/run/jobs.js";
import { emit, frameAllowed, subscribe, type EngineEvent } from "../src/run/events.js";
import type { QueueEntry } from "../src/jobs/queue.js";

const entry = (over: Partial<QueueEntry> = {}): QueueEntry => ({
  job: { id: "j1", source: "test", company: "Example", title: "Intern", url: "https://boards.greenhouse.io/example/jobs/1", ats: "greenhouse", locations: ["Ahmedabad"], postedAt: null, terms: [], sponsorship: "unknown", degrees: [], category: null },
  fit: { score: 0.9, decision: "apply", skipReason: null, reasons: [], components: {}, locationTier: "india", answers: {} },
  preFilterReason: null, matchBand: "exact", status: "queued", statusReason: null, attempts: 0,
  discoveredAt: "2026-11-01", updatedAt: "2026-11-01", appliedAt: null, notes: null, answers: [], replies: [], response: null, ...over,
} as QueueEntry);

describe("pace presets", () => {
  it("holds the requested cadence values and the fast warning", () => {
    expect(PACE_PRESETS.careful).toMatchObject({ perWindow: 3, windowMs: 1_800_000, perBoardPerDay: 5, perEmployerPerDay: 1, perEmployerWindowDays: 7 });
    expect(PACE_PRESETS.steady).toMatchObject({ perWindow: 5, windowMs: 900_000, perBoardPerDay: 8, perEmployerPerDay: 1 });
    expect(PACE_PRESETS.fast).toMatchObject({ perWindow: 8, windowMs: 300_000, perBoardPerDay: 12, perEmployerPerDay: 2 });
    expect(PACE_PRESETS.fast.warning).toMatch(/emailed codes/);
  });

  it("leaves the upstream defaults alone when no preset is set", () => {
    const p = Policy.parse({});
    expect(p.pace).toBeUndefined();
    expect(p.mode).toBeUndefined();
    expect(p.outreachSendEnabled).toBe(false);
    expect(policyRefuses(entry(), p)).toBeNull();
  });

  it("knows the three execution modes", () => {
    expect(Policy.parse({ mode: "manual" }).mode).toBe("manual");
    expect(Policy.parse({ mode: "auto" }).mode).toBe("auto");
    expect(Policy.parse({ mode: "hands_free" }).mode).toBe("hands_free");
    expect(Policy.safeParse({ mode: "wild" }).success).toBe(false);
  });
});

describe("engine events and async jobs", () => {
  it("drops frames on a sign-in page", () => {
    expect(frameAllowed("https://boards.greenhouse.io/example/jobs/1")).toBe(true);
    expect(frameAllowed("https://account.ycombinator.com/authenticate?continue=x")).toBe(false);
    expect(LIVE.everyNthFrame).toBe(2);
  });

  it("delivers events to subscribers", () => {
    const seen: EngineEvent[] = [];
    const off = subscribe((e) => seen.push(e));
    emit({ type: "step", jobId: "j1", step: "filling", at: new Date().toISOString() });
    off();
    emit({ type: "step", jobId: "j2", step: "ready", at: new Date().toISOString() });
    expect(seen.map((e) => (e.type === "step" ? e.jobId : ""))).toEqual(["j1"]);
  });

  it("returns a job id immediately and settles it", async () => {
    const job = startJob("probe", async () => ({ ok: true }));
    expect(getJob(job.id)?.state).toBe("running");
    await Promise.resolve();
    await Promise.resolve();
    expect(getJob(job.id)?.state).toBe("done");
    expect(listJobs().some((j) => j.id === job.id)).toBe(true);
  });
});
