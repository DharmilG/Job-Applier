/** Fill-in-the-blanks outreach playbook. AI fills blanks only; structure and facts stay deterministic. */
import { z } from "zod";
import type { Profile } from "../profile/schema.js";
import type { OutreachEntry, PublicContact } from "../sources/xSchema.js";
import { isRoleInbox, verifiedFirstName } from "./recipientGuard.js";

export const PLAYBOOK_TEMPLATES = ["founder_startup", "role_hiring", "referral", "freelance_client", "dm", "followup"] as const;
export type PlaybookTemplate = (typeof PLAYBOOK_TEMPLATES)[number];

export const PlaybookBlanksSchema = z.object({
  // A blank the model cannot fill degrades to "" and the caller retries or substitutes a verified stand-in;
  // the whole draft is never rejected because one unused blank was malformed.
  productObservation: z.string().min(1).max(320).catch(""),
  selectedProjectName: z.string().min(1).max(160).catch(""),
  relevanceLine: z.string().min(1).max(320).catch(""),
  followupReason: z.string().max(240).default("").catch(""),
  dmBlanks: z.object({ hookLine: z.string().max(200).default("").catch(""), skillLine: z.string().max(200).default("").catch("") }).catch({ hookLine: "", skillLine: "" }),
  commentDraft: z.string().max(500).default("").catch(""),
});
export type PlaybookBlanks = z.infer<typeof PlaybookBlanksSchema>;

export type PlaybookSlots = {
  name: string;
  contactName: string;
  recipientEmail: string;
  role: string;
  yourName: string;
  portfolioUrl: string;
  githubUrl: string;
  linkedinUrl: string;
  originalSubject: string;
  candidateRole: string;
  verifiedSkills: string[];
  verifiedProjects: string[];
};

export type RenderedPlaybook = { subject: string; body: string; dmDraft: string; commentDraft: string; template: PlaybookTemplate };

/** Founder/funded → 1, HR/hiring/email → 2, engineering peer → 3, DM → 5, prior thread → 6. */
export function pickOutreachTemplate(entry: OutreachEntry, contact?: PublicContact): PlaybookTemplate {
  if (entry.draft?.kind === "followup" || entry.followUps.length > 0) return "followup";
  if (contact?.roleKind === "hr" || contact?.roleKind === "hiring" || entry.sourceKind === "email_hiring") return "role_hiring";
  if (contact?.roleKind === "engineering" && !isRoleInbox(contact?.email ?? entry.email ?? "")) return "referral";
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
    recipientEmail: contact?.email ?? entry.email ?? "",
    role: entry.roleSummary || "engineering role",
    yourName: `${profile.name.first} ${profile.name.last}`.trim(),
    portfolioUrl: profile.links?.portfolio ?? "",
    githubUrl: profile.links?.github ?? "",
    linkedinUrl: profile.links?.linkedin ?? "",
    originalSubject: entry.draft?.subject ?? entry.followUps.at(-1)?.subject ?? "",
    candidateRole: "full stack developer",
    verifiedSkills: skills,
    verifiedProjects: verifiedProjectNames(profile),
  };
}

const paras = (...parts: string[]): string[] => parts.filter((s) => s.trim().length > 0);
/** Proper company name, never a raw domain or GitHub login. */
export function cleanCompanyName(raw: string): string {
  const name = (raw ?? "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`]/g, "").trim();
  if (!name) return "the company";
  if (name !== name.toLowerCase() && /[A-Z]/.test(name)) return name.slice(0, 60);
  return name.split(/[\s._-]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ").slice(0, 60);
}

/** Drops city/experience/urgency noise from a posting title. */
const ROLE_KEYWORD = /engineer|developer|intern|designer|analyst|manager|architect|scientist|trainee|programmer|coder|qa|tester|devops|admin\b/i;
/** Words that begin a role rather than name a company: "Backend Intern" is a role, "Odoo Software" is not. */
const ROLE_MODIFIER = /^(senior|junior|jr|lead|staff|principal|founding|associate|chief|fullstack|full-stack|full stack|full|frontend|front|backend|back|software|web|mobile|data|machine|learning|ml|ai|product|platform|cloud|qa|devops|engineering|distributed|systems|site|graduate|fresher)\b/i;

export function cleanRole(raw: string): string {
  const stripNoise = (s: string) => s
    // Templated list pages, hashes and template fragments never belong in a subject.
    .replace(/[{}].*?[{}]/g, " ")
    .replace(/#[A-Za-z][\w-]*/g, " ")
    .replace(/[.·…]{2,}/g, " ")
    .replace(/\b(job for fresher[^,]*|fresher\s*0[-–]\d+\s*y|urgent hiring|walk[- ]?in|immediate joiner|apply now|hiring|training institute|academy|training|institute|college)\b/gi, " ")
    .replace(/\b(in|at|for)\s+(Bengaluru|Bangalore|Ahmedabad|Gandhinagar|Pune|Mumbai|Hyderabad|Delhi|Delhi NCR|Gurugram|Gurgaon|Noida|Chennai|Kolkata|Remote|India|Gujarat)\b/gi, " ")
    .replace(/[-–—]\s*(Remote|Hybrid|Onsite|In-office)\b/gi, " ")
    .replace(/^(?:join|apply(?:\s+now)?|work(?:\s+with\s+us)?|we(?:'re| are) hiring(?:\s+a)?|hiring(?:\s+a)?)\b\s*/i, " ")
    .replace(/\bas\s+(?:a|an)\s*$/i, " ")
    .replace(/[^\w\s+.#-]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  const dropCompanyPrefix = (s: string): string => {
    const prefix = /^([A-Za-z][a-z]+)\s+(?=[A-Z])/.exec(s)?.[1];
    // Only drop the leading word when what follows is a role word and the leading word is not one itself.
    if (prefix && !ROLE_MODIFIER.test(prefix) && ROLE_KEYWORD.test(s.slice(prefix.length).trim())) return s.slice(prefix.length).trim();
    return s;
  };

  let role = stripNoise(raw ?? "");
  // A scraped list of related titles is reduced to its first real role.
  const first = role.split(/\s*[,|]\s*/).map((s) => dropCompanyPrefix(stripNoise(s))).find((s) => ROLE_KEYWORD.test(s) && s.length > 3);
  if (first) role = first; else role = dropCompanyPrefix(role);
  role = role.replace(/\s{2,}/g, " ").replace(/^[\s,|]+|[\s,|]+$/g, "").trim();
  // Without a recognisable role there is no honest subject line at all.
  if (!ROLE_KEYWORD.test(role)) return "Engineering role";
  // Only trim a trailing partial word when the slice actually cut the role short.
  const clipped = role.length > 60 ? role.slice(0, 60).replace(/\s+\S*$/, "").trim() : role;
  return clipped || "Engineering role";
}

/** Only a verified human display name earns a personal greeting. */
export function greetingFor(rawName: string, company: string, recipientEmail = ""): string {
  const clean = cleanCompanyName(company);
  if (recipientEmail && isRoleInbox(recipientEmail)) return `Hi ${clean} team,`;
  const first = verifiedFirstName(rawName, clean);
  if (first) return `Hi ${first},`;
  if (recipientEmail) return "Hi there,";
  return `Hi ${clean} team,`;
}

const shortenSubject = (s: string): string => {
  const clean = s.replace(/\s{2,}/g, " ").trim();
  if (clean.length <= 68) return clean;
  const cut = clean.slice(0, 68);
  return `${cut.slice(0, cut.lastIndexOf(" "))}…`;
};

/** Assembles the six fixed playbook templates from verified slots and model-filled blanks. */
export function renderPlaybookOutreach(template: PlaybookTemplate, slots: PlaybookSlots, blanks: PlaybookBlanks): RenderedPlaybook {
  const company = cleanCompanyName(slots.name);
  const role = cleanRole(slots.role);
  const greeting = greetingFor(slots.contactName, company, slots.recipientEmail);
  const normalizeTech = (s: string) => s.replace(/\bnode\.?js\b/gi, "Node.js").replace(/\btypescript\b/gi, "TypeScript")
    .replace(/\bpostgres(?:ql)?\b/gi, "PostgreSQL").replace(/\bjavascript\b/gi, "JavaScript").replace(/\bpython\b/gi, "Python")
    .replace(/\bredis\b/gi, "Redis").replace(/\breact\b/gi, "React").replace(/\bdocker\b/gi, "Docker").replace(/\bgo\b/g, "Go");
  const skills2 = normalizeTech(slots.verifiedSkills.slice(0, 2).join(" and ") || "TypeScript and Node.js");
  const project = blanks.selectedProjectName;
  const obs = blanks.productObservation.replace(/[.!?]+$/, "");
  const relevance = normalizeTech(blanks.relevanceLine.replace(/[.!?]+$/, ""));

  if (template === "dm") {
    const dmDraft = `Hey ${slots.contactName || "there"}, I came across ${company} and found your work on ${obs} interesting. I'm a ${slots.candidateRole} with experience in ${skills2}, and I've built ${project}. I'd love to connect and explore whether there could be a fit with your team. Portfolio: ${slots.portfolioUrl}`;
    return { subject: "", body: "", dmDraft, commentDraft: blanks.commentDraft, template };
  }

  if (template === "followup") {
    const subject = shortenSubject(`Re: ${slots.originalSubject || `${role} at ${company}`}`);
    const body = paras(
      `${greeting}\nJust following up on my previous email about ${role}.`,
      `I'm still interested because ${blanks.followupReason || "the role matches my backend work"}, and I thought my experience with ${project} might be worth considering.`,
      `Would this be relevant to your team at the moment?\nThanks,\n${slots.yourName}`,
    ).join("\n\n");
    return { subject, body, dmDraft: "", commentDraft: blanks.commentDraft, template };
  }

  if (template === "freelance_client") {
    const subject = shortenSubject(`An idea for ${company}`);
    const body = paras(
      `${greeting}\nI came across ${company} and noticed ${obs}.`,
      `I'm a ${slots.candidateRole} who has built ${project} using ${skills2}. ${relevance}.`,
      `I have a small idea that could help with that. Would it be useful to share a short note?\nThanks,\n${slots.yourName}`,
    ).join("\n\n");
    return { subject, body, dmDraft: "", commentDraft: blanks.commentDraft, template };
  }

  if (template === "founder_startup") {
    const subject = shortenSubject(`Interested in building with ${company}`);
    const body = paras(
      `${greeting}\nI came across ${company} and found your work on ${obs} interesting.`,
      `I'm a full stack developer with experience building ${project} using ${skills2}. ${relevance}, and I believe my experience could be useful to what you're building.`,
      `I'd love to explore whether I could contribute to your team. Are you currently open to bringing on developers?`,
      `Portfolio: ${slots.portfolioUrl}\nGitHub: ${slots.githubUrl}\nThanks,\n${slots.yourName}`,
    ).join("\n\n");
    return { subject, body, dmDraft: "", commentDraft: blanks.commentDraft, template };
  }

  if (template === "referral") {
    const subject = shortenSubject(`Quick question about ${role} at ${company}`);
    const body = paras(
      `${greeting}\nI came across the ${role} opening at ${company} and noticed that you work there.`,
      `My experience includes ${skills2}, particularly ${normalizeTech(slots.verifiedSkills[0] ?? "backend")}. I've also built ${project}, ${relevance}.`,
      `Here's my portfolio for context: ${slots.portfolioUrl}.`,
      `If you think my profile could be a fit, would you be comfortable referring me?\nThanks for your time!\n${slots.yourName}`,
    ).join("\n\n");
    return { subject, body, dmDraft: "", commentDraft: blanks.commentDraft, template };
  }

  const subject = shortenSubject(`${role} at ${company} | ${slots.verifiedSkills[0] ?? project}`);
  const body = paras(
    `${greeting}\nI came across the ${role} opportunity at ${company} and wanted to reach out directly.`,
    `I'm a ${slots.candidateRole} with hands-on experience in ${skills2}. I've worked on ${project}, where I ${relevance}.`,
    `Here's my work for context — code and a short demo are available on request.`,
    `Are you still considering candidates for this position? I'd love to be considered.\nThanks,\n${slots.yourName}\nLinkedIn: ${slots.linkedinUrl}\nPortfolio: ${slots.portfolioUrl}`,
  ).join("\n\n");
  return { subject, body, dmDraft: "", commentDraft: blanks.commentDraft, template };
}
