/** In-memory jobs for HTTP-triggered work. A POST returns immediately; progress arrives over SSE. */
import { randomUUID } from "node:crypto";
import { emit } from "./events.js";

export type EngineJob = { id: string; command: string; state: "running" | "done" | "failed"; startedAt: string; endedAt?: string; result?: unknown; error?: string };
const jobs = new Map<string, EngineJob>();

export function startJob(command: string, work: () => Promise<unknown>): EngineJob {
  const id = randomUUID();
  const job: EngineJob = { id, command, state: "running", startedAt: new Date().toISOString() };
  jobs.set(id, job);
  void work().then(
    (result) => {
      job.state = "done";
      job.result = result;
      job.endedAt = new Date().toISOString();
      emit({ type: "job", jobId: id, state: "done", at: job.endedAt });
    },
    (err: unknown) => {
      job.state = "failed";
      job.error = err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300);
      job.endedAt = new Date().toISOString();
      emit({ type: "job", jobId: id, state: "failed", at: job.endedAt });
    },
  );
  return job;
}

export const getJob = (id: string): EngineJob | undefined => jobs.get(id);
export const listJobs = (): EngineJob[] => [...jobs.values()];
