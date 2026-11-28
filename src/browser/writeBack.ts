/**
 * Optional fast path for an answer given in the dashboard: write it into a form that is still open,
 * then read it back. A closed or expired tab is not an error: the caller falls back to save-and-requeue.
 */
import { loadPlan, loadReport, saveReport, type Fill, type FillReport } from "./report.js";
import { hasOpenTab } from "./session.js";
import { inspect, setValues } from "./formRunner.js";
import { loadProfile } from "../profile/schema.js";
import { isReady } from "./report.js";

export type WriteBackResult = { written: boolean; failed: string[]; report?: FillReport };

export async function writeBackAnswers(jobId: string, answers: { question: string; answer: string }[]): Promise<WriteBackResult> {
  if (!(await hasOpenTab(jobId))) return { written: false, failed: ["the form is no longer open"] };
  const { plan } = loadPlan(jobId);
  const fills: { selector: string; kind: Fill["kind"]; value: string }[] = [];
  for (const a of answers) {
    const field = plan.fields.find((f) => f.label === a.question);
    if (!field) return { written: false, failed: [`"${a.question}" is no longer on the form`] };
    fills.push({ selector: field.selector, kind: field.kind, value: a.answer });
  }
  const applied = await setValues(loadProfile(), jobId, fills);
  if (applied.failed.length) return { written: false, failed: applied.failed.map((f) => f.why) };
  const after = await inspect(jobId);
  const shown = new Map(after.fields.map((f) => [f.label, f.shown]));
  const missing = answers.filter((a) => !shown.get(a.question));
  if (missing.length) return { written: false, failed: missing.map((a) => `${a.question}: not shown on the page`) };
  const before = loadReport(jobId);
  const next: FillReport = {
    ...before,
    resolution: {
      verdict: "ready",
      reason: "",
      answers: fills.map((f, i) => ({ selector: f.selector, value: answers[i]?.answer ?? "", reusable: false })),
      ...(before.resolution?.note ? { note: before.resolution.note } : {}),
    },
    offlineResolution: false,
    drafts: before.drafts.filter((d) => !answers.some((a) => a.question === d.label)),
    reviews: before.reviews.filter((r) => !answers.some((a) => a.question === r.label)),
    failed: before.failed.filter((f) => !fills.some((x) => x.selector === f.selector)),
    missingRequired: before.missingRequired.filter((label) => !answers.some((a) => a.question === label)),
    reason: null,
  };
  const report = saveReport({ ...next, ready: isReady(next) });
  return { written: true, failed: [], report };
}
