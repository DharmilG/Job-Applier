/** Email-discovery eval: coverage, decision-maker rate, recall/precision and per-layer lift. */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { z } from "zod";
import { PATHS } from "../config.js";
import { withStore } from "../util/store.js";
import { findContacts } from "../outreach/findContacts.js";
import { classifyRecipientEmail, getBadInboxRejections, resetBadInboxRejections } from "../outreach/recipientGuard.js";

export const GoldCompany = z.object({
  domain: z.string().min(1),
  company: z.string().min(1),
  expectedEmails: z.array(z.string().email()).default([]),
  expectedRoleKinds: z.array(z.string()).optional(),
});
export const EmailEvalSet = z.object({
  version: z.number().int().default(1),
  companies: z.array(GoldCompany).default([]),
});
export type EmailEvalSet = z.infer<typeof EmailEvalSet>;

export const EmailEvalSummary = z.object({
  at: z.string(),
  companies: z.number().int(),
  domainCoverage: z.number().min(0).max(1),
  directPersonRate: z.number().min(0).max(1),
  recall: z.number().min(0).max(1),
  precision: z.number().min(0).max(1),
  layerLift: z.record(z.string(), z.number().int()),
  badInboxRejections: z.number().int(),
  sendableRate: z.number().min(0).max(1),
  autoSendEligibleRate: z.number().min(0).max(1),
  details: z.array(z.object({
    domain: z.string(), found: z.number().int(), expected: z.number().int(),
    missed: z.array(z.string()), falsePositives: z.array(z.string()),
  })),
});
export type EmailEvalSummary = z.infer<typeof EmailEvalSummary>;

export function loadEmailEvalSet(file = PATHS.emailEvalSet): EmailEvalSet {
  const from = existsSync(file) ? file : PATHS.emailEvalSetExample;
  if (!existsSync(from)) return EmailEvalSet.parse({});
  try { return EmailEvalSet.parse(JSON.parse(readFileSync(from, "utf8"))); }
  catch { return EmailEvalSet.parse({}); }
}

export function loadEmailEvalRuns(file = PATHS.emailEvalRuns): EmailEvalSummary[] {
  if (!existsSync(file)) return [];
  try {
    return readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean)
      .map((line) => EmailEvalSummary.safeParse(JSON.parse(line)))
      .filter((r): r is { success: true; data: EmailEvalSummary } => r.success)
      .map((r) => r.data);
  } catch {
    return [];
  }
}

export type EvalEmail = { email: string; roleKind: string; discoveredVia?: string | undefined; mxStatus?: string | undefined };
export type EmailEvalDeps = {
  discover?: (domain: string) => Promise<EvalEmail[]>;
  now?: () => Date;
  file?: string;
};

/** Runs one eval pass and persists the summary as a git-ignored JSON line. */
export async function runEmailEval(set: EmailEvalSet, deps: EmailEvalDeps = {}): Promise<EmailEvalSummary> {
  const now = deps.now ?? (() => new Date());
  const discover = deps.discover ?? (async (domain: string): Promise<EvalEmail[]> => {
    const scans = await findContacts(domain, now);
    return scans[0]?.contacts ?? [];
  });
  const layerLift: Record<string, number> = {};
  const details: EmailEvalSummary["details"] = [];
  let covered = 0;
  let direct = 0;
  let validTotal = 0;
  let hits = 0;
  let expectedTotal = 0;
  let sendable = 0;
  let autoSendEligible = 0;
  resetBadInboxRejections();

  for (const company of set.companies) {
    const found = (await discover(company.domain)).filter((c) => c.mxStatus === "valid");
    const expected = new Set(company.expectedEmails.map((e) => e.trim().toLowerCase()));
    expectedTotal += expected.size;
    validTotal += found.length;
    if (found.length) covered++;
    for (const c of found) {
      if (c.roleKind !== "general") direct++;
      const tier = classifyRecipientEmail(c.email, company.domain);
      if (tier !== "blocked") sendable++;
      if (tier === "auto_ok" && c.mxStatus === "valid") autoSendEligible++;
      const layer = c.discoveredVia ?? "html";
      layerLift[layer] = (layerLift[layer] ?? 0) + 1;
    }
    const addresses = new Set(found.map((c) => c.email.trim().toLowerCase()));
    const hit = [...addresses].filter((e) => expected.has(e));
    hits += hit.length;
    details.push({
      domain: company.domain,
      found: found.length,
      expected: expected.size,
      missed: [...expected].filter((e) => !addresses.has(e)).slice(0, 10),
      falsePositives: [...addresses].filter((e) => !expected.has(e)).slice(0, 10),
    });
  }

  const div = (n: number, d: number) => (d ? n / d : 0);
  const summary = EmailEvalSummary.parse({
    at: now().toISOString(),
    companies: set.companies.length,
    domainCoverage: div(covered, set.companies.length),
    directPersonRate: div(direct, validTotal),
    recall: div(hits, expectedTotal),
    precision: div(hits, validTotal),
    layerLift,
    badInboxRejections: getBadInboxRejections(),
    sendableRate: div(sendable, validTotal),
    autoSendEligibleRate: div(autoSendEligible, validTotal),
    details,
  });
  withStore(() => {
    const file = deps.file ?? PATHS.emailEvalRuns;
    mkdirSync(PATHS.runs, { recursive: true });
    appendFileSync(file, `${JSON.stringify(summary)}\n`);
  });
  return summary;
}

/** Compact headline for the CLI and the dashboard. */
export function formatEmailEval(s: EmailEvalSummary): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const layers = Object.entries(s.layerLift).map(([k, v]) => `${k} ${v}`).join(" · ") || "none";
  return [
    `Email discovery: ${s.companies} companies · coverage ${pct(s.domainCoverage)} · direct-person ${pct(s.directPersonRate)}`,
    `Gold set: recall ${pct(s.recall)} · precision ${pct(s.precision)}`,
    `Bad-inbox rejections ${s.badInboxRejections} · sendable ${pct(s.sendableRate)} · auto-send eligible ${pct(s.autoSendEligibleRate)}`,
    `Layer lift: ${layers}`,
  ].join("\n");
}
