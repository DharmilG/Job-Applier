/** A tiny in-process event bus for the live viewer. No event carries a password or a secret. */
import { LIVE } from "../config.js";

export type EngineEvent =
  | { type: "step"; jobId: string; step: "opening" | "dumping" | "mapping" | "filling" | "uploading" | "readback" | "ready" | "held" | "submitted"; label?: string; value?: string; verified?: boolean; at: string }
  | { type: "frame"; data: string; url: string; jobId: string; at: string }
  | { type: "job"; jobId: string; state: string; counts?: Record<string, number>; pack?: string; at: string };

const listeners = new Set<(event: EngineEvent) => void>();

export function emit(event: EngineEvent): void {
  for (const fn of listeners) {
    try {
      fn(event);
    } catch {
      /* a slow viewer must not hold the run */
    }
  }
}

export function subscribe(fn: (event: EngineEvent) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** A frame is dropped when the tab is on a sign-in page, whatever the caller sends. */
export const frameAllowed = (url: string) => !LIVE.blockedUrl.test(url);
