/**
 * The GPU slot is a policy, not a process killer in tests: each case uses a temporary state file
 * and a PID that does not exist, so nothing on this machine is stopped.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isLocalDecision, isLocalWriter, bothLocal, loadGpuState, rememberDecisionPid, releaseDecision, releaseWriter } from "../src/util/gpuSlot.js";

const names = ["JEV_PROVIDER", "WRITER_BACKEND", "WRITER_BASE_URL", "WRITER_MODEL"] as const;
const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
afterEach(() => {
  for (const n of names) {
    if (saved[n] === undefined) delete process.env[n];
    else process.env[n] = saved[n];
  }
});

describe("GPU slot detection", () => {
  it("is off when the writer is remote, so the decision model stays loaded", () => {
    process.env.JEV_PROVIDER = "local";
    process.env.WRITER_BACKEND = "opencode";
    expect(isLocalDecision()).toBe(true);
    expect(isLocalWriter()).toBe(false);
    expect(bothLocal()).toBe(false);
  });

  it("is on only for a loopback OpenAI-compatible writer", () => {
    process.env.JEV_PROVIDER = "local";
    process.env.WRITER_BACKEND = "openai";
    process.env.WRITER_BASE_URL = "http://127.0.0.1:11434/v1";
    process.env.WRITER_MODEL = "qwen3:8b";
    expect(isLocalWriter()).toBe(true);
    expect(bothLocal()).toBe(true);
    process.env.WRITER_BASE_URL = "https://api.openai.com/v1";
    expect(bothLocal()).toBe(false);
  });
});

describe("GPU lifecycle hooks", () => {
  it("records and clears the decision server PID under the lock", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-gpu-"));
    const file = path.join(dir, "gpu-slot.json");
    try {
      rememberDecisionPid(999_999_999, file);
      expect(loadGpuState(file).decisionPid).toBe(999_999_999);
      await releaseDecision(file);
      expect(loadGpuState(file).decisionPid).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("asks a loopback Ollama to unload its model with keep_alive 0", async () => {
    process.env.WRITER_BACKEND = "openai";
    process.env.WRITER_BASE_URL = "http://127.0.0.1:11434/v1";
    process.env.WRITER_MODEL = "qwen3:8b";
    const seen: RequestInit[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push(init ?? {});
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    try {
      await releaseWriter();
      expect(JSON.parse(String(seen[0]?.body))).toMatchObject({ model: "qwen3:8b", keep_alive: 0 });
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
