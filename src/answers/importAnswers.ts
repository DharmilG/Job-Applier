/**
 * An interactive harness can act as the writer by dropping drafted answers into a JSON file.
 * The same truth gate as a headless writer runs here; nothing sends a form or starts a model.
 */
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { PATHS } from "../config.js";
import { loadReport, saveReport } from "../browser/report.js";
import { mutateQueue } from "../jobs/queue.js";
import { loadMemory, remember, saveMemory, type OpenField, type Resolution } from "./memory.js";
import { claimProblems, contextFingerprint } from "./resolve.js";
import { loadWriterInbox, mutateWriterInbox, type Pending } from "./writerInbox.js";
import type { Profile } from "../profile/schema.js";

export const ImportedAnswer = z.object({
  question: z.string().min(1).max(700),
  value: z.string().min(1).max(4000),
  reusable: z.boolean().default(false),
});
export type ImportedAnswer = z.infer<typeof ImportedAnswer>;

export const ImportedEntry = z.object({
  jobId: z.string().min(1).max(64),
  answers: z.array(ImportedAnswer).min(1).max(30),
});
export const ImportFile = z.object({ version: z.literal(1).default(1), entries: z.array(ImportedEntry).min(1) });
export type ImportFile = z.infer<typeof ImportFile>;

export function readImport(file: string): ImportFile {
  const raw = file === "-" ? readFileSync(0, "utf8") : readFileSync(file, "utf8");
  return ImportFile.parse(JSON.parse(raw));
}

/** The inbox stores only what a field needs; the memory and the claim gate need the full shape. */
export function asOpenFields(pending: Pending): OpenField[] {
  return pending.open.map((f) => ({
    selector: f.selector, label: f.label, kind: f.kind, question: f.label,
    hint: f.why, required: f.required, maxLength: null, options: f.options, why: f.why,
  }));
}

export type ImportResult = { jobId: string; company: string; verdict: "ready" | "needs_review"; bad: string[]; reason: string };

export type ImportFiles = { inbox?: string; memory?: string; queue?: string; reportFile?: (id: string) => ReturnType<typeof loadReport>; saveReportFile?: (r: ReturnType<typeof saveReport>) => unknown };

/**
 * Applies one imported entry: approved answers go to memory, disputed ones hold the form, and the
 * job is removed from the inbox whatever the verdict so the same draft is not applied twice.
 */
export function applyImportedEntry(profile: Profile, entry: ImportFile["entries"][number], files: ImportFiles = {}): ImportResult {
  const inbox = files.inbox ?? PATHS.writerInbox;
  const pending = loadWriterInbox(inbox).entries.find((p) => p.jobId === entry.jobId);
  if (!pending) throw new Error(`No pending job ${entry.jobId} in the writer inbox`);
  const open = asOpenFields(pending);
  const byLabel = new Map(open.map((f) => [f.label, f]));
  const answers = entry.answers.flatMap((a) => {
    const field = byLabel.get(a.question);
    return field ? [{ selector: field.selector, value: a.value, reusable: a.reusable }] : [];
  });
  const resolution: Resolution = { verdict: "ready", reason: "", answers };
  const { problems, bad } = claimProblems(resolution, profile, null, open);
  const kept = answers.filter((a) => !bad.has(a.selector));
  const verdict: Resolution["verdict"] = problems.length ? "needs_review" : "ready";
  const reason = problems.length ? `unsupported claims: ${problems.join(", ")}` : "answers imported from an interactive writer";
  const final: Resolution = { verdict, reason, answers: kept };

  const memoryFile = files.memory ?? PATHS.memory;
  const mem = remember(loadMemory(memoryFile), {
    jobId: pending.jobId, company: pending.company, fingerprint: contextFingerprint(profile),
    open, resolution: final, landed: () => true, recalled: new Set(),
  });
  saveMemory(mem, memoryFile);

  const readReport = files.reportFile ?? loadReport;
  let report: ReturnType<typeof loadReport> | null = null;
  try {
    report = readReport(pending.jobId);
  } catch {
    report = null;
  }
  if (report) {
    const next = { ...report, resolution: final, offlineResolution: true, ready: false, reason: verdict === "needs_review" ? reason : report.reason };
    (files.saveReportFile ?? saveReport)(next);
  }
  if (verdict === "needs_review") {
    mutateQueue((q) => {
      const found = q.entries.find((e) => e.job.id === pending.jobId);
      if (found) {
        found.status = "needs_review";
        found.statusReason = reason;
      }
      return q;
    }, files.queue);
  }
  mutateWriterInbox((inboxFile) => {
    inboxFile.entries = inboxFile.entries.filter((p) => p.jobId !== pending.jobId);
  }, inbox);
  return { jobId: pending.jobId, company: pending.company, verdict, bad: problems, reason };
}

export function applyImport(profile: Profile, imported: ImportFile, files: ImportFiles = {}): ImportResult[] {
  return imported.entries.map((entry) => applyImportedEntry(profile, entry, files));
}

/** A file that cannot be read is named, not treated as an empty import. */
export const importExists = (file: string) => file === "-" || existsSync(file);
