/** The X handoff is validated and routed offline: no browser, no network, no mailbox. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalTweetUrl, discoverX, loadOutreach, loadWatchlist, outreachCsv } from "../src/sources/xDiscover.js";
import { XImportFile } from "../src/sources/xSchema.js";

const fixture = path.join(process.cwd(), "tests", "fixtures", "x-import.json");

describe("X import validation", () => {
  it("canonicalizes twitter.com, tracking queries and duplicates", () => {
    expect(canonicalTweetUrl("https://twitter.com/example/status/1001?s=20")).toBe("https://x.com/example/status/1001");
    expect(canonicalTweetUrl("https://x.com/example/status/1001")).toBe("https://x.com/example/status/1001");
  });

  it("rejects a payload that is not a tweet import", () => {
    expect(XImportFile.safeParse({ version: 1, tweets: [{ tweetUrl: "x" }] }).success).toBe(false);
    expect(XImportFile.safeParse(JSON.parse(readFileSync(fixture, "utf8"))).success).toBe(true);
  });
});

describe("X routing", () => {
  it("deduplicates, updates the watchlist, and splits ATS links from outreach", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-x-"));
    const watchlistFile = path.join(dir, "x-watchlist.json");
    const outreachFile = path.join(dir, "outreach.json");
    const csvFile = path.join(dir, "outreach.csv");
    const queued: string[] = [];
    try {
      const summary = await discoverX({
        files: [fixture], watchlistFile, outreachFile, csvFile,
        now: () => new Date("2026-11-28T12:00:00Z"),
        enqueue: async (url) => { queued.push(url); return true; },
      });
      expect(summary.scanned).toBe(2);
      expect(summary.skipped).toBe(1);
      expect(queued).toEqual(["https://job-boards.greenhouse.io/example/jobs/101"]);
      expect(summary.outreach).toEqual(["https://x.com/another_founder/status/1002"]);

      const accounts = loadWatchlist(watchlistFile).accounts;
      expect(accounts).toHaveLength(2);
      const first = accounts.find((a) => a.handle.toLowerCase() === "example_founder");
      expect(first?.hitCount).toBe(1);
      expect(first?.lastSeenTweetId).toBe("1001");

      const entries = loadOutreach(outreachFile).entries;
      expect(entries).toHaveLength(1);
      expect(entries[0]?.email).toBe("jobs@example.invalid");
      expect(entries[0]?.dmMethod).toMatch(/DM/);
      expect(entries[0]?.status).toBe("new");

      const csv = readFileSync(csvFile, "utf8");
      expect(csv).toContain("tweet_url");
      expect(csv).toContain(entries[0]?.id as string);
      expect(outreachCsv(entries).split(/\r?\n/).filter(Boolean)).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
