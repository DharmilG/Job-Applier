import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildByHand, buildOutreach, buildReport, StatusChange } from "../src/report/data.js";
import { reportPage } from "../src/report/page.js";
import { emptyRow, type Row } from "../src/log/csv.js";

const row = (over: Partial<Row>): Row => ({ ...emptyRow(), Company: "Acme", "Role / Title": "Intern", "Job Link": "https://x/1", "Job ID": "a1", ATS: "ashby", ...over });

describe("the dashboard's numbers", () => {
  const rows = [
    row({ "App. Status": "Applied", "Applied On": "2026-10-02", "Job ID": "a1" }),
    row({ "App. Status": "Applied", "Applied On": "2026-10-01", "Job ID": "a2", ATS: "lever", "Take-home": "https://t/1 | do it" }),
    row({ "App. Status": "Needs you", "Skip Reason": "asks for a signature", "Job ID": "a3" }),
    row({ "App. Status": "Waiting for you: the board emailed you a code to confirm a person is applying", "Job ID": "a6" }),
    row({ "App. Status": "Unconfirmed: Submit was clicked and no confirmation was seen", "Job ID": "a7" }),
    row({ "App. Status": "Skipped: not a software role", "Job ID": "a4" }),
    row({ "App. Status": "Queued", "Job ID": "a5" }),
  ];
  it("counts what was sent, what waits, and what is left", () => {
    const r = buildReport(rows, new Date(2026, 9, 2));
    expect(r.totals).toEqual({ applied: 2, appliedToday: 1, unconfirmed: 1, waitingForYou: 1, leftForYou: 3, queued: 1, skipped: 1, considered: 7 });
    expect(r.byBoard).toEqual({ ashby: 1, lever: 1 });
    expect(r.byDay).toEqual([{ day: "2026-10-01", applied: 1 }, { day: "2026-10-02", applied: 1 }]);
    expect(r.rows.find((x) => x.job_id === "a2")?.takehome_link).toBe("https://t/1");
  });
  it("renders a snapshot page with the data embedded and escaped", () => {
    const html = reportPage(buildReport([row({ "App. Status": "Applied", Company: "<script>" })]));
    expect(html).toContain('id="data"');
    expect(html).not.toContain("<script>\"");
    expect(html).toContain("\\u003cscript>");
  });
  it("takes only a status the page offers", () => {
    expect(StatusChange.safeParse({ id: "a1", status: "applied" }).success).toBe(true);
    expect(StatusChange.safeParse({ id: "a1", status: "in_progress" }).success).toBe(false);
    expect(StatusChange.safeParse({ id: "a1", notes: "called back" }).success).toBe(true);
  });
});

describe("outreach and by-hand views", () => {
  it("reads outreach safely and sorts by score", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-report-"));
    const file = path.join(dir, "outreach.json");
    try {
      writeFileSync(file, JSON.stringify({ version: 1, entries: [
        { id: "t1", tweetUrl: "https://x.com/a/status/1", founderHandle: "a", roleSummary: "Backend intern", status: "new", score: 0.4, discoveredAt: "2026-11-01", updatedAt: "2026-11-01" },
        { id: "t2", tweetUrl: "https://x.com/b/status/2", founderHandle: "b", roleSummary: "SDE-1", status: "emailed", score: 0.9, discoveredAt: "2026-11-02", updatedAt: "2026-11-02", replyKind: "interview", replySnippet: "Let us talk" },
      ] }));
      const view = buildOutreach(file);
      expect(view.map((e) => e.id)).toEqual(["t2", "t1"]);
      expect(view[0]?.replyKind).toBe("interview");
      expect(view[0]?.tweetUrl).toContain("x.com");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("combines partial matches with imported portal rows", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-report-"));
    try {
      writeFileSync(path.join(dir, "naukri.csv"), "Company,Role / Title,Job Link,Reason,Source,Fit Score\nExample,Backend Intern,https://example.invalid/job,manual portal,naukri,0.72\n");
      const rows = [row({ "App. Status": "Needs you: partial match: stack 2/4", "Skip Reason": "partial match: stack 2/4", "Job ID": "p1", "Fit Score": "0.62", ATS: "greenhouse" })];
      const view = buildByHand(rows, dir);
      expect(view.some((v) => v.source === "naukri")).toBe(true);
      expect(view.some((v) => v.reason.startsWith("partial match"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
