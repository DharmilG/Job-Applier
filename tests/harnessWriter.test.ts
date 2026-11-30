/** Stateless writer chain: ordering, toggles, failover, sandbox. No real CLI is launched. */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { WRITER_HARNESS } from "../src/config.js";
import { parseJsonLoose, writeWithFallback, type WriterDeps } from "../src/writer/harness.js";
import { loadPolicy } from "../src/run/policy.js";
import { outreachSearch } from "../src/outreach/search.js";
import { runOutreach } from "../src/outreach/autoSend.js";

const Schema = z.object({ answer: z.string() });
const policy = loadPolicy();
const base = policy ? { ...policy } : undefined;

function deps(over: { failFor?: string; reply?: string; badFirst?: boolean; calls?: string[]; cooldowns?: Map<string, number> } = {}): WriterDeps & { calls: string[] } {
  const calls = over.calls ?? [];
  return {
    now: () => new Date("2026-11-30T10:00:00Z"),
    which: async (cmd) => cmd,
    cooldowns: over.cooldowns ?? new Map(),
    calls,
    exec: async (cmd, args, opts) => {
      calls.push(`${cmd}|${args.join(" ")}|cwd=${opts.cwd}`);
      if (over.failFor && cmd === over.failFor) throw new Error("429 quota exceeded");
      if (over.badFirst && calls.length === 1) return "here is my answer, not json";
      return over.reply ?? '```json\n{"answer":"hello world"}\n```';
    },
  };
}

describe("writer harness", () => {
  it("parses fenced JSON strictly", () => {
    expect(parseJsonLoose('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(() => parseJsonLoose("no json here")).toThrow();
  });

  it("uses the configured chain order and stops at the first success", async () => {
    const d = deps();
    const out = await writeWithFallback({ prompt: "fill", schema: Schema, policy: base }, d);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.provider).toBe("codex");
    expect(d.calls).toHaveLength(1);
  });

  it("skips a provider toggled off without launching it", async () => {
    const d = deps();
    const p = base ? { ...base, writerProviders: { ...base.writerProviders, codex: false } } : undefined;
    const out = await writeWithFallback({ prompt: "fill", schema: Schema, policy: p }, d);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.provider).toBe("freebuff");
    expect(d.calls.some((c) => c.startsWith("codex|"))).toBe(false);
  });

  it("fails over on quota errors and cools the failing provider down", async () => {
    const cooldowns = new Map<string, number>();
    const d = deps({ failFor: "codex", cooldowns });
    const out = await writeWithFallback({ prompt: "fill", schema: Schema, policy: base }, d);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.provider).toBe("freebuff");
    expect(cooldowns.has("codex")).toBe(true);
  });

  it("fails over on non-JSON output", async () => {
    const d = deps({ badFirst: true });
    const out = await writeWithFallback({ prompt: "fill", schema: Schema, policy: base }, d);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.provider).toBe("freebuff");
  });

  it("ends at human without launching anything when all providers are off", async () => {
    const d = deps();
    const off = Object.fromEntries(["codex", "freebuff", "antigravity", "opencode", "local"].map((k) => [k, false])) as Record<string, boolean>;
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
    const summary = await runOutreach({ dry: false, count: 1, files: {} });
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
