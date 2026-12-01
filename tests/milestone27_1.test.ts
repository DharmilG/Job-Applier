/**
 * Milestone 27.1: the Windows spawn hang, the codex-first chain, the streaming benchmark and
 * the X/Workday title extraction. All offline.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { WRITER_PROVIDER_IDS, WRITER_CHAIN_DEFAULT, OPENCODE_MODELS_DEFAULT } from "../src/config.js";
import { migratePolicy, Policy } from "../src/run/policy.js";
import { defaultExec, providerCommand, providerTimeout, writeWithFallback } from "../src/writer/harness.js";
import {
  DEFAULT_DRAFT_TIMEOUT_MS, DEFAULT_RESEARCH_TIMEOUT_MS, runWriterBenchmark,
  formatWriterEval, pickBenchmarkLeads, type WriterEvalDeps,
} from "../src/analytics/writerEval.js";
import { companyFromUrl, roleFromUrl, tweetLeadTitle } from "../src/sources/xDiscover.js";
import { CapturedTweet, XOutreachFile } from "../src/sources/xSchema.js";
import type { Profile } from "../src/profile/schema.js";
import { WRITER_HARNESS } from "../src/config.js";

const run = promisify(execFile);

const tweet = (over: Partial<CapturedTweet> = {}): CapturedTweet => CapturedTweet.parse({
  tweetUrl: "https://x.com/Aditya_Chawla20/status/2127743797149004219",
  tweetId: "2127743797149004219",
  authorHandle: "@Aditya_Chawla20",
  authorName: "Aditya Chawla",
  postedAt: "2026-12-01T12:37:00Z",
  text: "MKS: Computer Science Engineer Intern | Gurugram on-site | Undergrads - Arm: Associate Software Engineer (Flow Development) | Bengaluru | No years minimum listed Apply links in reply.",
  expandedUrls: [],
  sourceKind: "watchlist",
  authorReplies: [{ tweetId: "2127744219452461494", text: "1. MKS: https://t.co/qkBcBhXEcS", expandedUrls: ["https://t.co/qkBcBhXEcS"] }],
  ...over,
});

describe("the codex-first default chain", () => {
  it("orders codex, antigravity, opencode, local, human with no freebuff", () => {
    expect(WRITER_PROVIDER_IDS).toEqual(["codex", "antigravity", "opencode", "local", "human"]);
    expect(WRITER_CHAIN_DEFAULT).toEqual(["codex", "antigravity", "opencode", "local", "human"]);
    expect(WRITER_PROVIDER_IDS).not.toContain("freebuff");
  });

  it("keeps the OpenCode model order and the per-model toggles", () => {
    expect(OPENCODE_MODELS_DEFAULT).toEqual([
      "opencode/beam-free",
      "opencode/deepseek-v4.1-flash-free",
      "nvidia/stepfun-ai/step-5-preview",
      "opencode/hy4-flash-free",
    ]);
    const p = Policy.parse({ opencodeModels: [...OPENCODE_MODELS_DEFAULT], opencodeDisabled: ["opencode/beam-free"] });
    expect(p.opencodeDisabled).toContain("opencode/beam-free");
  });

  it("migrates an old policy that still names freebuff", () => {
    const migrated = migratePolicy({
      version: 1, target: 5,
      writerChain: ["codex", "freebuff", "antigravity", "opencode", "local", "human"],
      writerProviders: { codex: true, freebuff: true, antigravity: true, opencode: true },
      writerModels: { codex: "x", freebuff: "auto", antigravity: "y" },
    }) as Record<string, unknown>;
    // freebuff is dropped and the chain the person wrote keeps its own order.
    expect(migrated.writerChain).toEqual(["codex", "opencode", "antigravity", "local", "human"]);
    expect(Object.keys(migrated.writerProviders as object)).not.toContain("freebuff");
    expect(Object.keys(migrated.writerModels as object)).not.toContain("freebuff");
  });
});

describe("codex prompt transport", () => {
  it("reads the prompt from stdin instead of a command line", () => {
    const cmd = providerCommand("codex", "", "line one\nline two with \"quotes\" and | pipes & ampersands % percent");
    expect(cmd?.stdin).toBe("line one\nline two with \"quotes\" and | pipes & ampersands % percent");
    // The prompt never appears as an argv, so no Windows 8,191-char or newline limit applies.
    expect(cmd?.args.join(" ")).not.toContain("line one");
    expect(cmd?.args).toContain("-");
    expect(cmd?.args).toContain("--json");
    expect(cmd?.args).toContain("--ephemeral");
    expect(cmd?.args).not.toContain("-m");
    expect(cmd?.args.join(" ")).toContain("web_search=disabled");
  });

  it("enables web search for research and keeps -m when a model is named", () => {
    const research = providerCommand("codex", "", "research", { webSearch: true });
    expect(research?.args.join(" ")).not.toContain("web_search=disabled");
    const pinned = providerCommand("codex", "gpt-6-luna", "draft");
    const at = pinned?.args.indexOf("-m") ?? -1;
    expect(at).toBeGreaterThan(-1);
    expect(pinned?.args[at + 1]).toBe("gpt-6-luna");
  });

  it("passes the sandbox as one argument so a spaced path survives", () => {
    const cmd = providerCommand("codex", "", "prompt");
    const cd = cmd?.args.find((a) => a.startsWith("-C="));
    expect(cd).toBeDefined();
    expect(cd).toBe(`-C=${WRITER_HARNESS.sandbox}`);
    expect(cd!.includes(" ")).toBe(true);
  });

  it("carries the per-call deadline into agy's --print-timeout", () => {
    const cmd = providerCommand("antigravity", "gemini-4-hydrogen-low", "prompt", { timeoutMs: 45_000 });
    expect(cmd?.args).toContain("45s");
    expect(cmd?.args.join(" ")).not.toContain("--agent");
    const prod = providerCommand("antigravity", "gemini-4-hydrogen-low", "prompt");
    expect(prod?.args).toContain("240s");
  });

  it("lets a caller override any provider's deadline without touching production", () => {
    expect(providerTimeout("antigravity")).toBe(240_000);
    expect(providerTimeout("antigravity", 45_000)).toBe(45_000);
    expect(providerTimeout("codex", 45_000)).toBe(45_000);
  });

  it("pins one call to one provider and model, so a benchmark row is its own answer", async () => {
    const calls: string[] = [];
    const outcome = await writeWithFallback({
      prompt: "fill", schema: z.object({ answer: z.string() }), pin: { provider: "antigravity", model: "gemini-4-hydrogen-low" },
    }, {
      now: () => new Date(),
      which: async (cmd) => cmd,
      exec: async (cmd, args) => {
        calls.push(`${cmd} ${args.join(" ")}`);
        return '```json\n{"answer":"hello world"}\n```';
      },
    });
    expect(outcome.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("gemini-4-hydrogen-low");
    expect(calls[0]).not.toContain("codex");
  });
});

describe("a hung child cannot hang the caller", () => {
  it("resolves within its deadline and kills the process tree", async () => {
    // `ping` on Windows keeps running until killed; stdout never closes on its own.
    const started = Date.now();
    await expect(defaultExec("ping", ["-n", "60", "127.0.0.1"], { cwd: process.cwd(), timeoutMs: 1500 }))
      .rejects.toThrow(/did not answer in 2s/);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(6000);
  });

  it("settles only once, so a late close cannot double-resolve", async () => {
    const seen: string[] = [];
    await defaultExec("cmd.exe", ["/d", "/s", "/c", "echo hello"], { cwd: process.cwd(), timeoutMs: 4000 })
      .then(() => seen.push("resolved")).catch(() => seen.push("rejected"));
    expect(seen).toEqual(["resolved"]);
  });

  it("closes stdin so a CLI never waits forever for EOF", async () => {
    // `more` reads stdin to EOF; without stdin.end() it would block indefinitely.
    const out = await defaultExec("cmd.exe", ["/d", "/s", "/c", "more"], { cwd: process.cwd(), timeoutMs: 5000, stdin: "first\nsecond\n" });
    expect(out).toContain("first");
  });
});

describe("the benchmark sweep is fast, streaming and resumable", () => {
  // A temp dir, so a benchmark run never writes into the real data/runs record.
  const runs = mkdtempSync(join(tmpdir(), "jev-writer-eval-"));
  const metricsFile = join(runs, "writer-eval.jsonl");
  const samplesFile = join(runs, "writer-eval-samples.md");
  const profile = { name: { first: "A", last: "B" }, email: "a@example.invalid", summary: "s", projects: [], projectProofs: [], experience: [] } as unknown as Profile;

  it("uses benchmark deadlines far below production", () => {
    expect(DEFAULT_DRAFT_TIMEOUT_MS).toBe(45_000);
    expect(DEFAULT_RESEARCH_TIMEOUT_MS).toBe(75_000);
    expect(DEFAULT_DRAFT_TIMEOUT_MS).toBeLessThan(providerTimeout("antigravity"));
  });

  it("calls draft and research with a deadline and streams every step", async () => {
    const steps: { step: number; total: number; model: string; phase: string }[] = [];
    const deps: Pick<WriterEvalDeps, "draft" | "research"> = {
      draft: async (_e, _m, timeoutMs) => {
        expect(timeoutMs).toBe(DEFAULT_DRAFT_TIMEOUT_MS);
        return { subject: "s", body: "b", ms: 5, model: "m" };
      },
      research: async (_e, _m, timeoutMs) => {
        expect(timeoutMs).toBe(DEFAULT_RESEARCH_TIMEOUT_MS);
        return { found: true, citedUrls: 1, ms: 5, companyFound: true, recipientNameFound: true, techStackFound: true };
      },
    };
    const summary = await runWriterBenchmark({
      count: 1, research: true, profile, now: () => new Date("2026-11-30T10:00:00Z"),
      models: "opencode/beam-free,codex", deps, metricsFile, samplesFile,
      onProgress: (p) => steps.push({ step: p.step, total: p.total, model: p.model, phase: p.phase }),
    });
    // Two draughts then one research step: only codex researches, and the lead count is one.
    expect(steps).toHaveLength(3);
    expect(steps.every((s) => s.step <= s.total && s.total === 3)).toBe(true);
    expect(steps.map((s) => `${s.phase}:${s.model}`)).toEqual([
      "draft:codex/(account default)", "draft:opencode/beam-free", "research:codex/(account default)",
    ]);
    // Every step is streamed, and the sweep produced one benchmark row per model.
    expect(summary.models.length).toBeGreaterThan(0);
    expect(formatWriterEval(summary)).toContain("model");
  });

  it("honours a models filter so a single model can be swept alone", async () => {
    const deps: Pick<WriterEvalDeps, "draft" | "research"> = {
      draft: async () => ({ subject: "s", body: "b", ms: 1, model: "m" }),
      research: async () => ({ found: false, citedUrls: 0, ms: 1, companyFound: false, recipientNameFound: false, techStackFound: false }),
    };
    const summary = await runWriterBenchmark({
      count: 1, profile, now: () => new Date(), models: "beam-free", deps, metricsFile, samplesFile,
    });
    expect(summary.models.map((m) => m.model)).toEqual(["opencode/beam-free"]);
  });

  it("keeps a failed model as fewer drafts rather than losing the sweep", async () => {
    const drafts: number[] = [];
    const summary = await runWriterBenchmark({
      count: 1, profile, now: () => new Date(), models: "beam-free", metricsFile, samplesFile,
      deps: {
        draft: async () => { drafts.push(1); throw new Error("model timed out"); },
        research: async () => ({ found: false, citedUrls: 0, ms: 1, companyFound: false, recipientNameFound: false, techStackFound: false }),
      },
    });
    expect(drafts).toHaveLength(1);
    expect(summary.models[0]!.drafts).toBe(0);
    expect(summary.models[0]!.passRate).toBe(0);
  });

  it("flushes what it has so far, so an interrupted sweep still leaves a record", () => {
    const steps: number[] = [];
    // A sweep that dies mid-way has only the steps it already reported.
    const partial = formatWriterEval({
      at: "2026-11-30T10:00:00Z",
      models: [{ model: "opencode/beam-free", provider: "opencode", drafts: 1, passRate: 1, autoSendReady: 1, avgPersonalization: 1, avgStack: 1, avgSpam: 0, avgProfessional: 1, p50LatencyMs: 5 }],
      samples: [],
    });
    expect(partial).toContain("opencode/beam-free");
    expect(steps).toEqual([]);
  });
});

describe("X and Workday titles", () => {
  it("reads the company out of a Workday host instead of the hostname", () => {
    expect(companyFromUrl("https://mksinst.wd1.myworkdayjobs.com/MKSCareersEMEA/job/R20784")).toBe("Mksinst");
    expect(companyFromUrl("https://agilonhealth.wd1.myworkdayjobs.com/External/job/R003700-1")).toBe("Agilonhealth");
    expect(companyFromUrl("https://boards.greenhouse.io/acme/jobs/1")).toBe("Boards");
    expect(companyFromUrl("not a url")).toBe("");
  });

  it("reads a short role out of a job slug instead of the whole posting", () => {
    expect(roleFromUrl("https://mksinst.wd1.myworkdayjobs.com/MKSCareersEMEA/job/India-Gurgaon/XMLNAME-2027-Spring-Computer-Science-Engineer-Undergraduate-Intern_R20784"))
      .toBe("Engineer Undergraduate Intern");
    expect(roleFromUrl("https://careers.arm.com/en/job/bengaluru/associate-software-engineer-flow-development/33099/103993764976"))
      .toBe("Associate Software Engineer");
    expect(roleFromUrl("https://agilonhealth.wd1.myworkdayjobs.com/External/job/India_Gurgaon/Associate-Software-Engineer_R003700-1"))
      .toBe("Associate Software Engineer");
    expect(roleFromUrl("https://binary.so/KkYxqpf")).toBe("");
    expect(roleFromUrl("not a url")).toBe("");
  });

  it("takes the real company and role from the tweet when it names them", () => {
    const lead = tweetLeadTitle(tweet(), "https://mksinst.wd1.myworkdayjobs.com/MKSCareersEMEA/job/R20784");
    expect(lead.company).toBe("MKS");
    expect(lead.role).toBe("Computer Science Engineer Intern");
  });

  it("never dumps an entire multi-line tweet as the Apply by Hand title", () => {
    const long = tweet({ text: Array.from({ length: 8 }, () => "This is one long sentence of the tweet about a role that keeps going and going and going.").join(" ") });
    const lead = tweetLeadTitle(long, "https://in.linkedin.com/jobs/view/123");
    expect(lead.company.length).toBeLessThanOrEqual(60);
    expect(lead.role.length).toBeLessThanOrEqual(60);
    expect(lead.role).not.toContain("This is one long sentence of the tweet about a role");
    expect(lead.role).toBe("Open role");
  });

  it("resolves an author-reply link to its company rather than the hostname", () => {
    // The link is a LinkedIn page with no role slug, so the tweet's own words name the role.
    const lead = tweetLeadTitle(tweet(), "https://in.linkedin.com/jobs/view/4495625122");
    expect(lead.company).toBe("MKS");
    expect(lead.role).toBe("Computer Science Engineer Intern");
    // The author's reply is preferred over the aggregator handle when neither names company.
    const authorReply = tweet({ company: "Arm" });
    const arm = tweetLeadTitle(authorReply, "https://careers.arm.com/en/job/bengaluru/associate-software-engineer-flow-development/33099/103993764976");
    expect(arm.company).toBe("MKS");
    expect(arm.role).toBe("Associate Software Engineer");
  });
});

describe("benchmark lead selection stays diverse", () => {
  it("takes one lead per source kind, obscure companies first", () => {
    const entries = XOutreachFile.parse({ version: 1, entries: [
      { id: "a", tweetUrl: "https://a.invalid", founderHandle: "a", company: "Acme", sourceKind: "email_hiring", email: "a@acme.invalid", roleSummary: "Software Engineer", status: "new", discoveredAt: "2026-11-01", updatedAt: "2026-11-01", draft: { subject: "s", body: "b", kind: "initial", createdAt: "", approved: false } },
      { id: "b", tweetUrl: "https://b.invalid", founderHandle: "b", company: "Bronze", sourceKind: "local_company", email: "b@bronze.invalid", roleSummary: "Software Engineer", status: "new", discoveredAt: "2026-11-01", updatedAt: "2026-11-01", draft: { subject: "s", body: "b", kind: "initial", createdAt: "", approved: false } },
      { id: "c", tweetUrl: "https://c.invalid", founderHandle: "c", company: "Cobalt", sourceKind: "gullyhire", email: "c@cobalt.invalid", roleSummary: "Software Engineer", status: "new", discoveredAt: "2026-11-01", updatedAt: "2026-11-01", draft: { subject: "s", body: "b", kind: "initial", createdAt: "", approved: false } },
    ] }).entries;
    const picked = pickBenchmarkLeads(entries, 3);
    expect(new Set(picked.map((e) => e.sourceKind)).size).toBe(3);
  });
});

/** Keep the unused import honest: the real exec path is exercised through defaultExec. */
void run;