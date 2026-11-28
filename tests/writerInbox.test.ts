import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadWriterInbox, putPending, removePending } from "../src/answers/writerInbox.js";

describe("the writer inbox", () => {
  it("saves, updates and removes a pending question under the store lock", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-inbox-"));
    const file = path.join(dir, "writer-inbox.json");
    const pending = {
      version: 1 as const, jobId: "job1", company: "Example", title: "Intern",
      url: "https://example.invalid/job", page: 1,
      open: [{ selector: "f1", label: "Why?", kind: "textarea", why: "needs writing", required: true, options: [] }],
      filled: [{ label: "Name", value: "A Candidate" }], at: new Date().toISOString(),
    };
    try {
      expect(loadWriterInbox(file).entries).toEqual([]);
      putPending(pending, file);
      expect(loadWriterInbox(file).entries).toHaveLength(1);
      putPending({ ...pending, filled: [] }, file);
      expect(loadWriterInbox(file).entries[0]?.filled).toEqual([]);
      expect(JSON.parse(readFileSync(file, "utf8")).version).toBe(1);
      removePending("job1", file);
      expect(loadWriterInbox(file).entries).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
