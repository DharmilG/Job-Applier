/**
 * The validated shape of one on-demand web research. Every field is nullable: "unknown" is a
 * first-class answer and is always better than a plausible invention. `sourceUrls` is the
 * contract that makes the other fields trustworthy, so a claim without a citation is rejected.
 */
import { z } from "zod";

export const ResearchResult = z
  .object({
  /** One plain sentence about what the company actually builds or sells. */
  companySummary: z.string().max(400).nullable().default(null),
  /** A 6-14 word noun phrase used verbatim in the email's first sentence. */
  productHook: z.string().max(120).nullable().default(null),
  /** One of the fixed categories, so the writer can pick a template without guessing. */
  companyType: z.enum(["startup", "scaleup", "enterprise", "agency", "recruiter", "consultancy", "education", "unknown"]).nullable().default(null),
  /** The verified given name of the person being emailed, when a personal address was found. */
  recipientFirstName: z.string().max(40).nullable().default(null),
  /** The recipient's role, one word, when it is genuinely knowable. */
  recipientRole: z.enum(["founder", "cto", "engineering_manager", "recruiter", "engineer", "hr", "unknown"]).nullable().default(null),
  /** The company's public tech stack, most prominent first. */
  publicTechStack: z.array(z.string().max(40)).max(12).default([]),
  /** Every URL the answer above was read from. Required whenever anything non-null is claimed. */
  sourceUrls: z.array(z.string().url()).max(20).default([]),
  })
  // A field the contract does not name is refused rather than silently dropped, so an
  // invented claim cannot ride in beside the real ones.
  .strict();
export type ResearchResult = z.infer<typeof ResearchResult>;

/** True when the result claims anything that needs a citation. */
export const needsCitations = (r: ResearchResult): boolean =>
  !!(r.companySummary || r.productHook || r.companyType || r.recipientFirstName || r.recipientRole || r.publicTechStack.length);

/**
 * Refuses a research result that makes an ungrounded claim, because an invented company fact is
 * worse than no research at all: it reads as a lie to the person receiving the email.
 */
export function validateResearch(raw: unknown): ResearchResult {
  const parsed = ResearchResult.safeParse(raw);
  if (!parsed.success) throw new Error(`invalid research: ${parsed.error.issues.map((i) => i.path.join(".")).slice(0, 3).join(",")}`);
  const result = parsed.data;
  if (needsCitations(result) && result.sourceUrls.length === 0) {
    throw new Error("research claims a fact but cites no source URL");
  }
  return result;
}

/** The JSON the research model is asked for, as a short instruction block. */
export const RESEARCH_SHAPE = JSON.stringify({
  companySummary: "one plain sentence or null",
  productHook: "6-14 word noun phrase or null",
  companyType: "startup | scaleup | enterprise | agency | recruiter | consultancy | education | unknown | null",
  recipientFirstName: "given name or null",
  recipientRole: "founder | cto | engineering_manager | recruiter | engineer | hr | unknown | null",
  publicTechStack: ["string"],
  sourceUrls: ["absolute url"],
});