/** An interactive harness writes into the inbox; the import applies the same truth gate as a headless writer. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PATHS } from "../src/config.js";
import { applyImport, ImportFile, readImport } from "../src/answers/importAnswers.js";
import { loadWriterInbox, type Pending } from "../src/answers/writerInbox.js";
import { loadMemory } from "../src/answers/memory.js";
import { loadQueue } from "../src/jobs/queue.js";
import { loadProfile } from "../src/profile/schema.js";
import type { FillReport } from "../src/browser/report.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "jev-import-"));
  dirs.push(dir);
  const inbox = path.join(dir, "writer-inbox.json");
  const memory = path.join(dir, "memory.json");
  const queue = path.join(dir, "queue.json");
  const pending: Pending = {
    version: 1, jobId: "job1", company: "Example", title: "Intern", url: "https://example.invalid/job", page: 1,
    open: [{ selector: "f1", label: "Why this role?", kind: "textarea", why: "needs writing", required: false, options: [] }],
    filled: [], at: new Date().toISOString(),
  };
  writeFileSync(inbox, JSON.stringify({ version: 1, entries: [pending] }));
  writeFileSync(queue, JSON.stringify({
    version: 1, generatedAt: new Date().toISOString(),
    entries: [{
      job: { id: "job1", source: "test", company: "Example", title: "Intern", url: "https://example.invalid/job", ats: "greenhouse", locations: ["Remote"], postedAt: null, terms: [], sponsorship: "unknown", degrees: [], category: null },
      fit: null, preFilterReason: null, status: "needs_review", statusReason: null, attempts: 0,
      discoveredAt: new Date().toISOString(), updatedAt: new Date().toISOString(), appliedAt: null, notes: null,
    }],
  }));
  const report = { jobId: "job1", state: "filled", resolution: undefined } as unknown as FillReport;
  const saved: FillReport[] = [];
  return { inbox, memory, queue, report, saved, files: { inbox, memory, queue, reportFile: () => report, saveReportFile: (r: FillReport) => { saved.push(r); } } };
}

describe("interactive writer imports", () => {
  it("validates the file, stores approved answers and clears the inbox", () => {
    const s = setup();
    const imported = ImportFile.parse({ version: 1, entries: [{ jobId: "job1", answers: [{ question: "Why this role?", value: "I shipped an iOS app as the sole engineer.", reusable: true }] }] });
    const results = applyImport(loadProfile(PATHS.profileExample), imported, s.files);
    expect(results[0]?.verdict).toBe("ready");
    expect(loadWriterInbox(s.inbox).entries).toEqual([]);
    expect(loadMemory(s.memory).answers.some((a) => a.value.includes("iOS app"))).toBe(true);
    expect(s.saved[0]?.resolution?.verdict).toBe("ready");
  });

  it("holds a bad claim for review and does not put it in memory", () => {
    const s = setup();
    const imported = ImportFile.parse({ version: 1, entries: [{ jobId: "job1", answers: [{ question: "Why this role?", value: "I built ZetaCorp in 47 weeks.", reusable: true }] }] });
    const results = applyImport(loadProfile(PATHS.profileExample), imported, s.files);
    expect(results[0]?.verdict).toBe("needs_review");
    expect(results[0]?.bad.join(" ")).toMatch(/ZetaCorp|47/);
    expect(loadMemory(s.memory).answers).toEqual([]);
    expect(loadQueue(s.queue).entries[0]?.status).toBe("needs_review");
    expect(loadWriterInbox(s.inbox).entries).toEqual([]);
  });

  it("reads an import from a file", () => {
    const s = setup();
    const file = path.join(path.dirname(s.inbox), "answers.json");
    writeFileSync(file, JSON.stringify({ version: 1, entries: [{ jobId: "job1", answers: [{ question: "Why this role?", value: "I shipped an iOS app as the sole engineer." }] }] }));
    const parsed = readImport(file);
    expect(parsed.entries[0]?.jobId).toBe("job1");
    expect(JSON.parse(readFileSync(file, "utf8")).version).toBe(1);
  });
});
