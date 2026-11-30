/** Milestone 21 polish: huge dropdowns, India scoring, GitHub roles, thermal cap. All offline. */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { ProfileSchema } from "../src/profile/schema.js";
import { MAX_CHOICE_PROMPT_TOKENS, MANUAL_FILL_REASON, ManualFillError, PER_QUESTION_TOKEN_CEILING, capStateForLocal, conservativeTokens, estimateTokens, isLocalBatchOverflow, questionsFor, shortlistOptionIndices } from "../src/forms/mapForm.js";
import { outcomeOf } from "../src/run/outcome.js";
import type { DumpedField } from "../src/forms/fields.js";
import { calibratedUnit, scoreFromAnswers } from "../src/jobs/rate.js";
import type { Answer } from "../src/jev/types.js";
import { githubEmailsFromData } from "../src/outreach/githubContacts.js";
import { waitForCoolGpu } from "../src/util/gpuTelemetry.js";
import type { Job } from "../src/jobs/normalize.js";

const profile = ProfileSchema.parse(JSON.parse(readFileSync(new URL("../data/profile.example.json", import.meta.url), "utf8")));
const field = (over: Partial<DumpedField>): DumpedField => ({ id: "f0", widget: "", selector: "#x", kind: "select", name: "", label: "University", hint: "", placeholder: "", required: true, value: "", options: [], accept: "", maxLength: null, autocomplete: "", buttonGroup: false, section: "", ...over });
const job = (locations: string[]): Job => ({ id: "j", source: "t", company: "Acme", title: "Software Intern", url: "https://x", ats: "greenhouse", locations, postedAt: "2026-11-20", terms: [], sponsorship: "unknown", degrees: [], category: null });

const raw = (score: number): Answer => ({ type: "score", score, legend: {}, probabilities: {}, confidence: 0.8 });
const baseAnswers = (): Record<string, Answer> => ({
  is_software_role: { type: "noul", noul: 0.95 },
  level: { type: "choice", choice: "new_grad", probabilities: {}, confidence: 0.8 },
  is_unpaid: { type: "noul", noul: 0.03 },
  needs_advanced_degree: { type: "noul", noul: 0.01 },
  requires_non_india_office: { type: "noul", noul: 0.07 },
  india_resident_eligible: { type: "noul", noul: 0.96 },
  term: { type: "choice", choice: "new_grad", probabilities: {}, confidence: 0.35 },
  graduation_excluded: { type: "noul", noul: 0.09 },
  returning_student_required: { type: "noul", noul: 0.21 },
  needs_account: { type: "noul", noul: 0.46 },
  requires_references: { type: "noul", noul: 0.07 },
  location_tier: { type: "choice", choice: "unclear", probabilities: {}, confidence: 0.37 },
  interview_practical: { type: "noul", noul: 0.81 },
  stack_match: raw(2.566), experience_match: raw(2.212), callback_likelihood: raw(2.459),
});

const originalProvider = process.env.JEV_PROVIDER;
afterEach(() => {
  if (originalProvider === undefined) delete process.env.JEV_PROVIDER;
  else process.env.JEV_PROVIDER = originalProvider;
});

describe("huge dropdown shortlist", () => {
  it("keeps a 250-option university dropdown under 750 tokens with original indices", () => {
    process.env.JEV_PROVIDER = "local";
    const options = Array.from({ length: 250 }, (_, i) => ({ value: `o${i}`, label: `Option Number ${i} University With A Long Name — Campus ${i}` }));
    options.push({ value: "neutral", label: "Other" });
    const f = field({ options });
    const q = questionsFor([f], profile);
    const criteria = (q[f.id] as { criteria: Record<string, string> }).criteria;
    expect(Object.keys(criteria).length).toBeLessThanOrEqual(22);
    expect(estimateTokens(criteria)).toBeLessThanOrEqual(MAX_CHOICE_PROMPT_TOKENS);
    expect(Object.values(criteria)).toContain("Other");
    for (const key of Object.keys(criteria)) if (key !== "__none__") expect(options[Number(key.slice(1))]).toBeDefined();
  });

  it("caps a Meesho-sized >1500-token question under 800 conservative tokens", () => {
    process.env.JEV_PROVIDER = "local";
    const options = Array.from({ length: 120 }, (_, i) => ({ value: `v${i}`, label: `Option ${i} — ${"long descriptive answer ".repeat(6)}` }));
    const f = field({ label: `Which ${"detailed eligibility description ".repeat(20)} applies to you?`, hint: "read this carefully ".repeat(30), options });
    const raw = conservativeTokens({ question: `${f.label} ${f.hint}`, criteria: Object.fromEntries(options.map((o, i) => [`o${i}`, o.label])) });
    expect(raw).toBeGreaterThan(1500);
    const capped = questionsFor([f], profile);
    expect(conservativeTokens(capped.f0)).toBeLessThanOrEqual(PER_QUESTION_TOKEN_CEILING);
  });

  it("caps a Meesho-sized state payload below the 1024-token batch ceiling", () => {
    process.env.JEV_PROVIDER = "local";
    const raw = { page: { context: "apply now ".repeat(300) }, fields: [{ label: "Eligibility", hint: "read carefully ".repeat(200), options: [{ label: "yes" }] }] };
    expect(conservativeTokens(raw)).toBeGreaterThan(1500);
    const capped = capStateForLocal(raw);
    expect(conservativeTokens(capped)).toBeLessThan(1000);
  });

  it("caps a long generic key list on a text field in local mode", () => {
    process.env.JEV_PROVIDER = "local";
    const q = questionsFor([field({ kind: "text", label: "Why do you want to work here?", options: [] })], profile);
    const criteria = (q.f0 as { criteria: Record<string, string> }).criteria;
    expect(estimateTokens(criteria)).toBeLessThanOrEqual(MAX_CHOICE_PROMPT_TOKENS);
    expect(Object.keys(criteria).length).toBeLessThanOrEqual(21);
  });

  it("ranks a profile-matching option above unrelated ones", () => {
    const options = Array.from({ length: 60 }, (_, i) => ({ value: `o${i}`, label: `University ${i}` }));
    options.push({ value: "match", label: "Gujarat University" });
    const picked = shortlistOptionIndices(options, ProfileSchema.parse({ ...profile, address: { ...profile.address, region: "Gujarat" } }));
    expect(picked).toContain(60);
    expect(picked.length).toBeLessThanOrEqual(20);
  });
});

describe("oversized form routing", () => {
  it("classifies local batch overflow and routes it to needs_review for a human", () => {
    expect(isLocalBatchOverflow('invalid_request_error: current batch size: 1024')).toBe(true);
    expect(isLocalBatchOverflow('exceed_context_size_error')).toBe(true);
    expect(isLocalBatchOverflow('a benign error')).toBe(false);
    expect(new ManualFillError().message).toBe(MANUAL_FILL_REASON);
    const report = { state: "blocked", reason: MANUAL_FILL_REASON, jobId: "j", url: "https://x", excerpt: "", errors: [], failed: [], missingRequired: [], ready: false, sent: false, page: 1, earlier: [], hasNext: false, resolution: null, seconds: 0, jevCostUsd: 0 } as never;
    expect(outcomeOf(report, 3)).toMatchObject({ action: "needs_review", reason: MANUAL_FILL_REASON });
  });
});

describe("India scoring calibration", () => {
  it("lifts a strong fresher match and keeps a weak-stack match low", () => {
    process.env.JEV_PROVIDER = "local";
    expect(calibratedUnit(2.566, 5)).toBeGreaterThan(0.8);
    expect(calibratedUnit(1.057, 5)).toBeLessThan(0.25);
    const meesho = scoreFromAnswers(job(["Bengaluru"]), baseAnswers(), new Date("2026-11-18T00:00:00Z"));
    const lokal = scoreFromAnswers(job(["Bengaluru"]), {
      ...baseAnswers(), stack_match: raw(1.057), experience_match: raw(1.243), callback_likelihood: raw(0.652), interview_practical: { type: "noul", noul: 0.399 },
    }, new Date("2026-11-18T00:00:00Z"));
    expect(meesho.score).toBeGreaterThan(lokal.score + 0.2);
    expect(lokal.score).toBeLessThan(0.5);
  });

  it("sets location_tier to india from the header even when Kev says unclear", () => {
    const answers = baseAnswers();
    answers.location_tier = { type: "choice", choice: "unclear", probabilities: {}, confidence: 0.37 };
    expect(scoreFromAnswers(job(["Mumbai"]), answers).locationTier).toBe("india");
    expect(scoreFromAnswers(job([]), { ...answers, location_tier: { type: "choice", choice: "unclear", probabilities: {}, confidence: 0.37 } }).locationTier).toBe("unclear");
  });
});

describe("GitHub contact roles and thermal cap", () => {
  it("classifies a commit author on a public repo as engineering", () => {
    const data = { author: { name: "Dev Engineer", email: "dev@acme.invalid" } };
    const found = githubEmailsFromData(data, "acme.invalid", "https://api.github.com/repos/acme/web/commits?per_page=5", "2026-11-30T00:00:00Z");
    expect(found).toHaveLength(1);
    expect(found[0]?.roleKind).toBe("engineering");
    expect(found[0]?.discoveredVia).toBe("github_public");
  });

  it("waits up to 60 seconds in five-second steps until the GPU cools", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const result = await waitForCoolGpu({ check: async () => (++calls < 3 ? 80 : 65), sleep: async (ms) => { sleeps.push(ms); } });
    expect(sleeps).toEqual([5000, 5000]);
    expect(result.tempC).toBe(65);
  });
});
