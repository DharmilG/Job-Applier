/**
 * Open questions from a phased fill, kept on disk for a later resolve phase.
 * Nothing here starts a model or touches a page: it is a small, locked store.
 */
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { PATHS } from "../config.js";
import type { OpenField } from "./memory.js";
import { withStore, writeAtomic } from "../util/store.js";

export const PendingField = z.object({
  selector: z.string(),
  label: z.string(),
  kind: z.string(),
  why: z.string(),
  required: z.boolean(),
  options: z.array(z.string()).default([]),
});
export type PendingField = z.infer<typeof PendingField>;

export const Pending = z.object({
  version: z.literal(1).default(1),
  jobId: z.string(),
  company: z.string(),
  title: z.string(),
  url: z.string(),
  page: z.number().int().positive().default(1),
  open: z.array(PendingField),
  filled: z.array(z.object({ label: z.string(), value: z.string() })).default([]),
  at: z.string(),
});
export type Pending = z.infer<typeof Pending>;

export const WriterInboxFile = z.object({ version: z.literal(1).default(1), entries: z.array(Pending).default([]) });
export type WriterInboxFile = z.infer<typeof WriterInboxFile>;

export function loadWriterInbox(file = PATHS.writerInbox): WriterInboxFile {
  if (!existsSync(file)) return WriterInboxFile.parse({});
  try {
    return WriterInboxFile.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return WriterInboxFile.parse({});
  }
}

export function mutateWriterInbox<T>(fn: (inbox: WriterInboxFile) => T, file = PATHS.writerInbox): T {
  return withStore(() => {
    const inbox = loadWriterInbox(file);
    const out = fn(inbox);
    writeAtomic(file, JSON.stringify(inbox, null, 2));
    return out;
  });
}

export function openFieldsOf(fields: OpenField[]): PendingField[] {
  return fields.map((f) => ({
    selector: f.selector, label: f.label, kind: f.kind, why: f.why,
    required: f.required, options: [...f.options],
  }));
}

export function putPending(pending: Pending, file = PATHS.writerInbox): void {
  mutateWriterInbox((inbox) => {
    const i = inbox.entries.findIndex((e) => e.jobId === pending.jobId);
    if (i >= 0) inbox.entries[i] = pending;
    else inbox.entries.push(pending);
  }, file);
}

export function removePending(jobId: string, file = PATHS.writerInbox): void {
  mutateWriterInbox((inbox) => {
    inbox.entries = inbox.entries.filter((e) => e.jobId !== jobId);
  }, file);
}
