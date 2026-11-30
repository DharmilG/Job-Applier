/** Safe, read-only GPU telemetry for the local decision server. Never reads browser data. */
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { JEV_LOCAL, childEnv } from "../config.js";

const run = promisify(execFile);

/** GPU temperature in °C, or null when nvidia-smi is unavailable. */
export async function gpuTemperatureC(): Promise<number | null> {
  try {
    const { stdout } = await run("nvidia-smi", ["--query-gpu=temperature.gpu", "--format=csv,noheader,nounits"], { timeout: 5000, windowsHide: true });
    const value = Number.parseInt(String(stdout).split(/\r?\n/)[0]?.trim() ?? "", 10);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export type GpuSnapshot = {
  tempC: number | null;
  vramUsedMiB: number | null;
  vramTotalMiB: number | null;
  utilPct: number | null;
  sampledAt: string;
};

/** One synchronous nvidia-smi sample for the dashboard. All values are read-only and non-secret. */
export function gpuSnapshotSync(): GpuSnapshot {
  const empty: GpuSnapshot = { tempC: null, vramUsedMiB: null, vramTotalMiB: null, utilPct: null, sampledAt: new Date().toISOString() };
  try {
    const out = execFileSync("nvidia-smi", ["--query-gpu=temperature.gpu,memory.used,memory.total,utilization.gpu", "--format=csv,noheader,nounits"], { encoding: "utf8", timeout: 3000, windowsHide: true, env: childEnv() });
    const parts = (String(out).split(/\r?\n/)[0] ?? "").split(",").map((s) => Number.parseInt(s.trim(), 10));
    const num = (n: number | undefined) => (n !== undefined && Number.isFinite(n) ? n : null);
    return { tempC: num(parts[0]), vramUsedMiB: num(parts[1]), vramTotalMiB: num(parts[2]), utilPct: num(parts[3]), sampledAt: empty.sampledAt };
  } catch {
    return empty;
  }
}

/** Pauses briefly while the GPU is too hot, then resumes once it has cooled. */
export async function waitForCoolGpu(opts: { maxWaitMs?: number; check?: () => Promise<number | null>; sleep?: (ms: number) => Promise<void> } = {}): Promise<{ tempC: number | null; waitedMs: number }> {
  const started = Date.now();
  const max = opts.maxWaitMs ?? 60_000;
  const check = opts.check ?? gpuTemperatureC;
  let temp = await check();
  while (temp !== null && temp >= JEV_LOCAL.thermalPauseC && Date.now() - started < max) {
    await (opts.sleep ?? sleep)(5000);
    temp = await check();
    if (temp !== null && temp <= JEV_LOCAL.thermalResumeC) break;
  }
  return { tempC: temp, waitedMs: Date.now() - started };
}
