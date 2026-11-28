/**
 * One GPU, two local models. A decision model (llama.cpp on 9931) and a local
 * writer (Ollama) cannot be resident at once on a 6 GB card. When either side is
 * remote or human there is nothing to swap: the decision model stays loaded.
 *
 * The whole local/local case runs in phases:
 *   --phase fill     decision server active, writer unloaded
 *   --phase resolve  decision server stopped, Chrome closed, writer active
 *   --phase submit   writer unloaded, decision server active again
 */
import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { z } from "zod";
import { PATHS, jevLocal, writerApi, writerBackend } from "../config.js";
import { limiter } from "./pace.js";
import { spawnPlan } from "./platform.js";
import { childEnv } from "../config.js";
import { withStore, writeAtomic } from "./store.js";

const State = z.object({ version: z.literal(1).default(1), decisionPid: z.number().int().positive().nullable().default(null) });
type State = z.infer<typeof State>;
const stateFile = () => PATHS.gpuSlot;
const chromePidFile = () => PATHS.chromePid;

export function loadGpuState(file = stateFile()): State {
  if (!existsSync(file)) return State.parse({});
  try {
    return State.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return State.parse({});
  }
}

export function rememberDecisionPid(pid: number, file = stateFile()): void {
  withStore(() => writeAtomic(file, JSON.stringify({ version: 1, decisionPid: pid }, null, 2)));
}

/** A writer is local only when it is an OpenAI-compatible service on this machine. */
export function isLocalWriter(): boolean {
  if (writerBackend() !== "openai") return false;
  try {
    const host = new URL(writerApi().baseUrl).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

export const isLocalDecision = (): boolean => jevLocal();
export const bothLocal = (): boolean => isLocalDecision() && isLocalWriter();

/** Memory recall uses the decision model. Defer it only when that model and the writer share the GPU. */
export const shouldDeferRecall = (): boolean => bothLocal();

function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      const plan = spawnPlan("taskkill", ["/pid", String(pid), "/T", "/F"]);
      const child = spawn(plan.file, plan.args, { stdio: "ignore", env: childEnv(), windowsHide: true, windowsVerbatimArguments: plan.verbatim });
      child.on("error", () => resolve());
      child.on("close", () => resolve());
    } else {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already gone */
      }
      resolve();
    }
  });
}

async function removePid(file: string): Promise<void> {
  try {
    const pid = Number.parseInt(readFileSync(file, "utf8"), 10);
    if (Number.isFinite(pid) && pid > 0) await killTree(pid);
  } catch {
    /* no pid file, or it is unreadable */
  }
  try {
    writeAtomic(file, "");
  } catch {
    /* best effort */
  }
}

/** Stop the local decision server. Its PID is recorded by `npx jev gpu track <pid>`. */
export async function releaseDecision(file = stateFile()): Promise<void> {
  const pid = loadGpuState(file).decisionPid;
  if (pid) await killTree(pid);
  withStore(() => writeAtomic(file, JSON.stringify({ version: 1, decisionPid: null }, null, 2)));
}

/** Close the runner's Chrome so it releases its GPU context before a local writer loads. */
export async function closeRunnerChrome(): Promise<void> {
  await removePid(chromePidFile());
}

/** Ask Ollama to unload the writer model, freeing VRAM for the decision server. */
export async function releaseWriter(): Promise<void> {
  try {
    const origin = new URL(writerApi().baseUrl).origin;
    await fetch(`${origin}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: writerModelForUnload(), keep_alive: 0 }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    /* an offline machine has nothing loaded, so there is nothing to unload */
  }
}

function writerModelForUnload(): string {
  try {
    return writerBackend() === "openai" ? (process.env.WRITER_MODEL ?? "").trim() || "" : "";
  } catch {
    return "";
  }
}

/** Free whichever local model is not the one about to run. */
export async function releaseOther(role: "decision" | "writer"): Promise<void> {
  if (!bothLocal()) return;
  if (role === "writer") {
    await releaseDecision();
    await closeRunnerChrome();
  } else {
    await releaseWriter();
  }
}

const slot = limiter(1);

/** Run one phase, serialised and with VRAM handed over, only when both models are local. */
export async function withGpu<T>(role: "decision" | "writer", work: () => Promise<T>): Promise<T> {
  if (!bothLocal()) return work();
  return slot(async () => {
    await releaseOther(role);
    return work();
  });
}
