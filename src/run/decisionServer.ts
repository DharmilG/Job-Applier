/** Detached launch of the local Kev-4B server. Never holds an agent shell open. */
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { JEV_LOCAL, PATHS, childEnv } from "../config.js";
import { loadGpuState, rememberDecisionPid } from "../util/gpuSlot.js";

const healthUrl = () => {
  try { return `${new URL(process.env.JEV_BASE_URL ?? "http://127.0.0.1:9931/v1/systemone").origin}/health`; }
  catch { return "http://127.0.0.1:9931/health"; }
};

async function healthy(): Promise<boolean> {
  try {
    const res = await fetch(healthUrl(), { signal: AbortSignal.timeout(2500) });
    return res.ok;
  } catch {
    return false;
  }
}

function serverPath(): string {
  const configured = process.env.LLAMA_SERVER_PATH?.trim();
  if (configured) return configured;
  return process.platform === "win32" ? "E:\\Tools\\llama-cpp\\llama-server.exe" : "llama-server";
}

/** Starts llama-server detached, records its PID and waits for /health. */
export async function startDecisionServer(opts: { waitMs?: number } = {}): Promise<{ pid: number; alreadyRunning: boolean }> {
  if (await healthy()) {
    const tracked = loadGpuState().decisionPid;
    return { pid: tracked ?? 0, alreadyRunning: true };
  }
  const executable = serverPath();
  if (process.platform === "win32" && !existsSync(executable)) throw new Error(`llama-server not found at ${executable}. Set LLAMA_SERVER_PATH.`);
  const args = [
    "-hf", "ggml-org/Kev-4B-GGUF:Q4_K_M",
    "--port", "9931",
    ...JEV_LOCAL.serverFlags,
    "--cache-ram", String(JEV_LOCAL.cacheRamMb),
  ];
  // A fresh launch gets a fresh log: every crash is diagnosable instead of lost with stdio:ignore.
  mkdirSync(path.dirname(PATHS.decisionServerLog), { recursive: true });
  const logFd = openSync(PATHS.decisionServerLog, "w");
  const child = spawn(executable, args, { detached: true, stdio: [ "ignore", logFd, logFd ], windowsHide: true, env: childEnv() });
  closeSync(logFd);
  child.unref();
  if (!child.pid) throw new Error("llama-server did not start");
  rememberDecisionPid(child.pid);
  const deadline = Date.now() + (opts.waitMs ?? 120_000);
  while (Date.now() < deadline) {
    if (await healthy()) return { pid: child.pid, alreadyRunning: false };
    await sleep(1500);
  }
  throw new Error(`llama-server started (PID ${child.pid}) but /health did not answer in time`);
}

/** Last lines of the detached server's log, for circuit-breaker diagnostics. Never contains secrets. */
export function decisionLogTail(lines = 25, file = PATHS.decisionServerLog): string {
  if (!existsSync(file)) return "";
  try { return readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).slice(-Math.max(0, lines)).join("\n"); }
  catch { return ""; }
}
