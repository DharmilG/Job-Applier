/**
 * Stateless, on-demand CLI writer chain. No daemon, no polling, no repo access: every provider runs
 * in an empty scratch directory and returns strictly parsed JSON. A provider that is off, missing,
 * slow, failing or rate-limited is cooled down and the next enabled provider is tried. The chain
 * always ends at "human", which holds the lead rather than aborting the batch.
 */
import { execFile, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { promisify } from "node:util";
import { z } from "zod";
import { WRITER_HARNESS, WRITER_MODELS_DEFAULT, WRITER_PROVIDER_IDS, WRITER_CHAIN_DEFAULT, WRITER_PROVIDERS_DEFAULT, OPENCODE_MODELS_DEFAULT, childEnv } from "../config.js";
import type { Policy } from "../run/policy.js";
import { runWriter } from "../answers/resolve.js";

const run = promisify(execFile);
export type WriterProviderId = (typeof WRITER_PROVIDER_IDS)[number];

export const QUOTA_PATTERN = /(429|quota|rate.?limit|usage limit|limit exceeded|credits)/i;
export const AUTH_PATTERN = /(not logged in|not signed in|auth(?:entication)? error|unauthori[sz]ed|sign in to continue|login required|invalid api key)/i;
const FAIL_PATTERN = /(not found|ENOENT|timed? ?out|aborted|exit code|non-zero|invalid json|quota|rate.?limit|usage limit|limit exceeded|credits)/i;

export type WriterCall = {
  prompt: string;
  system?: string;
  schema: z.ZodTypeAny;
  policy?: Policy | undefined;
  meta?: { purpose?: "log" | "resolve" | "tailor"; jobId?: string } | undefined;
  /** A research call gets web search; a drafting call must not. */
  webSearch?: boolean | undefined;
  /**
   * A per-call deadline override. A benchmark sweep must never inherit the production 240s
   * antigravity allowance, or one slow model costs the whole run its window.
   */
  timeoutMs?: number | undefined;
  /**
   * Pins one call to one provider and model. A benchmark that leaves this out would credit
   * whichever model answered first with the whole sweep, so a row must name its own model.
   */
  pin?: { provider: WriterProviderId; model: string } | undefined;
};
export type ProviderError = { provider: WriterProviderId; reason: string };
export type WriterOutcome =
  | { ok: true; provider: WriterProviderId; model: string; value: unknown; raw: string }
  | { ok: false; provider: WriterProviderId; reason: string; human: boolean; providerErrors: ProviderError[] };

export type WriterDeps = {
  now?: () => Date;
  /** Injected for offline tests. Returns stdout; non-zero/quota errors throw. */
  exec?: (cmd: string, args: string[], opts: { cwd: string; timeoutMs: number; stdin?: string | undefined; verbatim?: boolean | undefined }) => Promise<string>;
  which?: (cmd: string) => Promise<string | null>;
  localWrite?: (prompt: string, system: string) => Promise<string>;
  cooldowns?: Map<string, number>;
};

/** Codex `--json` emits JSONL events; the final agent message carries the answer. */
export function parseCodexJsonl(stdout: string): string {
  let last = "";
  for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
    try {
      const event = JSON.parse(line) as { item?: { text?: unknown; type?: string }; text?: unknown; type?: string };
      const text = (typeof event.item?.text === "string" ? event.item.text : typeof event.text === "string" ? event.text : "");
      if (text.trim()) last = text;
    } catch {
      /* a non-JSON line is an event we do not need */
    }
  }
  return last || stdout;
}

/**
 * `opencode run --format json` emits one JSON object per line, the last of which carries the
 * text part. Without this, the whole stream looks like one malformed JSON object and a good
 * answer is thrown away.
 */
export function parseOpenCodeJsonl(stdout: string): string {
  let last = "";
  for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
    try {
      const event = JSON.parse(line) as { part?: { text?: unknown; type?: string }; text?: unknown };
      const text = typeof event.part?.text === "string" ? event.part.text : typeof event.text === "string" ? event.text : "";
      if (text.trim()) last = text;
    } catch {
      /* a non-JSON line is an event we do not need */
    }
  }
  return last || stdout;
}

/** Strips markdown fences and returns the first JSON object or array in stdout. */
export function parseJsonLoose(stdout: string): unknown {
  const cleaned = stdout.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.search(/[[{]/);
  if (start < 0) throw new Error("invalid json: no object or array");
  const open = cleaned[start];
  const close = open === "{" ? "}" : "]";
  const end = cleaned.lastIndexOf(close);
  if (end <= start) throw new Error("invalid json: unterminated");
  return JSON.parse(cleaned.slice(start, end + 1));
}

/**
 * The exact, verified headless invocation for each installed provider. `webSearch` adds the
 * web-research capability a research call needs: Codex gets its MCP search tool rather than the
 * `web_search=disabled` override the form writer applies, and Antigravity keeps its built-in
 * search_web. Drafting calls must not pass it.
 */
export function providerCommand(
  id: WriterProviderId,
  model: string,
  prompt: string,
  opts: { webSearch?: boolean | undefined; timeoutMs?: number | undefined } = {},
): { cmd: string; args: string[]; stdin?: string } | null {
  switch (id) {
    case "codex":
      // Verified with `codex exec --help` (v0.172.0) and a live run: `codex exec -` reads the prompt
      // from stdin, which is how a multi-line prompt travels. On Windows a command line is capped at
      // 8,191 characters and `cmd /c` cannot carry a newline or a quote, so passing the prompt as an
      // argument is what silently wedged the benchmark.
      return {
        cmd: "codex",
        args: [
          "exec", "-", "-s", "read-only", `-C=${WRITER_HARNESS.sandbox}`,
          "--skip-git-repo-check", "--ephemeral", "--json",
          // project_doc_max_bytes=0 keeps the repo's CLAUDE.md out of a writer prompt.
          "-c", "project_doc_max_bytes=0",
          ...(opts.webSearch ? [] : ["-c", "web_search=disabled"]),
          ...(model ? ["-m", model] : []),
        ],
        stdin: prompt,
      };
    case "antigravity":
      // Verified: `-p=<prompt>` must be one argument; --print-timeout takes a Go duration string.
      // --agent is deliberately never passed: agy v1.5.17+ multiplies custom-agent quota by four.
      // --print-timeout mirrors the caller's deadline so agy does not outlive it.
      return {
        cmd: "agy",
        args: ["--sandbox", "--output-format", "json", "--model", model, "--print-timeout", `${Math.ceil(providerTimeout("antigravity", opts.timeoutMs) / 1000)}s`, `-p=${prompt}`],
      };
    case "opencode":
      // Verified: `opencode run --format json --model provider/model <message>`.
      return { cmd: "opencode", args: ["run", "--format", "json", "--model", model, prompt] };
    case "local":
    case "human":
      return null;
  }
}

/**
 * Converts a resolved PATH entry into an argv the harness can actually spawn. On Windows a
 * `.cmd` shim needs `cmd /d /s /c` with the whole line inside one quote pair, the program path
 * quoted inside it with forward slashes, and every `"` in an argument doubled. That is the only
 * form that hands a prompt containing quotes to the program intact: backslashes beside a quote
 * are eaten by the verbatim quoting rules, so the path is written with forward slashes. The
 * caller must pass `windowsVerbatimArguments` so Node does not quote the line a second time.
 */
export function launchCommand(resolved: string, args: string[]): { cmd: string; args: string[]; verbatim: boolean } {
  if (/\.ps1$/i.test(resolved)) return { cmd: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", resolved, ...args], verbatim: false };
  if (/\.(cmd|bat)$/i.test(resolved)) {
    const program = resolved.replace(/\\/g, "/");
    // An argument holding a space is one argv element only when it is quoted inside the line,
    // which is what a path like E:\Jev job applier\... needs; a double quote is doubled either way.
    const parts = args.map((a) => (/[ ]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a.replace(/"/g, '""')));
    const line = [`"${program}"`, ...parts].join(" ");
    return { cmd: "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
  }
  return { cmd: resolved, args, verbatim: false };
}

/** True when the resolved target has an extension the harness knows how to launch. */
export function isSpawnable(resolved: string | null): boolean {
  if (!resolved) return false;
  return /\.(ps1|cmd|bat|exe)$/i.test(resolved) || !/[\/\\]\.[^./\\]+$/.test(resolved);
}

/** Windows npm installs emit an extensionless bash shim first; skip it for a real executable. */
export function selectExecutable(lines: string[]): string | null {
  const paths = lines.map((s) => s.trim()).filter(Boolean);
  for (const ext of ["exe", "cmd", "bat", "ps1"]) {
    const hit = paths.find((p) => new RegExp(`\\.${ext}$`, "i").test(p));
    if (hit) return hit;
  }
  return null;
}

export const defaultWhich = async (cmd: string): Promise<string | null> => {
  if (process.platform !== "win32") {
    try {
      const { stdout } = await run("which", [cmd], { timeout: 3000, windowsHide: true });
      return String(stdout).split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? null;
    } catch {
      return null;
    }
  }
  try {
    const { stdout } = await run("where", [cmd], { timeout: 3000, windowsHide: true });
    return selectExecutable(String(stdout).split(/\r?\n/));
  } catch {
    return null;
  }
};

/**
 * agy needs longer for a full playbook prompt; the other CLIs stay at the default. A caller may
 * override the deadline for its own call, which is how a benchmark bounds every model the same.
 */
export const providerTimeout = (id: WriterProviderId, overrideMs?: number): number =>
  overrideMs && overrideMs > 0 ? overrideMs : (id === "antigravity" ? WRITER_HARNESS.agyTimeoutMs : WRITER_HARNESS.timeoutMs);

/**
 * Runs one provider command. `opts.verbatim` is set for a `cmd /s /c` line, whose argument is
 * already quoted exactly as the program must receive it, so Node must not quote it again;
 * `execFile` ignores that flag, so the call is made with `spawn`, which honours it.
 *
 * The timeout is a hard deadline, not a suggestion. On Windows a `.cmd` shim is a *grandchild*
 * of the `cmd /c` we spawn, so killing our own child leaves the real CLI running with the pipes
 * still open and `close` never fires. The whole tree is killed, the streams destroyed, and the
 * promise settled, so a wedged provider can never hang a caller.
 */
export const defaultExec: NonNullable<WriterDeps["exec"]> = (cmd, args, opts) =>
  new Promise<string>((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: ["pipe", "pipe", "pipe"], cwd: opts.cwd, env: childEnv(), windowsHide: true,
      windowsVerbatimArguments: opts.verbatim === true,
    });
    let out = "";
    let err = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const killTree = (): void => {
      if (process.platform === "win32" && child.pid) {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", env: childEnv(), windowsHide: true }).on("error", () => undefined);
      }
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      // Dropping the streams is what lets a killed grandchild actually release the pipes.
      try { child.stdout?.destroy(); } catch { /* not open */ }
      try { child.stderr?.destroy(); } catch { /* not open */ }
      try { child.stdin?.destroy(); } catch { /* not open */ }
    };
    const timer = setTimeout(() => {
      killTree();
      finish(() => reject(new Error(`the writer did not answer in ${Math.round(opts.timeoutMs / 1000)}s`)));
    }, opts.timeoutMs);
    // stdin is never left dangling: a CLI waiting on EOF would block forever.
    if (opts.stdin) child.stdin.end(opts.stdin);
    else child.stdin.end();
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", (e) => { clearTimeout(timer); killTree(); finish(() => reject(new Error(`${e.message} :: ${err.slice(0, 160)}`))); });
    child.on("close", () => {
      clearTimeout(timer);
      // A CLI that exits non-zero prints why on stderr; that is the reason a reader needs.
      const detail = err.split(/\r?\n/).map((s) => s.trim()).find((s) => s.length > 3);
      if (detail && detail.length > 0 && !out.trim()) finish(() => reject(new Error(`Command failed: ${detail.slice(0, 160)}`)));
      else if (detail) finish(() => resolve(`${out}\n${err}`.trim()));
      else finish(() => resolve(out));
    });
  });

const gate = (p: Policy | undefined, id: WriterProviderId): boolean =>
  p ? (p.writerProviders[id] ?? WRITER_PROVIDERS_DEFAULT[id]) : WRITER_PROVIDERS_DEFAULT[id];

const chainOf = (p: Policy | undefined): WriterProviderId[] => {
  const chain = p?.writerChain?.length ? p.writerChain : WRITER_CHAIN_DEFAULT;
  return [...new Set([...chain, "human" as WriterProviderId])];
};

/** Read-only PATH + cooldown readiness for the dashboard. No writer is launched. */
export async function writerStatus(opts: { now?: () => Date; deps?: Pick<WriterDeps, "which" | "cooldowns">; policy?: Policy | undefined } = {}): Promise<Array<{ id: WriterProviderId; installed: boolean; enabled: boolean; model: string; coolingDown: boolean; lastError?: string | undefined }>> {
  const now = opts.now ?? (() => new Date());
  const which = opts.deps?.which ?? defaultWhich;
  const cooldowns = opts.deps?.cooldowns ?? new Map<string, number>();
  const chain = [...WRITER_PROVIDER_IDS];
  const out: Array<{ id: WriterProviderId; installed: boolean; enabled: boolean; model: string; coolingDown: boolean; lastError?: string | undefined }> = [];
  for (const id of chain) {
    const model = id === "opencode" ? (opencodeModelsOf(opts.policy)[0] ?? "") : singleModelOf(opts.policy, id);
    const command = providerCommand(id, model || "auto", "");
    const resolved = command ? await which(command.cmd) : null;
    const installed = id === "human" || id === "local" ? true : isSpawnable(resolved);
    const until = cooldowns.get(id) ?? 0;
    out.push({ id, installed, enabled: gate(opts.policy, id), model: model || "auto", coolingDown: until > now().getTime() });
  }
  return out;
}

/** The cascade of models a real probe should walk, for `npx jev writer check`. */
export function probeTargets(policy: Policy | undefined): { provider: WriterProviderId; model: string }[] {
  const out: { provider: WriterProviderId; model: string }[] = [];
  for (const id of chainOf(policy)) {
    if (id === "human") continue;
    if (id === "local") { out.push({ provider: id, model: WRITER_MODELS_DEFAULT.local ?? "kev-4b" }); continue; }
    // Codex may legitimately have no model at all: an empty name means the account default,
    // which is exactly the behaviour that survives a provider-side rename.
    const models = id === "opencode" ? opencodeModelsOf(policy) : [singleModelOf(policy, id)];
    for (const model of models) {
      if (model || id === "codex") out.push({ provider: id, model });
    }
  }
  return out;
}

/** The single model a non-OpenCode provider runs, from policy or the shipped default. */
export function singleModelOf(policy: Policy | undefined, id: WriterProviderId): string {
  const fromPolicy = policy?.writerModels?.[id];
  return (fromPolicy ?? WRITER_MODELS_DEFAULT[id] ?? "") as string;
}

/**
 * The OpenCode model cascade, from policy in the person's own order, falling back to the shipped
 * one. A model switched off is simply absent, so its quota is never touched.
 */
export function opencodeModelsOf(policy: Policy | undefined): string[] {
  const fromPolicy = policy?.opencodeModels;
  const list = fromPolicy?.length ? fromPolicy : [...OPENCODE_MODELS_DEFAULT];
  const off = new Set((policy?.opencodeDisabled ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean));
  return [...new Set(list.map((m) => m.trim()).filter(Boolean))].filter((m) => !off.has(m.toLowerCase()));
}

/** Runs the enabled chain in order. Never launches anything for "human". */
export async function writeWithFallback(call: WriterCall, deps: WriterDeps = {}): Promise<WriterOutcome> {
  const now = deps.now ?? (() => new Date());
  const cooldowns = deps.cooldowns ?? new Map<string, number>();
  const which = deps.which ?? defaultWhich;
  const exec = deps.exec ?? defaultExec;
  const policy = call.policy;
  let last = "no writer produced valid JSON";
  const providerErrors: ProviderError[] = [];
  const note = (provider: WriterProviderId, reason: string): void => {
    last = reason;
    providerErrors.push({ provider, reason: reason.slice(0, 200) });
  };

  for (const id of chainOf(policy)) {
    // A pinned call runs exactly one provider, whatever else the chain would try.
    if (call.pin && id !== call.pin.provider) continue;
    if (!gate(policy, id)) { note(id, `${id} is switched off`); continue; }
    const until = cooldowns.get(id) ?? 0;
    if (until > now().getTime()) { note(id, `${id} is cooling down`); continue; }

    if (id === "human") {
      const compact = providerErrors.map((e) => `${e.provider}: ${e.reason.replace(/[\r\n]+/g, " ").slice(0, 100)}`).join("; ");
      return { ok: false, provider: "human", reason: `held for the person to write${compact ? `; failed: ${compact}` : ""}`, human: true, providerErrors };
    }

    if (id === "local") {
      try {
        const raw = deps.localWrite
          ? await deps.localWrite(call.prompt, call.system ?? "")
          : await runWriter(call.prompt, call.system ?? "", { purpose: call.meta?.purpose ?? "log", jobId: call.meta?.jobId ?? "writer" });
        const value = call.schema.parse(parseJsonLoose(raw));
        return { ok: true, provider: id, model: WRITER_MODELS_DEFAULT.local ?? "kev-4b", value, raw };
      } catch (err) {
        note(id, String(err instanceof Error ? err.message : err));
        cooldowns.set(id, now().getTime() + WRITER_HARNESS.cooldownMs);
        continue;
      }
    }

    // OpenCode walks its own ordered model cascade, with a cooldown per model, before the chain
    // moves on. A model switched off in policy keeps its quota and is skipped without a call.
    const models = id === "opencode" ? opencodeModelsOf(policy) : [singleModelOf(policy, id)];
    for (const model of models) {
      // A pinned call runs exactly one model, even inside a provider's own cascade.
      if (call.pin && model !== call.pin.model) continue;
      const cooling = cooldowns.get(`${id}:${model}`) ?? 0;
      if (cooling > now().getTime()) { note(id, `${id}/${model} is cooling down`); continue; }
      const command = providerCommand(id, model, call.prompt, { webSearch: call.webSearch });
      if (!command) { last = `${id} has no safe headless command`; continue; }
      const found = await which(command.cmd);
      if (!found || !isSpawnable(found)) {
        cooldowns.set(id, now().getTime() + WRITER_HARNESS.cooldownMs);
        note(id, `${command.cmd} is not installed or not spawnable`);
        continue;
      }
      const launch = launchCommand(found, command.args);
      try {
        mkdirSync(WRITER_HARNESS.sandbox, { recursive: true });
        const stdout = await exec(launch.cmd, launch.args, { cwd: WRITER_HARNESS.sandbox, timeoutMs: providerTimeout(id, call.timeoutMs), stdin: command.stdin, verbatim: launch.verbatim });
        if (AUTH_PATTERN.test(stdout)) throw new Error(`${id} authentication error; continuing without interactive login`);
        const raw = id === "codex" ? parseCodexJsonl(stdout) : id === "opencode" ? parseOpenCodeJsonl(stdout) : stdout;
        const value = call.schema.parse(parseJsonLoose(raw));
        return { ok: true, provider: id, model, value, raw };
      } catch (err) {
        let reason = String(err instanceof Error ? err.message : err);
        if (AUTH_PATTERN.test(reason)) reason = `${id} authentication error: ${reason.slice(0, 120)}`;
        else if (QUOTA_PATTERN.test(reason)) reason = `${id}/${model} quota/rate limit: ${reason.slice(0, 120)}`;
        else reason = `${id}/${model} failed: ${reason.slice(0, 120)}`;
        note(id, reason);
        // Only a quota or rate limit cools a model down; a plain bad-answer failure would
        // otherwise hide the other models for fifteen minutes. A single-model provider is
        // cooled at the provider level too, so it is not retried until the cooldown passes.
        if (QUOTA_PATTERN.test(reason) || AUTH_PATTERN.test(reason)) {
          cooldowns.set(`${id}:${model}`, now().getTime() + WRITER_HARNESS.cooldownMs);
          if (id !== "opencode") cooldowns.set(id, now().getTime() + WRITER_HARNESS.cooldownMs);
        }
        continue;
      }
    }
  }
  return { ok: false, provider: "human", reason: last.slice(0, 200) || FAIL_PATTERN.source, human: true, providerErrors };
}
