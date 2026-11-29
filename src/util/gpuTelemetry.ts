/** Safe, read-only GPU telemetry for the local decision server. Never reads browser data. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { JEV_LOCAL } from "../config.js";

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

/** Pauses briefly while the GPU is too hot, then resumes once it has cooled. */
export async function waitForCoolGpu(opts: { maxWaitMs?: number; check?: () => Promise<number | null> } = {}): Promise<{ tempC: number | null; waitedMs: number }> {
  const started = Date.now();
  const max = opts.maxWaitMs ?? 20_000;
  const check = opts.check ?? gpuTemperatureC;
  let temp = await check();
  while (temp !== null && temp >= JEV_LOCAL.thermalPauseC && Date.now() - started < max) {
    await sleep(1500);
    temp = await check();
    if (temp !== null && temp <= JEV_LOCAL.thermalResumeC) break;
  }
  return { tempC: temp, waitedMs: Date.now() - started };
}
