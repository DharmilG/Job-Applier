/**
 * Hybrid research: deterministic scraping first, one cached web-research harness call only when
 * the scrape could not say enough. The scrape costs nothing, so it always runs; the harness is
 * the expensive fallback and is never spent twice on the same lead.
 */
import type { Profile } from "../profile/schema.js";
import type { OutreachEntry } from "../sources/xSchema.js";
import type { JevClient } from "../jev/client.js";
import { ResearchResult, RESEARCH_SHAPE, validateResearch } from "./researchSchema.js";
import { isTrainingInstitute } from "./recipientGuard.js";
import { detectEntryStack } from "./techStack.js";
import { writeWithFallback } from "../writer/harness.js";
import type { Policy } from "../run/policy.js";

export type ResearchFinding = ResearchResult & {
  /** Where the answer came from, so a reader knows how much to trust it. */
  via: "scrape" | "harness";
  /** The exact model that answered, e.g. codex/gpt-6-luna or antigravity/gemini-4-hydrogen-low. */
  modelUsed: string;
  researchedAt: string;
};

const RESEARCH_SCHEMA_DESCRIPTION = `Reply with ONE JSON object and nothing else. Every field is nullable: null is the correct answer whenever a fact is not certain. Never invent a fact. sourceUrls is required whenever any other field is non-null.

Shape: ${RESEARCH_SHAPE}`;

/** Text that a scrape picked up but that is really JavaScript, markup or navigation. */
const NOISE_PATTERN = /<span\s|<\/|document\.|getElementById|window\.|function\s*\(|javascript:|&#\d+|\{\{|className/i;

/** True when a scraped brief is too polluted to quote as a company fact. */
export function isNoisyBrief(brief: OutreachEntry["researchBrief"]): boolean {
  if (!brief) return true;
  const parts = [brief.companySummary, brief.productNotes, brief.stackHints, brief.hiringNotes].filter(Boolean).join(" ");
  if (parts.length < 40) return true;
  if (NOISE_PATTERN.test(parts)) return true;
  // A page that is only navigation names no product and says nothing usable.
  return !/[a-z]{4}\s+[a-z]{4}/i.test(parts.replace(/[^A-Za-z\s]/g, " "));
}

/** True when one research call is warranted: the scrape is thin, or the recipient is unknown. */
export function needsHarnessResearch(entry: OutreachEntry, chosenEmail = ""): boolean {
  if (isNoisyBrief(entry.researchBrief)) return true;
  const email = chosenEmail || entry.email || entry.contacts.find((c) => c.email)?.email || "";
  if (!email) return false;
  const contact = entry.contacts.find((c) => c.email === email);
  // A role inbox never needs a first name; a personal address with nothing known does.
  if (!contact) return true;
  return contact.roleKind === "general" && !contact.name?.trim();
}

/**
 * Researches a lead: what the scrape already knew, plus one harness call when it is needed.
 * The result is cached on the entry, so a second call for the same lead returns the stored one.
 */
export async function researchLead(
  entry: OutreachEntry,
  profile: Profile,
  opts: {
    policy?: Policy | undefined;
    deps?: { compose?: unknown };
    now?: () => Date;
    /** Set false for offline tests so no CLI is launched. */
    allowHarness?: boolean;
    chosenEmail?: string;
    /** A per-call deadline override, so a benchmark never inherits the production timeout. */
    timeoutMs?: number;
    /** Pins the harness call to one provider, so a comparison row is that provider's answer. */
    pin?: { provider: import("../writer/harness.js").WriterProviderId; model: string } | undefined;
  } = {},
): Promise<ResearchFinding> {
  const now = (opts.now ?? (() => new Date()))();
  const cached = entry.research as ResearchFinding | undefined;
  if (cached?.modelUsed) return cached;

  const scrape = scrapeFinding(entry);
  if (!opts.allowHarness || !needsHarnessResearch(entry, opts.chosenEmail)) {
    return { ...scrape, via: "scrape", modelUsed: "scrape", researchedAt: now.toISOString() };
  }

  const target = entry.company || entry.domain || entry.founderHandle;
  const prompt = [
    `Research the company "${target}"${entry.domain ? ` (${entry.domain})` : ""} for a job application email.`,
    `Known so far: ${[entry.roleSummary, entry.email ? `hiring contact ${entry.email.split("@")[0]}` : ""].filter(Boolean).join(" | ") || "nothing"}.`,
    RESEARCH_SCHEMA_DESCRIPTION,
  ].join("\n");

  const outcome = await writeWithFallback({ prompt, schema: ResearchResult, policy: opts.policy, webSearch: true, meta: { purpose: "log", jobId: entry.id }, timeoutMs: opts.timeoutMs, pin: opts.pin });
  if (outcome.ok) {
    try {
      const result = validateResearch(outcome.value);
      return {
        ...result,
        via: "harness",
        modelUsed: `${outcome.provider}/${outcome.model}`,
        researchedAt: now.toISOString(),
      };
    } catch (err) {
      // An answer with no citation is not research: fall back to the scrape rather than
      // send an email built on an unverifiable claim.
      return {
        ...scrape,
        via: "scrape",
        modelUsed: `scrape (research uncited: ${err instanceof Error ? err.message.slice(0, 100) : "invalid"})`,
        researchedAt: now.toISOString(),
      };
    }
  }
  // A failed research call degrades to the scrape rather than holding the lead: the draft is
  // still written, only less specific.
  return {
    ...scrape,
    via: "scrape",
    modelUsed: `scrape (harness failed: ${outcome.reason.slice(0, 120)})`,
    researchedAt: now.toISOString(),
  };
}

/** What the deterministic scrape already established, with no harness call at all. */
export function scrapeFinding(entry: OutreachEntry): ResearchResult {
  const brief = entry.researchBrief;
  const stack = detectEntryStack(entry).techStack;
  const fromSite: ResearchResult = {
    companySummary: null,
    productHook: null,
    companyType: null,
    recipientFirstName: null,
    recipientRole: null,
    publicTechStack: stack,
    sourceUrls: brief?.sources ?? [],
  };
  if (!brief || isNoisyBrief(brief)) return fromSite;

  const text = [brief.companySummary, brief.productNotes].filter(Boolean).join(" ");
  const sentences = text.replace(/\s+/g, " ").split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length >= 20 && s.length <= 200 && !NOISE_PATTERN.test(s));
  fromSite.companySummary = sentences[0]?.slice(0, 400) ?? null;
  // A product hook is only used when the sentence names something concrete.
  const hook = sentences.find((s) => /\b(platform|tool|api|product|service|engine|suite|solution)\b/i.test(s));
  if (hook) {
    const phrase = hook.split(",")[0]!.split(/\s+(?:that|which|where)\s/)[0]!.trim();
    const words = phrase.split(/\s+/).length;
    fromSite.productHook = words >= 3 && words <= 14 ? phrase.slice(0, 120) : null;
  }
  fromSite.companyType = companyTypeOf(entry);
  return fromSite;
}

/** The recipient a personal address belongs to, when the contact list already knows. */
export function recipientOf(entry: OutreachEntry, email: string): { firstName: string | null; role: ResearchResult["recipientRole"] } {
  const contact = entry.contacts.find((c) => c.email === email) ?? entry.contacts.find((c) => c.email);
  if (!contact) return { firstName: null, role: null };
  const first = (contact.name ?? "").trim().split(/\s+/)[0] ?? "";
  const name = /^[A-Z][a-z]{1,18}$/.test(first) ? first : null;
  const role = contact.roleKind === "founder" ? "founder"
    : contact.roleKind === "hr" ? "hr"
      : contact.roleKind === "engineering" ? "engineer"
        : contact.roleKind === "hiring" ? "recruiter"
          : "unknown";
  return { firstName: name, role };
}

/** A lead is a training institute when any of its public text says so. */
export function isEducationallySuspect(entry: OutreachEntry): boolean {
  return isTrainingInstitute(entry.company, entry.roleSummary, entry.domain, entry.replySnippet, entry.founderHandle, entry.email, entry.tweetUrl);
}

function companyTypeOf(entry: OutreachEntry): ResearchResult["companyType"] {
  const text = [entry.company, entry.domain, entry.roleSummary].filter(Boolean).join(" ").toLowerCase();
  if (/recruit|staffing|talent|hr\b/.test(text)) return "recruiter";
  if (/consult|agency/.test(text)) return "agency";
  if (/series [a-e]|seed|funded/.test(text)) return "startup";
  if (entry.roleSummary && /intern|fresher|new grad/.test(entry.roleSummary.toLowerCase())) return "scaleup";
  return null;
}

/** Unused import guard: JevClient is part of the public signature's documentation only. */
export type { JevClient };