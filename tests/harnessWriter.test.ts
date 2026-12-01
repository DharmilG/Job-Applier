/** Stateless writer chain: ordering, toggles, failover, sandbox. No real CLI is launched. */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { WRITER_HARNESS } from "../src/config.js";
import { isSpawnable, launchCommand, parseCodexJsonl, parseJsonLoose, providerCommand, providerTimeout, QUOTA_PATTERN, selectExecutable, writeWithFallback, type WriterDeps } from "../src/writer/harness.js";
import { loadPolicy } from "../src/run/policy.js";
import { outreachSearch } from "../src/outreach/search.js";
import { runOutreach } from "../src/outreach/autoSend.js";

const Schema = z.object({ answer: z.string() });
const policy = loadPolicy();
const base = policy ? { ...policy } : undefined;

function deps(over: { failFor?: string; reply?: string; badFirst?: boolean; authFor?: string; calls?: string[]; cooldowns?: Map<string, number> } = {}): WriterDeps & { calls: string[] } {
  const calls = over.calls ?? [];
  return {
    now: () => new Date("2026-11-30T10:00:00Z"),
    which: async (cmd) => cmd,
    cooldowns: over.cooldowns ?? new Map(),
    calls,
    exec: async (cmd, args, opts) => {
      calls.push(`${cmd}|${args.join(" ")}|cwd=${opts.cwd}`);
      // The provider is named in the argv, so a failure targets that provider's model line.
      const line = `${cmd} ${args.join(" ")}`;
      const isProvider = (id: string) => line.includes(`--model ${id}/`) || cmd === id || line.includes(`${id}.cmd`);
      if (over.failFor && isProvider(over.failFor)) throw new Error("429 quota exceeded");
      if (over.badFirst && calls.length === 1) return "here is my answer, not json";
      if (over.authFor && isProvider(over.authFor)) return "not logged in; run codex login";
      if (line.includes("codex")) return JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '```json\n{"answer":"hello world"}\n```' } });
      return over.reply ?? '```json\n{"answer":"hello world"}\n```';
    },
  };
}

describe("writer harness", () => {
  it("prefers .exe, then .cmd, .bat, .ps1 from Windows where output", () => {
    const lines = ["C:/npm/codex", "C:/npm/codex.cmd", "C:/Program Files/codex.exe", "C:/npm/codex.ps1"];
    expect(selectExecutable(lines)).toBe("C:/Program Files/codex.exe");
    expect(selectExecutable(["C:/npm/freebuff", "C:/npm/freebuff.cmd"])).toBe("C:/npm/freebuff.cmd");
    expect(selectExecutable(["C:/npm/agy"])).toBeNull();
  });

  it("builds the one Windows .cmd line form that hands a quoted prompt to the program", () => {
    const ps = launchCommand("C:/tools/agy.ps1", ["--cwd", "sandbox"]);
    expect(ps.cmd).toBe("powershell.exe");
    expect(ps.args).toEqual(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "C:/tools/agy.ps1", "--cwd", "sandbox"]);
    // One outer quote pair, the program path quoted inside it with forward slashes, every
    // double quote in an argument doubled. Verified against the real agy and opencode shims.
    const bat = launchCommand("C:/tools/agy.cmd", ["-p=Return JSON {\"ok\":true}"]);
    expect(bat.cmd).toBe("cmd.exe");
    expect(bat.verbatim).toBe(true);
    // One outer pair around: quoted program path with forward slashes, then bare args with
// every double quote doubled.
    const expectedLine = "\"" + "\"C:/tools/agy.cmd\"" + " " + "\"-p=Return JSON {\"\"ok\"\":true}\"" + "\"";
    expect(bat.args).toEqual(["/d", "/s", "/c", expectedLine]);
    expect(launchCommand("C:/tools/agy.cmd", ["--version"]).args[3]).toBe("\"\"C:/tools/agy.cmd\" --version\"");
    expect(launchCommand("C:/tools/agy.exe", ["-p"])).toEqual({ cmd: "C:/tools/agy.exe", args: ["-p"], verbatim: false });
    expect(isSpawnable("C:/tools/agy.ps1")).toBe(true);
    expect(isSpawnable(null)).toBe(false);
  });

  it("passes agy --print-timeout as a Go duration string", () => {
    const command = providerCommand("antigravity", "gemini-3.8-flash-low", "fill");
    expect(command?.args).toContain("240s");
    expect(command?.args).toContain("-p=fill");
    expect(command?.args).not.toContain("240000");
    expect(command?.args).not.toContain("-p");
    expect(providerTimeout("antigravity")).toBe(240_000);
  });

  it("preserves structured provider errors on human failover", async () => {
    const d = deps({ authFor: "codex" });
    const p = base ? { ...base, writerChain: ["codex"] as Array<"codex"> } : undefined;
    const out = await writeWithFallback({ prompt: "fill", schema: Schema, policy: p }, d);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.providerErrors.map((e) => e.provider)).toEqual(["codex"]);
      expect(out.reason).toContain("codex:");
    }
  });

  it("parses fenced JSON strictly", () => {
    expect(parseJsonLoose('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(() => parseJsonLoose("no json here")).toThrow();
  });

  it("extracts the final Codex agent message from JSONL events", () => {
    const events = [
      JSON.stringify({ type: "thread.started" }),
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "first" } }),
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '```json\n{"answer":"final"}\n```' } }),
    ].join("\n");
    expect(parseCodexJsonl(events)).toContain('"answer":"final"');
  });

  it("builds the opencode run argv exactly and classifies its quota error", () => {
    const command = providerCommand("opencode", "explabs/deepseek-v4-flash", "fill blanks");
    expect(command?.cmd).toBe("opencode");
    expect(command?.args.slice(0, 4)).toEqual(["run", "--format", "json", "--model"]);
    expect(command?.args[4]).toBe("explabs/deepseek-v4-flash");
    expect(QUOTA_PATTERN.test("provider.quota: verify with a payment method")).toBe(true);
  });

  it("uses only the verified read-only codex exec argv, with the prompt on stdin", () => {
    const command = providerCommand("codex", "fast-model", "fill blanks");
    expect(command?.cmd).toBe("codex");
    // `codex exec -` reads the prompt from stdin: a Windows command line is capped at 8,191
    // characters and `cmd /c` cannot carry a newline or a quote.
    expect(command?.args).toEqual([
      "exec", "-", "-s", "read-only", `-C=${WRITER_HARNESS.sandbox}`,
      // project_doc_max_bytes=0 keeps the repo's CLAUDE.md out of a writer prompt, and a
      // drafting call explicitly disables web search. The sandbox path is one argument, so a
      // space in it cannot split the command line.
      "--skip-git-repo-check", "--ephemeral", "--json", "-c", "project_doc_max_bytes=0", "-c", "web_search=disabled",
      "-m", "fast-model",
    ]);
    expect(command?.stdin).toBe("fill blanks");
    for (const banned of ["--dangerously-bypass-approvals-and-sandbox", "--sandbox workspace-write", "--add-dir", "--approve-for-me"]) {
      expect(command?.args.join(" ")).not.toContain(banned);
    }
  });

  it("fails over cleanly when Codex reports it is unauthenticated", async () => {
    const cooldowns = new Map<string, number>();
    const d = deps({ authFor: "codex", cooldowns });
    // Codex leads this chain on purpose, so its failure is what fails over.
    const p = base ? { ...base, writerChain: ["codex", "opencode"] as Array<"codex" | "opencode"> } : undefined;
    const out = await writeWithFallback({ prompt: "fill", schema: Schema, policy: p }, d);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.provider).toBe("opencode");
    expect(cooldowns.has("codex")).toBe(true);
  });

  it("uses the configured chain order and stops at the first success", async () => {
    const d = deps();
    const out = await writeWithFallback({ prompt: "fill", schema: Schema, policy: base }, d);
    expect(out.ok).toBe(true);
    // Codex leads the chain now, so one call is all it takes.
    if (out.ok) expect(out.provider).toBe("codex");
    expect(d.calls).toHaveLength(1);
  });

  it("skips a provider toggled off without launching it", async () => {
    const d = deps();
    const p = base ? { ...base, writerProviders: { ...base.writerProviders, codex: false } } : undefined;
    const out = await writeWithFallback({ prompt: "fill", schema: Schema, policy: p }, d);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.provider).toBe("antigravity");
    expect(d.calls.some((c) => c.startsWith("codex|"))).toBe(false);
  });

  it("fails over on quota errors and cools the failing provider down", async () => {
    const cooldowns = new Map<string, number>();
    const d = deps({ failFor: "codex", cooldowns });
    const p = base ? { ...base, writerChain: ["codex", "opencode"] as Array<"codex" | "opencode"> } : undefined;
    const out = await writeWithFallback({ prompt: "fill", schema: Schema, policy: p }, d);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.provider).toBe("opencode");
    expect(cooldowns.has("codex")).toBe(true);
  });

  it("fails over on non-JSON output", async () => {
    const d = deps({ badFirst: true });
    const out = await writeWithFallback({ prompt: "fill", schema: Schema, policy: base }, d);
    expect(out.ok).toBe(true);
    // The bad answer was codex's, so antigravity answers instead.
    if (out.ok) expect(out.provider).toBe("antigravity");
    expect(d.calls).toHaveLength(2);
  });

  it("ends at human without launching anything when all providers are off", async () => {
    const d = deps();
    const off = Object.fromEntries(["opencode", "codex", "antigravity", "local"].map((k) => [k, false])) as Record<string, boolean>;
    const p = base ? { ...base, writerProviders: { ...base.writerProviders, ...off } } : undefined;
    const out = await writeWithFallback({ prompt: "fill", schema: Schema, policy: p }, d);
    expect(out).toMatchObject({ ok: false, provider: "human", human: true });
    expect(d.calls).toHaveLength(0);
  });

  it("search-only mode calls no writer and no delivery", async () => {
    const result = await outreachSearch("email_hiring", {
      dork: async () => undefined,
      funded: async () => undefined,
      local: async () => undefined,
      scan: async () => [],
    });
    expect(result.packs).toEqual(["email_hiring"]);
    expect(result.contacts).toBe(0);
  });

  it("auto mode refuses to send while outreachAutoSend is off", async () => {
    const summary = await runOutreach({ dry: false, count: 1, files: {} }, {
      draft: async () => ({ subject: "s", body: "hi ".repeat(40), resumeVariant: "default" as const }),
    });
    expect(summary.autoSendEnabled).toBe(false);
    expect(summary.sent).toBe(0);
  });

  it("executes only inside the git-ignored sandbox with no permission bypasses", async () => {
    const d = deps();
    await writeWithFallback({ prompt: "fill", schema: Schema, policy: base }, d);
    const call = d.calls[0] ?? "";
    expect(call).toContain(`cwd=${WRITER_HARNESS.sandbox}`);
    expect(call).not.toContain("--dangerously-skip-permissions");
    expect(call).not.toContain("--add-dir");
  });
});
