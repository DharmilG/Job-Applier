/**
 * Local System One, provider overrides and per-question refusals. Every call is answered by a
 * stand-in fetch, so the suite runs offline and never needs llama.cpp, a key or a network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { PATHS } from "../src/config.js";
import { decidePageState } from "../src/forms/pageState.js";
import { DumpedField } from "../src/forms/fields.js";
import { planField } from "../src/forms/mapForm.js";
import { JevClient } from "../src/jev/client.js";
import { noul } from "../src/jev/questions.js";
import type { Answer } from "../src/jev/types.js";
import type { Job } from "../src/jobs/normalize.js";
import type { QueueEntry } from "../src/jobs/queue.js";
import { scoreFromAnswers } from "../src/jobs/rate.js";
import { wantsOf } from "../src/jobs/wants.js";
import { readInbox } from "../src/mail/status.js";
import { loadProfile, usStatus } from "../src/profile/schema.js";

const NAMES = ["JEV_PROVIDER", "JEV_BASE_URL", "JEV_MODEL", "OPENROUTER_API_KEY", "TYPESAFE_API_KEY"] as const;
const saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));
afterEach(() => {
  for (const n of NAMES) {
    if (saved[n] === undefined) delete process.env[n];
    else process.env[n] = saved[n];
  }
});

type Seen = { url: string; init: RequestInit }[];
const fakeFetch = (seen: Seen, answers: Record<string, Answer>) => async (url: string, init: RequestInit) => {
  seen.push({ url, init });
  return new Response(JSON.stringify({ model: "local-test", answers, usage: { input_tokens: 100, output_tokens: 0 } }), { status: 200 });
};
const bodyOf = (init: RequestInit) => JSON.parse(String(init.body)) as { model: string; state: unknown; questions: Record<string, unknown> };

describe("a local System One provider", () => {
  it("uses the pinned llama.cpp endpoint and model, sends no key and logs zero cost", async () => {
    delete process.env.JEV_PROVIDER;
    delete process.env.JEV_BASE_URL;
    delete process.env.JEV_MODEL;
    const seen: Seen = [];
    const jev = new JevClient({ provider: "local", fetchImpl: fakeFetch(seen, { ok: { type: "noul", noul: 0.9 } }), usageLog: null });
    const answers = await jev.decide("The sky is blue.", { ok: noul("Does the text mention a colour?") }, "test");
    expect(answers.ok).toEqual({ type: "noul", noul: 0.9 });
    expect(seen[0]?.url).toBe("http://127.0.0.1:9931/v1/systemone");
    expect(bodyOf(seen[0]?.init as RequestInit).model).toBe("ggml-org/Kev-4B-GGUF:Q4_K_M");
    expect((seen[0]?.init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(jev.usage.costUsd).toBe(0);
  });

  it("takes JEV_BASE_URL and JEV_MODEL from the environment", async () => {
    process.env.JEV_BASE_URL = "http://127.0.0.1:7777/v1/systemone";
    process.env.JEV_MODEL = "ggml-org/Kev-4B-GGUF:Q8_0";
    const seen: Seen = [];
    const jev = new JevClient({ provider: "local", fetchImpl: fakeFetch(seen, { ok: { type: "noul", noul: 1 } }), usageLog: null });
    await jev.decide("state", { ok: noul("q?") });
    expect(seen[0]?.url).toBe("http://127.0.0.1:7777/v1/systemone");
    expect(bodyOf(seen[0]?.init as RequestInit).model).toBe("ggml-org/Kev-4B-GGUF:Q8_0");
  });

  it("lets a free OpenRouter backup model be chosen with one line", async () => {
    process.env.JEV_MODEL = "perplexity/pplx-decider-v1.3:free";
    const seen: Seen = [];
    const jev = new JevClient({ provider: "openrouter", apiKey: "fake-key", fetchImpl: fakeFetch(seen, { ok: { type: "noul", noul: 1 } }), usageLog: null });
    await jev.decide("state", { ok: noul("q?") });
    expect(bodyOf(seen[0]?.init as RequestInit).model).toBe("perplexity/pplx-decider-v1.3:free");
    expect((seen[0]?.init.headers as Record<string, string>).Authorization).toBe("Bearer fake-key");
  });
});

describe("a refusal inside a batch", () => {
  const batch = (): Record<string, Answer> => {
    const out: Record<string, Answer> = {};
    for (let i = 0; i < 20; i++) out[`f${i}`] = i === 7 ? { type: "refusal" } : { type: "noul", noul: 0.8 };
    return out;
  };

  it("does not fail a 20-field call because one field was refused", async () => {
    const seen: Seen = [];
    const jev = new JevClient({ provider: "local", fetchImpl: fakeFetch(seen, batch()), usageLog: null });
    const questions = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}`, noul(`Question ${i}?`)]));
    const answers = await jev.decide("state", questions, "batch");
    expect(Object.keys(answers)).toHaveLength(20);
    expect(answers.f7).toEqual({ type: "refusal" });
  });

  it("routes a refused field to review and not to a value", () => {
    const profile = loadProfile(PATHS.profileExample);
    const field = DumpedField.parse({ id: "f7", selector: "#f7", kind: "textarea", label: "Anything else?" });
    const plan = planField(field, { type: "refusal" }, profile, {} as Job);
    expect(plan.action).toBe("review");
    expect(plan.note).toMatch(/refused/);
  });

  it("skips a job when a core rating question was refused", () => {
    const profile = loadProfile(PATHS.profileExample);
    const answers: Record<string, Answer> = {
      is_software_role: { type: "noul", noul: 0.9 },
      level: { type: "refusal" },
      requires_non_india_office: { type: "noul", noul: 0.02 },
      india_resident_eligible: { type: "noul", noul: 0.95 },
      term: { type: "choice", choice: "other", probabilities: {}, confidence: 0.9 },
      stack_match: { type: "score", score: 2, legend: {}, probabilities: {}, confidence: 0.8 },
      experience_match: { type: "score", score: 2, legend: {}, probabilities: {}, confidence: 0.8 },
      callback_likelihood: { type: "score", score: 2, legend: {}, probabilities: {}, confidence: 0.8 },
    };
    const job = {
      id: "x", company: "Example", title: "Software Intern", url: "https://boards.greenhouse.io/example/jobs/1",
      ats: "greenhouse", locations: ["Remote"], postedAt: null, terms: [], sponsorship: "unknown", degrees: [], category: null,
    } as unknown as Job;
    const fit = scoreFromAnswers(job, answers, new Date(), usStatus(profile), wantsOf(profile));
    expect(fit.decision).toBe("skip");
    expect(fit.skipReason).toMatch(/refused/);
  });

  it("holds a page whose state was refused and assumes its requirements are present", async () => {
    const seen: Seen = [];
    const answers: Record<string, Answer> = {
      state: { type: "refusal" },
      has_apply_button: { type: "refusal" },
      has_more_pages: { type: "noul", noul: 0.1 },
      requires_references: { type: "refusal" },
      requires_cover_letter: { type: "refusal" },
    };
    const jev = new JevClient({ provider: "local", fetchImpl: fakeFetch(seen, answers), usageLog: null });
    const state = await decidePageState(jev, "some page text", "https://example.invalid/job", "job1");
    expect(state.state).toBe("other");
    expect(state.confidence).toBe(0);
    expect(state.hasApplyButton).toBe(0);
    expect(state.requiresReferences).toBe(1);
    expect(state.requiresCoverLetter).toBe(1);
  });

  it("keeps an email whose classification was refused for the person", async () => {
    const seen: Seen = [];
    const jev = new JevClient({ provider: "local", fetchImpl: fakeFetch(seen, { kind: { type: "refusal" } }), usageLog: null });
    const now = Date.now();
    const client = {
      search: async () => ["m1"],
      brief: async () => ({ id: "m1", from: "jobs@globex.example", fromName: "Globex", subject: "An update", snippet: "Please review the attached notes", receivedAt: now }),
    };
    const entries = [{ job: { company: "Globex", title: "Intern" }, status: "applied", appliedAt: new Date(now - 60_000).toISOString() }] as unknown as QueueEntry[];
    const placed = await readInbox(client, jev, entries, {});
    expect(placed).toHaveLength(1);
    expect(placed[0]?.sure).toBe(false);
    expect(placed[0]?.why).toMatch(/refused/);
  });
});
