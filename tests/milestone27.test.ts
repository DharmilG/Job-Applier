/**
 * Milestone 27: the multi-model OpenCode cascade, Codex web research, curated X accounts with
 * author-reply routing, the writer health check and the multi-model benchmark. All offline.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { OPENCODE_MODELS_DEFAULT, WRITER_PROVIDER_IDS, WRITER_MODELS_DEFAULT } from "../src/config.js";
import { migratePolicy } from "../src/run/policy.js";
import { providerCommand, probeTargets, opencodeModelsOf, singleModelOf } from "../src/writer/harness.js";
import { validateResearch, needsCitations, type ResearchResult } from "../src/outreach/researchSchema.js";
import { isNoisyBrief, needsHarnessResearch, scrapeFinding, recipientOf } from "../src/outreach/harnessResearch.js";
import { verifiedCompanyHook, cleanCompanyName, evalTagLine, hasEvalTag, EVAL_TAG_PREFIX, deterministicSlots, renderPlaybookOutreach } from "../src/outreach/playbook.js";
import { playbookProblems } from "../src/outreach/playbookEval.js";
import { hasTrainingInstituteContext } from "../src/outreach/playbookEval.js";
import { isHandOnlyDestination, routeTweet, allTweetLinks, isCuratedSource, isAggregator } from "../src/sources/xDiscover.js";
import { deliver } from "../src/outreach/delivery.js";
import { XOutreachFile, type OutreachEntry } from "../src/sources/xSchema.js";
import { pickBenchmarkLeads, rankBenchmarks, formatWriterEval, scoreDraft, type WriterBenchmark } from "../src/analytics/writerEval.js";
import { loadProfile } from "../src/profile/schema.js";
import { loadPolicy } from "../src/run/policy.js";

const profile = loadProfile();
const dirs: string[] = [];

const lead = (over: Partial<OutreachEntry> = {}): OutreachEntry => XOutreachFile.parse({ version: 1, entries: [{
  id: "domain:acme.invalid", tweetUrl: "https://acme.invalid/jobs", founderHandle: "acme", company: "Acme",
  domain: "acme.invalid", sourceKind: "email_hiring", email: "careers@acme.invalid", roleSummary: "Software Engineer",
  status: "new", discoveredAt: "2026-11-01", updatedAt: "2026-11-01", ...over,
}] }).entries[0]!;

describe("freebuff removal and graceful policy migration", () => {
  it("no longer lists freebuff as a provider", () => {
    expect(WRITER_PROVIDER_IDS).not.toContain("freebuff");
    expect(WRITER_MODELS_DEFAULT.freebuff).toBeUndefined();
    expect(WRITER_PROVIDER_IDS).toEqual(["codex", "antigravity", "opencode", "local", "human"]);
  });

  it("folds an old policy's freebuff entry into opencode instead of failing", () => {
    const old = {
      version: 1, target: 5,
      writerChain: ["codex", "freebuff", "antigravity", "opencode", "local", "human"],
      writerProviders: { codex: true, freebuff: true, antigravity: true, opencode: true },
      writerModels: { codex: "x", freebuff: "auto", antigravity: "y" },
    };
    const migrated = migratePolicy(old) as Record<string, unknown>;
    expect(migrated.writerChain).toEqual(["codex", "opencode", "antigravity", "local", "human"]);
    expect(Object.keys(migrated.writerProviders as object)).not.toContain("freebuff");
    expect(Object.keys(migrated.writerModels as object)).not.toContain("freebuff");
    // The migrated shape still parses against today's schema.
    expect(() => migratePolicy(migrated)).not.toThrow();
  });

  it("drops a retired provider that has no successor", () => {
    const migrated = migratePolicy({ version: 1, writerChain: ["codex", "vanished", "human"] }) as Record<string, unknown>;
    expect(migrated.writerChain).toEqual(["codex", "human"]);
  });
});

describe("the OpenCode model cascade", () => {
  it("defaults to beam, deepseek, nvidia step-5-preview and hy4-flash-free in order", () => {
    expect(OPENCODE_MODELS_DEFAULT).toEqual([
      "opencode/beam-free",
      "opencode/deepseek-v4.1-flash-free",
      "nvidia/stepfun-ai/step-5-preview",
      "opencode/hy4-flash-free",
    ]);
  });

  it("walks every enabled model before the chain moves on", () => {
    expect(opencodeModelsOf(undefined)).toEqual([...OPENCODE_MODELS_DEFAULT]);
  });

  it("skips a disabled model without touching its quota", () => {
    const policy = { opencodeModels: [...OPENCODE_MODELS_DEFAULT], opencodeDisabled: ["opencode/beam-free"] } as never;
    const models = opencodeModelsOf(policy);
    expect(models).not.toContain("opencode/beam-free");
    expect(models[0]).toBe("opencode/deepseek-v4.1-flash-free");
  });

  it("keeps an NVIDIA-priced model last so quota is preserved", () => {
    const models = opencodeModelsOf(undefined);
    expect(models.indexOf("nvidia/stepfun-ai/step-5-preview")).toBeGreaterThan(models.indexOf("opencode/beam-free"));
    expect(models.indexOf("nvidia/stepfun-ai/step-5-preview")).toBeGreaterThan(models.indexOf("opencode/deepseek-v4.1-flash-free"));
  });

  it("probes codex (account default), antigravity, the OpenCode cascade and local", () => {
    // The shipped default chain is the full provider list; a policy may narrow it.
    const defaults = probeTargets(undefined);
    expect(defaults.map((t) => t.model)).toEqual([
      // An empty Codex model means the account default, which is the point.
      "", "gemini-4-hydrogen-low",
      "opencode/beam-free", "opencode/deepseek-v4.1-flash-free",
      "nvidia/stepfun-ai/step-5-preview", "opencode/hy4-flash-free",
      "kev-4b",
    ]);
    expect(defaults.filter((t) => t.provider === "codex")).toEqual([{ provider: "codex", model: "" }]);
    const policy = loadPolicy();
    if (policy) {
      const live = probeTargets(policy);
      expect(live.some((t) => t.provider === "opencode")).toBe(true);
      expect(live.map((t) => t.model).join(" ")).toContain("beam-free");
    }
  });
});

describe("verified provider invocations", () => {
  it("omits codex -m when the model is empty, and reads the prompt from stdin", () => {
    const cmd = providerCommand("codex", "", "Return JSON {\"ok\":true}");
    expect(cmd?.args).not.toContain("-m");
    expect(cmd?.args).toContain("--json");
    expect(cmd?.args).toContain("--ephemeral");
    expect(cmd?.args).toContain("--skip-git-repo-check");
    expect(cmd?.stdin).toBe("Return JSON {\"ok\":true}");
    // The prompt itself is never an argv the shell has to parse.
    expect(cmd?.args.join(" ")).not.toContain("Return JSON");
  });

  it("passes -m when a codex model is named", () => {
    const cmd = providerCommand("codex", "gpt-6-luna", "hi");
    const at = cmd?.args.indexOf("-m") ?? -1;
    expect(at).toBeGreaterThan(-1);
    expect(cmd?.args[at + 1]).toBe("gpt-6-luna");
  });

  it("enables codex web search for research but not for drafting", () => {
    const research = providerCommand("codex", "", "research", { webSearch: true });
    const draft = providerCommand("codex", "", "draft", { webSearch: false });
    expect(research?.args.join(" ")).not.toContain("web_search=disabled");
    expect(draft?.args.join(" ")).toContain("web_search=disabled");
  });

  it("never passes --agent to antigravity", () => {
    for (const opts of [{}, { webSearch: true }]) {
      const cmd = providerCommand("antigravity", "gemini-4-hydrogen-low", "hi", opts);
      expect(cmd?.args.join(" ")).not.toContain("--agent");
      expect(cmd?.args).toContain("--model");
      expect(cmd?.args).toContain("gemini-4-hydrogen-low");
      // The prompt must be one argument, never re-split by a shell.
      expect(cmd?.args.filter((a) => a.startsWith("-p="))).toHaveLength(1);
    }
  });

  it("uses the exact opencode run invocation", () => {
    const cmd = providerCommand("opencode", "opencode/beam-free", "hi");
    expect(cmd?.args).toEqual(["run", "--format", "json", "--model", "opencode/beam-free", "hi"]);
    expect(singleModelOf(undefined, "antigravity")).toBe("gemini-4-hydrogen-low");
  });
});

describe("the validated research contract", () => {
  const base: ResearchResult = {
    companySummary: null, productHook: null, companyType: null, recipientFirstName: null,
    recipientRole: null, publicTechStack: [], sourceUrls: [],
  };

  it("accepts a fully unknown answer", () => {
    expect(() => validateResearch(base)).not.toThrow();
    expect(needsCitations(base)).toBe(false);
  });

  it("rejects a claim with no cited URL", () => {
    expect(() => validateResearch({ ...base, productHook: "a practical developer platform" }))
      .toThrow(/cites no source URL/);
  });

  it("accepts a claim that cites its source", () => {
    const r = validateResearch({ ...base, productHook: "a practical developer platform", sourceUrls: ["https://acme.invalid/about"] });
    expect(r.productHook).toBe("a practical developer platform");
    expect(r.sourceUrls).toHaveLength(1);
  });

  it("rejects a shape with an invented field", () => {
    expect(() => validateResearch({ ...base, inventedFact: "yes" })).toThrow(/invalid research/);
  });
});

describe("the hybrid research trigger", () => {
  it("treats a missing, thin or JS-polluted brief as needing research", () => {
    expect(isNoisyBrief(undefined)).toBe(true);
    expect(isNoisyBrief({ companySummary: "too short", productNotes: "", stackHints: "", hiringNotes: "", sources: [], fetchedAt: "x" })).toBe(true);
    expect(isNoisyBrief({ companySummary: "document.getElementById('main-content')?.focus()", productNotes: "", stackHints: "", hiringNotes: "", sources: [], fetchedAt: "x" })).toBe(true);
    expect(isNoisyBrief({ companySummary: "Acme is a practical developer platform for small engineering teams.", productNotes: "", stackHints: "", hiringNotes: "", sources: [], fetchedAt: "x" })).toBe(false);
  });

  it("triggers on a personal email with an unknown recipient", () => {
    const unknown = lead({ email: "sharashetty@acme.invalid", contacts: [{ email: "sharashetty@acme.invalid", roleKind: "general", sourceUrl: "x", foundAt: "x" }] });
    expect(needsHarnessResearch(unknown, "sharashetty@acme.invalid")).toBe(true);
    // A clean brief and a known recipient need no research call.
    const known = lead({
      email: "vinayak@acme.invalid",
      researchBrief: { companySummary: "Acme is a practical developer platform for teams.", productNotes: "", stackHints: "", hiringNotes: "", sources: ["https://acme.invalid/"], fetchedAt: "x" },
      contacts: [{ email: "vinayak@acme.invalid", roleKind: "engineering", name: "Vinayak Rao", sourceUrl: "x", foundAt: "x" }],
    });
    expect(needsHarnessResearch(known, "vinayak@acme.invalid")).toBe(false);
  });

  it("never reads a hook out of markup or script", () => {
    const noisy = lead({ researchBrief: { companySummary: "Where <span class=\"polaris-color-text-on-dark\">real-world expertise</span> meets complex technology at global scale.", productNotes: "document.getElementById('x')", stackHints: "", hiringNotes: "", sources: [], fetchedAt: "x" } });
    expect(verifiedCompanyHook(noisy)).toBe("");
  });

  it("falls back to the research productHook when the brief is noisy", () => {
    const noisy = lead({
      researchBrief: { companySummary: "document.getElementById('main-content')", productNotes: "", stackHints: "", hiringNotes: "", sources: [], fetchedAt: "x" },
      research: { productHook: "an IT staffing and project delivery consultancy", sourceUrls: ["https://teksystems.com/"] },
    });
    const slots = deterministicSlots(noisy, profile);
    expect(slots.companyHook).toBe("an IT staffing and project delivery consultancy");
  });

  it("prefers a verified contact name over a guessed one", () => {
    expect(recipientOf(lead({ contacts: [{ email: "sharashetty@teksystems.com", roleKind: "general", sourceUrl: "x", foundAt: "x" }] }), "sharashetty@teksystems.com").firstName).toBeNull();
    expect(recipientOf(lead({ contacts: [{ email: "vinayak@acme.invalid", roleKind: "engineering", name: "Vinayak Rao", sourceUrl: "x", foundAt: "x" }] }), "vinayak@acme.invalid").firstName).toBe("Vinayak");
  });

  it("reads a stack out of the scrape without a harness call", () => {
    const found = scrapeFinding(lead({ researchBrief: { companySummary: "Acme builds a practical developer platform with TypeScript and Node.js.", productNotes: "", stackHints: "", hiringNotes: "", sources: ["https://acme.invalid/"], fetchedAt: "x" } }));
    expect(found.publicTechStack).toContain("TypeScript");
    expect(found.companySummary).toContain("practical developer platform");
  });
});

describe("Template 2 hook and verified first name", () => {
  it("injects the hook into sentence 1 for a named role", () => {
    const entry = lead({
      roleSummary: "Backend Engineer",
      research: { productHook: "a practical developer platform for small engineering teams", sourceUrls: ["https://acme.invalid/about"] },
    });
    const slots = deterministicSlots(entry, profile);
    const r = renderPlaybookOutreach("role_hiring", slots, { companyName: "Acme", roleTitle: "Backend Engineer", projectId: "", skillPair: ["TypeScript", "Node.js"], companyHook: "", followupReason: "", dmBlanks: { hookLine: "", skillLine: "" }, commentDraft: "" });
    expect(r.body).toContain("I came across the Backend Engineer opportunity at Acme, noticed your work on a practical developer platform for small engineering teams, and wanted to reach out directly.");
    const words = r.body.trim().split(/\s+/).length;
    expect(words).toBeGreaterThanOrEqual(85);
    expect(words).toBeLessThanOrEqual(140);
    expect(r.body).not.toContain("—");
    expect(r.body).not.toContain("–");
    expect((r.body.match(/https?:\/\//g) ?? []).length).toBeLessThanOrEqual(2);
  });

  it("uses the researched first name in the greeting", () => {
    const entry = lead({
      roleSummary: "Backend Engineer", email: "sharashetty@teksystems.com",
      research: { recipientFirstName: "Shara", sourceUrls: ["https://teksystems.com/about"] },
    });
    const slots = deterministicSlots(entry, profile);
    expect(slots.recipientFirstName).toBe("Shara");
    const r = renderPlaybookOutreach("role_hiring", slots, { companyName: "Acme", roleTitle: "Backend Engineer", projectId: "", skillPair: ["TypeScript", "Node.js"], companyHook: "", followupReason: "", dmBlanks: { hookLine: "", skillLine: "" }, commentDraft: "" });
    expect(r.body.split("\n")[0]).toBe("Hi Shara,");
  });
});

describe("the eval footer tag is never sendable", () => {
  it("marks an eval draft", () => {
    expect(EVAL_TAG_PREFIX).toBe("[EVAL |");
    expect(hasEvalTag("Hi there,\nbody\n[EVAL | research: codex/gpt-6-luna | draft: opencode/beam-free ]")).toBe(true);
    expect(hasEvalTag("Hi there,\nbody")).toBe(false);
    expect(evalTagLine("codex/gpt-6-luna", "opencode/beam-free")).toContain("research: codex/gpt-6-luna");
    expect(evalTagLine("", "")).toContain("research: scrape");
  });

  it("is rejected by the playbook gates", () => {
    const entry = lead();
    const problems = playbookProblems({
      subject: "Backend Engineer at Acme",
      body: `Hi Acme team,\nI came across the role and wanted to reach out directly.\n\n${evalTagLine("codex/gpt-6-luna", "opencode/beam-free")}`,
      kind: "initial",
      selectedProject: "",
    }, profile, entry);
    expect(problems.some((p) => /eval footer tag/.test(p))).toBe(true);
  });

  it("is rejected by delivery before any Gmail call", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-m27-tag-"));
    dirs.push(dir);
    const resume = path.join(dir, "resume.pdf");
    writeFileSync(resume, "%PDF-1.4 test");
    const localProfile = { ...profile, resume: { ...profile.resume, path: resume } };
    const files = { outreach: path.join(dir, "o.json"), csv: path.join(dir, "o.csv"), policy: path.join(dir, "p.json") };
    writeFileSync(files.outreach, JSON.stringify(XOutreachFile.parse({ entries: [lead()] })));
    writeFileSync(files.policy, JSON.stringify({ version: 1, outreachSendEnabled: false }));
    await expect(deliver({
      id: lead().id, tier: "tier2_draft", to: "careers@acme.invalid",
      subject: "Backend Engineer at Acme",
      body: `Hi Acme team,\nI came across the role.\n\n${evalTagLine("codex/gpt-6-luna", "opencode/beam-free")}`,
    }, files, { profile: localProfile })).rejects.toThrow(/eval footer tag/);
  });
});

describe("curated X accounts and author-reply routing", () => {
  const tweet = (over: Record<string, unknown> = {}) => ({
    tweetUrl: "https://x.com/Aditya_Chawla20/status/2127743797149004219",
    tweetId: "2127743797149004219",
    authorHandle: "@Aditya_Chawla20",
    text: "MKS: Computer Science Engineer Intern | Gurugram on-site. Apply links in reply.",
    expandedUrls: [],
    sourceKind: "watchlist" as const,
    authorReplies: [{ tweetId: "2127744219452461494", text: "1. MKS: https://t.co/qkBcBhXEcS", expandedUrls: ["https://t.co/qkBcBhXEcS"] }],
    ...over,
  });

  it("takes links from the author reply when the parent has none", async () => {
    const route = await routeTweet(tweet() as never);
    // t.co is resolved, so the ATS is recognised and routed to discover.
    expect(route.kind).toBe("ats");
    expect(allTweetLinks(tweet() as never)).toEqual(["https://t.co/qkBcBhXEcS"]);
  });

  it("sends an aggregator's parent-only links through the parent when there are none", async () => {
    const route = await routeTweet(tweet({ expandedUrls: ["https://boards.greenhouse.io/acme/jobs/1"], authorReplies: [] }) as never);
    expect(route.kind).toBe("ats");
    expect(route.url).toContain("greenhouse.io");
  });

  it("routes LinkedIn sign-in job links to Apply by Hand", () => {
    expect(isHandOnlyDestination("https://in.linkedin.com/jobs/view/backend-engineer-at-xloud-4495625122")).toBe(true);
    expect(isHandOnlyDestination("https://www.linkedin.com/jobs/view/123")).toBe(true);
  });

  it("routes real ATSes to discover and company portals to hand", () => {
    expect(isHandOnlyDestination("https://boards.greenhouse.io/acme/jobs/1")).toBe(false);
    expect(isHandOnlyDestination("https://jobs.lever.co/acme/role")).toBe(false);
    expect(isHandOnlyDestination("https://mksinst.wd1.myworkdayjobs.com/MKSCareersEMEA/job/R20784")).toBe(false);
    expect(isHandOnlyDestination("https://careers.arm.com/en/job/bengaluru/role/33099")).toBe(true);
    expect(isHandOnlyDestination("https://binary.so/KkYxqpf")).toBe(true);
    // A string that is not a URL is dropped, never hand-applied.
    expect(isHandOnlyDestination("not a url")).toBe(false);
  });

  it("treats a curated account as a source even though it reposts jobs", () => {
    // The default blocklist does not name this handle, so the curated flag is what keeps it.
    expect(isAggregator("Aditya_Chawla20")).toBe(false);
    // With no watchlist file the flag is absent, so a non-curated call stays conservative.
    expect(isCuratedSource("@Aditya_Chawla20", "data/runs/writer-sandbox/absent-watchlist.json")).toBe(false);
  });
});

describe("the writer benchmark", () => {
  const entries = XOutreachFile.parse({ version: 1, entries: [
    lead({ id: "email:1", sourceKind: "email_hiring", draft: { subject: "s", body: "b", kind: "initial", createdAt: "", approved: false } }),
    lead({ id: "local:2", sourceKind: "local_company", draft: { subject: "s", body: "b", kind: "initial", createdAt: "", approved: false } }),
    lead({ id: "x:3", sourceKind: "x", draft: { subject: "s", body: "b", kind: "initial", createdAt: "", approved: false } }),
    lead({ id: "funded:4", sourceKind: "funded_radar", draft: { subject: "s", body: "b", kind: "initial", createdAt: "", approved: false } }),
    lead({ id: "gully:5", sourceKind: "gullyhire", draft: { subject: "s", body: "b", kind: "initial", createdAt: "", approved: false } }),
  ] }).entries;

  it("picks one lead per source kind for diversity", () => {
    const picked = pickBenchmarkLeads(entries, 5);
    expect(picked).toHaveLength(5);
    expect(new Set(picked.map((e) => e.sourceKind)).size).toBe(5);
  });

  it("ranks on the nine-check pass rate then the quality scores then latency", () => {
    const row = (over: Partial<WriterBenchmark>): WriterBenchmark => ({
      model: "m", provider: "p", drafts: 5, passRate: 1, autoSendReady: 5,
      avgPersonalization: 0.8, avgStack: 0.8, avgSpam: 0.1, avgProfessional: 0.9, p50LatencyMs: 1000, ...over,
    });
    const best = row({ model: "best" });
    const fast = row({ model: "fast", passRate: 0.4, avgPersonalization: 0.9, p50LatencyMs: 100 });
    const ranked = rankBenchmarks([fast, best]);
    expect(ranked[0]!.model).toBe("best");
    expect(ranked[1]!.model).toBe("fast");
  });

  it("prints a readable table", () => {
    const out = formatWriterEval({ at: "2026-12-01T00:00:00Z", models: [], samples: [] });
    expect(out).toContain("model");
    expect(out).toContain("9-check pass");
    const withModel = formatWriterEval({ at: "2026-12-01T00:00:00Z", models: [{
      model: "beam-free", provider: "opencode", drafts: 5, passRate: 0.8, autoSendReady: 4,
      avgPersonalization: 0.5, avgStack: 0.7, avgSpam: 0.15, avgProfessional: 0.9, p50LatencyMs: 3200,
    }], samples: [] });
    expect(withModel).toContain("opencode/beam-free");
    expect(withModel).toContain("80%");
  });

  it("scores the draft it is given, through the same gates a live draft faces", async () => {
    const body = `Hi Acme team,\nI came across the Backend Engineer opportunity at Acme and wanted to reach out directly.\n\nI'm a full stack developer with hands-on experience in TypeScript and Node.js. I've worked on Composable E-Commerce Platform, where I built the storefront APIs, the order flow and catalog caching that keep the checkout path fast under load. Most recently, I interned as a backend engineer at Opal Works, building and maintaining production web services.\n\nAre you still considering candidates for this position? I'd love to be considered.\n\nThanks,\nDharmil Gajjar`;
    const clean = lead({
      draft: { subject: "Backend Engineer at Acme", body, kind: "initial", createdAt: "", approved: false },
      draftEval: { passed: true, deterministicPassed: true, kevPassed: true, kevReasons: [], reasons: [], scores: { is_personalized_to_company: 0.6, matches_candidate_stack: 0.7, sounds_like_spam_or_template: 0.1, professional_and_concise: 0.9 }, evaluatedAt: "" },
    });
    // The benchmark scores the draft the sweep rendered, not the one stored on the lead.
    expect((await scoreDraft({ subject: "Backend Engineer at Acme", body, kind: "initial" }, clean, profile)).pass).toBe(true);
    // A quality shortfall stops the draft being counted ready.
    const weak = lead({
      draft: { subject: "Backend Engineer at Acme", body, kind: "initial", createdAt: "", approved: false },
      draftEval: { passed: false, deterministicPassed: true, kevPassed: false, kevReasons: [], reasons: [], scores: { is_personalized_to_company: 0.3, matches_candidate_stack: 0.7, sounds_like_spam_or_template: 0.1, professional_and_concise: 0.9 }, evaluatedAt: "" },
    });
    expect((await scoreDraft({ subject: "Backend Engineer at Acme", body, kind: "initial" }, weak, profile)).pass).toBe(false);
    const tagged = lead({
      draft: { subject: "Backend Engineer at Acme", body: `${body}\n\n${evalTagLine("codex/gpt-6-luna", "opencode/beam-free")}`, kind: "initial", createdAt: "", approved: false },
      draftEval: clean.draftEval,
    });
    // The eval footer is a send gate, not a quality one, so a tagged draft still scores.
    expect((await scoreDraft({ subject: "Backend Engineer at Acme", body: tagged.draft!.body, kind: "initial" }, tagged, profile)).pass).toBe(true);
  });
});

describe("company naming still keeps acronyms", () => {
  it("renders Sarvam AI and Composio", () => {
    expect(cleanCompanyName("sarvam.ai")).toBe("Sarvam AI");
    expect(cleanCompanyName("sarvam ai")).toBe("Sarvam AI");
    expect(cleanCompanyName("composio.dev")).toBe("Composio");
  });

  it("still blocks a training institute lead", () => {
    const bad = lead({ company: "Ascent Courses", domain: "ascentcourses.com" });
    expect(hasTrainingInstituteContext(bad)).toBe(true);
  });
});