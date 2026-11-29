/** Email-discovery eval metrics, offline with an injected discovery function. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EmailEvalSet, loadEmailEvalRuns, loadEmailEvalSet, runEmailEval, formatEmailEval } from "../src/analytics/emailEval.js";
import { PATHS } from "../src/config.js";

const dirs: string[] = [];
const NOW = () => new Date("2026-11-29T09:00:00Z");
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const set = EmailEvalSet.parse({
  version: 1,
  companies: [
    { domain: "acme.invalid", company: "Acme", expectedEmails: ["founder@acme.invalid", "careers@acme.invalid"] },
    { domain: "beta.invalid", company: "Beta", expectedEmails: ["hr@beta.invalid"] },
  ],
});

describe("email discovery eval", () => {
  it("computes coverage, direct-person rate, recall, precision and layer lift", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-email-eval-"));
    dirs.push(dir);
    const file = path.join(dir, "email-eval.jsonl");
    const summary = await runEmailEval(set, {
      now: NOW,
      file,
      discover: async (domain) => domain === "acme.invalid"
        ? [
          { email: "founder@acme.invalid", roleKind: "founder", discoveredVia: "html", mxStatus: "valid" },
          { email: "careers@acme.invalid", roleKind: "hiring", discoveredVia: "json_ld", mxStatus: "valid" },
          { email: "junk@acme.invalid", roleKind: "general", discoveredVia: "serper_domain_dork", mxStatus: "valid" },
        ]
        : [{ email: "hr@beta.invalid", roleKind: "hr", discoveredVia: "github_public", mxStatus: "invalid" }],
    });
    expect(summary.companies).toBe(2);
    expect(summary.domainCoverage).toBeCloseTo(0.5);
    expect(summary.directPersonRate).toBeCloseTo(2 / 3);
    expect(summary.recall).toBeCloseTo(2 / 3);
    expect(summary.precision).toBeCloseTo(2 / 3);
    expect(summary.layerLift).toEqual({ html: 1, json_ld: 1, serper_domain_dork: 1 });
    expect(summary.details[0]?.missed).toEqual([]);
    expect(summary.details[0]?.falsePositives).toEqual(["junk@acme.invalid"]);
    expect(summary.details[1]?.missed).toEqual(["hr@beta.invalid"]);
    expect(loadEmailEvalRuns(file).at(-1)?.recall).toBeCloseTo(2 / 3);
    expect(formatEmailEval(summary)).toContain("Layer lift");
  });

  it("reads the sanitized example template when no local gold set exists", () => {
    const setFromExample = loadEmailEvalSet(path.join(tmpdir(), "jev-no-such-set.json"));
    expect(setFromExample.companies.length).toBeGreaterThan(0);
    expect(setFromExample.companies.every((c) => c.domain.endsWith(".invalid") || c.domain.endsWith(".example"))).toBe(true);
    expect(PATHS.emailEvalRuns).toContain("email-eval.jsonl");
  });
});
