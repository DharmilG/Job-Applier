/** Draft-eval gates, offline: deterministic truth checks and the single Kev-4B quality pass. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PATHS } from "../src/config.js";
import { loadProfile } from "../src/profile/schema.js";
import { evalOutreachDraft } from "../src/outreach/evalDraft.js";
import { loadOutreach } from "../src/sources/xDiscover.js";
import { XOutreachFile, type OutreachEntry } from "../src/sources/xSchema.js";
import type { JevClient } from "../src/jev/client.js";

const base = loadProfile(PATHS.profileExample);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const GOOD = "hi, i am a backend intern and i build production web services in my spare time. my main stack is node and typescript and react and postgres and redis and python and go. i built an e-commerce platform with a clear separation between the api and the storefront, and i added caching for the catalog and a simple order flow. i also built a stock predictor that cleans data, trains a small model and explains the result in plain language. your product looks practical and i would like to help with the backend work. thanks for reading.";

function setup(body = GOOD) {
  const dir = mkdtempSync(path.join(tmpdir(), "jev-eval-"));
  dirs.push(dir);
  const resume = path.join(dir, "resume.pdf");
  writeFileSync(resume, "%PDF-1.4 test");
  const profile = { ...base, resume: { ...base.resume, path: resume } };
  const outreach = path.join(dir, "outreach.json");
  const entry: OutreachEntry = {
    id: "e1", tweetUrl: "https://example.invalid/jobs/1", founderHandle: "example", company: "Example Labs",
    domain: "example.invalid", sourceKind: "email_hiring", email: "founder@example.invalid",
    contacts: [], people: [], atsLinks: [], resumeVariant: "default", followUps: [], followUpCount: 0, sendStatus: "none",
    roleSummary: "Backend engineer", status: "new", discoveredAt: "2026-11-01", updatedAt: "2026-11-01",
    draft: { subject: "Backend intern", body, kind: "initial", createdAt: "2026-11-01", approved: true },
  };
  writeFileSync(outreach, JSON.stringify(XOutreachFile.parse({ entries: [entry] })));
  return { profile, outreach, entry };
}

function jev(scores: Record<string, number> = {}, refusal = false): JevClient {
  const decide = vi.fn(async () => refusal
    ? { is_personalized_to_company: { type: "refusal" } }
    : Object.fromEntries(Object.entries({
      is_personalized_to_company: 0.9, matches_candidate_stack: 0.9,
      sounds_like_spam_or_template: 0.05, professional_and_concise: 0.9, ...scores,
    }).map(([k, v]) => [k, { type: "noul", noul: v }])));
  return { decide } as unknown as JevClient;
}

describe("draft quality eval gate", () => {
  it("passes a truthful short draft and persists the verdict", async () => {
    const { profile, outreach, entry } = setup();
    const result = await evalOutreachDraft(entry, profile, jev(), { outreachFile: outreach });
    expect(result.passed).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(loadOutreach(outreach).entries[0]?.draftEval?.passed).toBe(true);
  });

  it("fails on machine phrases before any model call", async () => {
    const { profile, outreach, entry } = setup(`${GOOD} i believe i would be a great fit.`);
    const client = jev();
    const result = await evalOutreachDraft(entry, profile, client, { outreachFile: outreach });
    expect(result.passed).toBe(false);
    expect(result.reasons.join(" ")).toMatch(/machine-written/);
    expect((client.decide as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
  });

  it("enforces the word cap without a model call", async () => {
    const { profile, outreach, entry } = setup("work ".repeat(170));
    const result = await evalOutreachDraft(entry, profile, jev(), { outreachFile: outreach });
    expect(result.passed).toBe(false);
    expect(result.reasons.join(" ")).toMatch(/word limit/);
  });

  it("rejects low model scores with reasons", async () => {
    const { profile, outreach, entry } = setup();
    const result = await evalOutreachDraft(entry, profile, jev({ is_personalized_to_company: 0.2, sounds_like_spam_or_template: 0.8 }), { outreachFile: outreach });
    expect(result.passed).toBe(false);
    expect(result.reasons.join(" ")).toMatch(/personalized/);
    expect(result.reasons.join(" ")).toMatch(/spam/);
    expect(result.scores.is_personalized_to_company).toBe(0.2);
  });

  it("fails closed on a RefusalAnswer", async () => {
    const { profile, outreach, entry } = setup();
    const result = await evalOutreachDraft(entry, profile, jev({}, true), { outreachFile: outreach });
    expect(result.passed).toBe(false);
    expect(result.reasons.join(" ")).toMatch(/refused/);
  });
});
