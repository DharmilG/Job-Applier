/** Fill-in-the-blanks outreach playbook. AI fills blanks only; structure and facts stay deterministic. */
import { z } from "zod";
import type { Profile } from "../profile/schema.js";
import type { OutreachEntry, PublicContact } from "../sources/xSchema.js";

export const PLAYBOOK_TEMPLATES = ["founder_startup", "role_hiring", "referral", "dm", "followup"] as const;
export type PlaybookTemplate = (typeof PLAYBOOK_TEMPLATES)[number];

export const PlaybookBlanksSchema = z.object({
  productObservation: z.string().min(1).max(320),
  selectedProjectName: z.string().min(1).max(160),
  relevanceLine: z.string().min(1).max(320),
  followupReason: z.string().max(240).default(""),
  dmBlanks: z.object({ hookLine: z.string().max(200).default(""), skillLine: z.string().max(200).default("") }).default({ hookLine: "", skillLine: "" }),
  commentDraft: z.string().max(500).default(""),
});
export type PlaybookBlanks = z.infer<typeof PlaybookBlanksSchema>;

export type PlaybookSlots = {
  name: string;
  contactName: string;
  role: string;
  yourName: string;
  portfolioUrl: string;
  githubUrl: string;
  linkedinUrl: string;
  originalSubject: string;
  verifiedSkills: string[];
  verifiedProjects: string[];
};

export type RenderedPlaybook = { subject: string; body: string; dmDraft: string; commentDraft: string; template: PlaybookTemplate };

/** Founder/funded → 1, HR/hiring/email → 2, engineering peer → 3, DM → 5, prior thread → 6. */
export function pickOutreachTemplate(entry: OutreachEntry, contact?: PublicContact): PlaybookTemplate {
  if (entry.draft?.kind === "followup" || entry.followUps.length > 0) return "followup";
  if (contact?.roleKind === "hr" || contact?.roleKind === "hiring" || entry.sourceKind === "email_hiring") return "role_hiring";
  if (contact?.roleKind === "engineering") return "referral";
  if (contact?.roleKind === "founder" || entry.sourceKind === "funded_radar") return "founder_startup";
  return "role_hiring";
}

/** Names that may appear as proof: profile projects and employers, never a model invention. */
export function verifiedProjectNames(profile: Profile): string[] {
  return [...new Set([
    ...profile.projects.map((p) => p.name),
    ...profile.experience.map((e) => e.company).filter(Boolean),
  ].map((s) => s.trim()).filter(Boolean))];
}

/** Values the model never gets to choose: all come from the profile and the lead. */
export function deterministicSlots(entry: OutreachEntry, profile: Profile, contact?: PublicContact): PlaybookSlots {
  const skills = [...(profile.skills?.languages ?? []), ...(profile.skills?.frameworks ?? []), ...(profile.skills?.tools ?? [])].filter(Boolean);
  return {
    name: entry.company || entry.domain || entry.founderHandle,
    contactName: contact?.name?.split(/\s+/)[0] ?? "",
    role: entry.roleSummary || "engineering role",
    yourName: `${profile.name.first} ${profile.name.last}`.trim(),
    portfolioUrl: profile.links?.portfolio ?? "",
    githubUrl: profile.links?.github ?? "",
    linkedinUrl: profile.links?.linkedin ?? "",
    originalSubject: entry.draft?.subject ?? entry.followUps.at(-1)?.subject ?? "",
    verifiedSkills: skills,
    verifiedProjects: verifiedProjectNames(profile),
  };
}

const paras = (...parts: string[]): string => parts.filter((s) => s.trim().length > 0).join("\n\n");

/** Assembles Context -> Relevance -> Proof -> Small Ask in a fixed order. */
export function renderPlaybookOutreach(template: PlaybookTemplate, slots: PlaybookSlots, blanks: PlaybookBlanks): RenderedPlaybook {
  const skill = slots.verifiedSkills.slice(0, 5).join(", ");
  const proof = slots.verifiedProjects.slice(0, 3).join(", ");
  // Each template gets at most two links, never all three.
  const chosenLinks = template === "founder_startup" ? [slots.portfolioUrl, slots.githubUrl]
    : template === "role_hiring" ? [slots.linkedinUrl, slots.portfolioUrl]
      : template === "referral" || template === "dm" ? [slots.portfolioUrl]
        : [];
  const links = chosenLinks.filter(Boolean).slice(0, 2).join(" · ");
  const greeting = slots.contactName ? `Hi ${slots.contactName},` : "Hi,";
  const other = slots.verifiedProjects.filter((p) => p !== blanks.selectedProjectName).slice(0, 2).join(", ");

  if (template === "followup") {
    const subject = `Re: ${slots.originalSubject || `${slots.role} at ${slots.name}`}`;
    const body = paras(
      `${greeting}\n${blanks.followupReason || "I wanted to follow up briefly on my earlier note."}`,
      `I am still interested in the ${slots.role} role at ${slots.name}. If the timing is not right, I understand completely.`,
      `Best,\n${slots.yourName}${links ? ` · ${links}` : ""}`,
    );
    return { subject, body, dmDraft: renderDm(blanks).dmDraft, commentDraft: blanks.commentDraft, template };
  }

  if (template === "dm") return { subject: "", body: "", ...renderDm(blanks), template };

  const subject = template === "founder_startup"
    ? `Interested in building with ${slots.name}`
    : template === "referral"
      ? `Quick question about ${slots.role} at ${slots.name}`
      : `${slots.role} at ${slots.name} | ${slots.verifiedSkills[0] ?? "Backend"}`;

  const context = blanks.productObservation;
  const relevance = `${blanks.relevanceLine} My day-to-day stack is ${skill || "TypeScript and Node.js"}.`;
  const evidence = `I built ${blanks.selectedProjectName}${other ? `, along with ${other}` : ""}${proof ? `, and I have worked across ${proof}` : ""}.`;
  const ask = template === "referral"
    ? `If you are open to it, I would appreciate a pointer to whoever is hiring for ${slots.role}, or a short note I can quote.`
    : `If you are reviewing ${slots.role} applications, I would value a short conversation. I can share code and a brief demo whenever suits you.`;
  const body = paras(
    `${greeting}\n${context}`,
    `${relevance} ${evidence}`,
    ask,
    `Best,\n${slots.yourName}${links ? ` · ${links}` : ""}`,
  );
  return { subject, body, dmDraft: renderDm(blanks).dmDraft, commentDraft: blanks.commentDraft, template };
}

function renderDm(blanks: PlaybookBlanks): { dmDraft: string; commentDraft: string } {
  const hook = blanks.dmBlanks.hookLine || "Hi, I saw your hiring post and wanted to reach out.";
  const skill = blanks.dmBlanks.skillLine || "I build backend services with Node.js and TypeScript.";
  return { dmDraft: paras(hook, skill, "Happy to share my portfolio if useful."), commentDraft: blanks.commentDraft };
}
