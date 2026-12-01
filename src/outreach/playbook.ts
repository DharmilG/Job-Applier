/** Fill-in-the-blanks outreach playbook. AI fills blanks only; structure and facts stay deterministic. */
import { z } from "zod";
import type { Profile } from "../profile/schema.js";
import type { OutreachEntry, PublicContact } from "../sources/xSchema.js";
import { isRoleInbox, verifiedFirstName } from "./recipientGuard.js";
import { acronymDisplay, isAcronym, detectEntryStack } from "./techStack.js";

export const PLAYBOOK_TEMPLATES = ["founder_startup", "role_hiring", "referral", "freelance_client", "dm", "followup"] as const;
export type PlaybookTemplate = (typeof PLAYBOOK_TEMPLATES)[number];

/**
 * The only thing the writer is allowed to choose. Everything that reaches a sentence
 * (`projectId`, `skillPair`) is resolved against the profile in code, never generated:
 * an unverifiable value is deterministically replaced, never rendered as an empty blank.
 */
export const PlaybookBlanksSchema = z.object({
  /** Clean proper-cased brand name; code normalizes it deterministically afterwards. */
  companyName: z.string().max(120).catch(""),
  /** Clean canonical engineering title; code normalizes and validates it. */
  roleTitle: z.string().max(120).catch(""),
  /** Must match an ENABLED id in profile.projectProofs. */
  projectId: z.string().max(120).catch(""),
  /** Both skills must exist in profile.skills. */
  skillPair: z.tuple([z.string().max(60), z.string().max(60)]).catch(["", ""]),
  /** 6-14 word product hook. Required only by templates 1 and 5. */
  companyHook: z.string().max(240).catch(""),
  /** 6-14 word genuine reason. Required only by template 6. */
  followupReason: z.string().max(240).catch(""),
  dmBlanks: z.object({ hookLine: z.string().max(200).catch(""), skillLine: z.string().max(200).catch("") }).catch({ hookLine: "", skillLine: "" }),
  commentDraft: z.string().max(500).catch(""),
});
export type PlaybookBlanks = z.infer<typeof PlaybookBlanksSchema>;

/** A verified project proof resolved from the profile: every fact here is already true. */
export type ProofSlot = {
  id: string;
  name: string;
  stack: string[];
  /** Written to continue "…where I [contributionClause]." */
  contributionClause: string;
  shortResult: string;
};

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
  /** Only enabled proofs, best stack-match first. */
  proofs: ProofSlot[];
  /** A grounded "your work with Python and TypeScript" phrase from public stack evidence. */
  stackPhrase: string;
  /** A plain-English product phrase from the lead's own brief or its web research. */
  companyHook: string;
  /** The verified given name of the person being emailed, when research found one. */
  recipientFirstName: string;
  /** False when the lead names no specific posting, so role templates must not name one. */
  roleKnown: boolean;
  internshipProof: string;
};

export type RenderedPlaybook = { subject: string; body: string; dmDraft: string; commentDraft: string; template: PlaybookTemplate; incomplete?: boolean };

/** Words in a scraped page that signal the sentence describing what a company actually builds. */
const PRODUCT_SIGNAL = /\b(platform|product|tool|api|engine|suite|solution|service|checkpoint|model|models|framework|dashboard|workflow|infrastructure|agents?|assistant)\b/i;
/** UI, cookie and analytics furniture that never describes a product. */
const PAGE_FURNITURE = /^\s*(log ?in|sign ?up|contact us|home|about|careers|pricing|docs?|blog|menu|skip|loading|subscribe|privacy|terms|cookie|copyright|\d+|[*+]+)\b/i;
/** A capitalised word that only ever starts navigation, never a product phrase. */
const NOT_A_START = new Set(["company", "log", "in", "sign", "up", "contact", "us", "home", "about", "careers", "menu", "skip", "loading", "the", "a", "an", "and", "for", "of", "to", "with", "powered", "by", "built", "on", "from", "our", "we", "you", "your", "is", "are", "was", "were"]);
/**
 * Raw markup and JavaScript a scraper picked up instead of a sentence. A brief that contains
 * any of it describes nothing, so a hook is never read out of it.
 */
const HTML_JS_NOISE = /<span\s|<\/|document\.|getElementById|window\.|function\s*\(|javascript:|&#\d+|\{\{|className/i;
/** A verb or auxiliary that sits between a company name and its product. */
const LEAD_VERB = /(?:^|\s)(is|are|was|were|means|provides|offers|delivers|builds|makes|gives|has|have|helps?)(\s+(?:a|an|the))?\s/i;
/** The leading text of a phrase up to and including that verb, so it can be dropped. */
const leadVerbPrefix = (text: string): string | null => {
  const m = LEAD_VERB.exec(text);
  return m ? text.slice(0, m.index + m[0].length) : null;
};

/**
 * Pulls a short plain-English product phrase out of the lead's own research brief. The words are
 * copied verbatim from the company's public page, so the phrase is verified rather than invented,
 * and an empty string is returned whenever nothing clean can be read.
 */
export function verifiedCompanyHook(entry: OutreachEntry): string {
  const brief = entry.researchBrief;
  const chunks = [brief?.companySummary ?? "", brief?.productNotes ?? "", brief?.stackHints ?? "", brief?.hiringNotes ?? ""];
  for (const chunk of chunks) {
    const sentences = chunk
      .replace(/<[^>]*>/g, " ")
      .replace(/\\n|\n|\r/g, " ")
      .replace(/\s+/g, " ")
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 12 && s.length <= 120);
    for (const sentence of sentences) {
      if (PAGE_FURNITURE.test(sentence) || /[\d*]|\(|\)/i.test(sentence)) continue;
      // A sentence carrying markup or script is a scrape error, not a company description.
      if (HTML_JS_NOISE.test(sentence)) return "";
      const words = sentence.split(" ").filter(Boolean);
      const signalAt = words.findIndex((w) => PRODUCT_SIGNAL.test(w));
      if (signalAt < 0) continue;
      // Walk back to the furthest capitalised word that is not navigation furniture, so the
      // phrase starts on its subject rather than in the middle of a sentence. A two-word
      // phrase is rejected in favour of the fuller one further back.
      const floor = Math.max(0, signalAt - 6);
      let start = floor;
      for (let i = floor; i < signalAt; i++) {
        const w = words[i]!.replace(/[^A-Za-z']/g, "");
        if (!w || !/^[A-Z]/.test(w) || NOT_A_START.has(w.toLowerCase())) continue;
        if (signalAt + 1 - i < 3) continue;
        start = i;
        break;
      }
      let phrase = words.slice(start, signalAt + 1).join(" ")
        .replace(/^[\s,.:;*+-]+/, "")
        .replace(/[\s,.:;*+-]+$/, "");
      // "Acme is a practical developer platform" reads wrong mid-sentence: drop up to and
      // including the verb, then restore the article the phrase now needs.
      const verb = leadVerbPrefix(phrase);
      const trimmed = verb ? phrase.slice(verb.length) : phrase;
      if (trimmed !== phrase && trimmed.length >= 6) {
        phrase = /^[A-Z]/.test(trimmed) ? trimmed : `a ${trimmed}`;
      }
      const clean = phrase.replace(/[.,:;*+-]+$/, "").trim();
      const count = clean.split(/\s+/).filter(Boolean).length;
      if (count >= 3 && count <= 12 && /^[A-Za-z][A-Za-z0-9 '+#-]*$/.test(clean)) return clean;
    }
  }
  return "";
}

/**
 * The eval footer appended only by `--eval-tag` for local previews and `npx jev eval --writers`.
 * `playbookEval` and `delivery` both reject it, so it can never reach a real Gmail draft or a
 * sent email: the marker is a testing artefact, not something a person should ever see.
 */
export const EVAL_TAG_PREFIX = "[EVAL |";

/** True when a subject or body still carries an eval footer, which is never sendable. */
export function hasEvalTag(text: string): boolean {
  return text.includes(EVAL_TAG_PREFIX);
}

/** Builds the footer from the two model names recorded on a lead. */
export function evalTagLine(research: string, draft: string): string {
  return `${EVAL_TAG_PREFIX} research: ${research || "scrape"} | draft: ${draft || "none"} ]`;
}

/** The product hook a cached web research established, when the brief had none. */
function researchHookOf(entry: OutreachEntry): string {
  const hook = (entry.research as { productHook?: unknown } | undefined)?.productHook;
  return typeof hook === "string" && hook.trim() ? hook.trim().slice(0, 120) : "";
}

/** The verified first name a cached web research established, when the contact list had none. */
function researchFirstNameOf(entry: OutreachEntry): string {
  const first = (entry.research as { recipientFirstName?: unknown } | undefined)?.recipientFirstName;
  return typeof first === "string" && first.trim() ? first.trim() : "";
}

/** Founder/funded → 1, HR/hiring/email → 2, engineering peer → 3, DM → 5, prior thread → 6. */
export function pickOutreachTemplate(entry: OutreachEntry, contact?: PublicContact): PlaybookTemplate {
  if (entry.draft?.kind === "followup" || entry.followUps.length > 0) return "followup";
  if (contact?.roleKind === "hr" || contact?.roleKind === "hiring" || entry.sourceKind === "email_hiring") return "role_hiring";
  if (contact?.roleKind === "engineering" && !isRoleInbox(contact?.email ?? entry.email ?? "")) return "referral";
  if (contact?.roleKind === "founder" || entry.sourceKind === "funded_radar") return "founder_startup";
  // No named posting and no hiring alias: ask to build with them, never about "the engineering role".
  if (!hasNamedRole(entry)) return "founder_startup";
  return "role_hiring";
}

/** False when the lead carries no specific job title, so role templates must not name one. */
export function hasNamedRole(entry: { roleSummary?: string }): boolean {
  return cleanRole(entry.roleSummary ?? "") !== ROLE_FALLBACK;
}

/** The phrase a role template names when there is genuinely no specific posting. */
export const ROLE_FALLBACK = "Engineering role";

/** Names that may appear as proof: profile projects, proof library and employers, never a model invention. */
export function verifiedProjectNames(profile: Profile): string[] {
  return [...new Set([
    ...profile.projects.map((p) => p.name),
    ...enabledProofs(profile).map((p) => p.name),
    ...profile.experience.map((e) => e.company).filter(Boolean),
  ].map((s) => s.trim()).filter(Boolean))];
}

/** Values the model never gets to choose: all come from the profile and the lead. */
/** Proofs the current resume actually backs: go-commerce is out while its resume is disabled. */
export function enabledProofs(profile: Profile): ProofSlot[] {
  return (profile.projectProofs ?? [])
    .filter((p) => p.enabled && !(p.id === "go-commerce" && profile.resumeVariants?.go?.enabled === false))
    .map((p) => ({ id: p.id, name: p.name, stack: p.stack, contributionClause: p.contributionClause, shortResult: p.shortResult }));
}

/** Best-matching enabled proof for a role: the most stack overlap, then profile order. */
export function bestProofForRole(role: string, proofs: ProofSlot[], skills: string[]): ProofSlot | undefined {
  const words = role.toLowerCase().split(/[^a-z0-9+#.]+/).filter((w) => w.length > 2);
  const scored = proofs.map((p, i) => {
    const overlap = p.stack.filter((s) => skills.some((k) => k.toLowerCase() === s.toLowerCase())).length;
    const roleHit = words.some((w) => p.name.toLowerCase().includes(w) || p.stack.some((s) => s.toLowerCase().includes(w)));
    return { p, i, score: overlap * 2 + (roleHit ? 3 : 0) };
  }).sort((a, b) => b.score - a.score || a.i - b.i);
  return scored[0]?.p;
}

export function deterministicSlots(entry: OutreachEntry, profile: Profile, contact?: PublicContact): PlaybookSlots {
  const skills = [...(profile.skills?.languages ?? []), ...(profile.skills?.frameworks ?? []), ...(profile.skills?.tools ?? [])].filter(Boolean);
  // Best stack-match first, so a deterministic fallback still picks a relevant proof.
  const proofs = [...enabledProofs(profile)].sort((a, b) =>
    b.stack.filter((s) => skills.some((k) => k.toLowerCase() === s.toLowerCase())).length
    - a.stack.filter((s) => skills.some((k) => k.toLowerCase() === s.toLowerCase())).length);
  const detected = detectEntryStack(entry);
  const stackPhrase = detected.techStack.length > 1
    ? `your work with ${detected.techStack.slice(0, 2).join(" and ")}`
    : "";
  return {
    name: entry.company || entry.domain || entry.founderHandle,
    contactName: contact?.name?.split(/\s+/)[0] ?? "",
    recipientEmail: contact?.email ?? entry.email ?? "",
    role: entry.roleSummary || ROLE_FALLBACK,
    roleKnown: hasNamedRole(entry),
    stackPhrase,
    companyHook: verifiedCompanyHook(entry) || researchHookOf(entry),
    recipientFirstName: researchFirstNameOf(entry),
    yourName: `${profile.name.first} ${profile.name.last}`.trim(),
    portfolioUrl: profile.links?.portfolio ?? "",
    githubUrl: profile.links?.github ?? "",
    linkedinUrl: profile.links?.linkedin ?? "",
    originalSubject: entry.draft?.subject ?? entry.followUps.at(-1)?.subject ?? "",
    candidateRole: "full stack developer",
    verifiedSkills: skills,
    proofs,
    internshipProof: profile.internshipProof ?? "",
  };
}

const paras = (...parts: string[]): string[] => parts.filter((s) => s.trim().length > 0);
/** A trailing label that is only a domain suffix and never part of the brand. */
const DOMAIN_SUFFIX = /\.(com|co|net|org|in|tech|xyz|cloud|so|me|sh|to|dev)$/i;
/** Suffixes that read as part of the brand, so they become a word rather than disappearing. */
const SUFFIX_AS_WORD: Record<string, string> = { ai: "AI", io: "IO", app: "App" };

/** Proper company name, never a raw domain or GitHub login, with acronyms kept uppercase. */
export function cleanCompanyName(raw: string): string {
  const name = (raw ?? "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`]/g, "").trim();
  if (!name) return "the company";
  // A domain arrives lowercase: rebuild it, keeping every acronym uppercase. A suffix that
  // reads as a brand word becomes that word, so sarvam.ai is "Sarvam AI", not "Sarvam".
  const rebuilt = name.split(/[\s._-]+/).filter(Boolean)
    .map((w) => (SUFFIX_AS_WORD[w.toLowerCase()] ? SUFFIX_AS_WORD[w.toLowerCase()]! : isAcronym(w) ? acronymDisplay(w) : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
  const dropped = rebuilt.replace(/\s+(?:Com|Co|Net|Org|In|Tech|Xyz|Cloud|So|Me|Sh|To|Dev)$/i, "");
  const out = (dropped.trim() || "the company").slice(0, 60);
  // A name that already carries its own casing is trusted as written.
  if (name !== name.toLowerCase() && /[A-Z]/.test(name) && !DOMAIN_SUFFIX.test(name)) return name.slice(0, 60);
  return out;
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
  // A real title is a short noun phrase. A sentence fragment ("Technologies is AI ML Engineers"),
  // an over-long scrape or a verb form is not a title, so it is not rendered into a subject.
  const words = role.split(/\s+/).filter(Boolean);
  if (!ROLE_KEYWORD.test(role) || words.length > 4 || /\b(?:is|are|was|were|has|have|does|do|and)\b/i.test(role)) return ROLE_FALLBACK;
  // Only trim a trailing partial word when the slice actually cut the role short.
  const clipped = role.length > 60 ? role.slice(0, 60).replace(/\s+\S*$/, "").trim() : role;
  return clipped || ROLE_FALLBACK;
}

/** Only a verified human display name earns a personal greeting. */
export function greetingFor(rawName: string, company: string, recipientEmail = "", researchedFirstName = ""): string {
  const clean = cleanCompanyName(company);
  if (recipientEmail && isRoleInbox(recipientEmail)) return `Hi ${clean} team,`;
  // A name the research step verified is as good as one the contact list already held.
  const first = verifiedFirstName(rawName, clean) ?? verifiedFirstName(researchedFirstName, clean);
  if (first) return `Hi ${first},`;
  if (recipientEmail) return "Hi there,";
  return `Hi ${clean} team,`;
}

/** Both a role and a brand name are clean canonical words, so a subject never needs an ellipsis. */
const shortenSubject = (s: string): string => {
  const clean = s.replace(/\s{2,}/g, " ").trim();
  return clean.length <= 68 ? clean : `${clean.slice(0, 68).replace(/\s+\S*$/, "").trim()}`;
};

/** Em-dashes, en-dashes and scraped filler are never rendered. */
export const stripNoise = (s: string): string => (s ?? "")
  .replace(/\s*[\u2014\u2013]\s*/g, ", ")
  .replace(/Here's my work for context.*?\.?$/gms, "")
  .replace(/short demo|available on request/gi, "on request")
  .trim();

/**
 * Assembles the six fixed playbook templates from verified profile facts.
 * The writer only picks WHICH proof and skill pair: every sentence is complete because
 * `contributionClause` is pre-written to continue "where I ...".
 */
export function renderPlaybookOutreach(template: PlaybookTemplate, slots: PlaybookSlots, blanks: PlaybookBlanks): RenderedPlaybook {
  const company = cleanCompanyName(slots.name).slice(0, 28);
  const role = cleanRole(slots.role).slice(0, 32);
  // Without a specific posting, no role template may name "the engineering role opening".
  const roleKnown = slots.roleKnown ?? (role !== ROLE_FALLBACK);
  const greeting = greetingFor(slots.contactName, company, slots.recipientEmail, slots.recipientFirstName);
  const tech = (s: string) => s.replace(/\bnode\.?js\b/gi, "Node.js").replace(/\btypescript\b/gi, "TypeScript")
    .replace(/\bpostgres(?:ql)?\b/gi, "PostgreSQL").replace(/\bjavascript\b/gi, "JavaScript").replace(/\bpython\b/gi, "Python")
    .replace(/\bredis\b/gi, "Redis").replace(/\breact\b/gi, "React").replace(/\bdocker\b/gi, "Docker").replace(/\bgo\b/g, "Go");
  const proof = slots.proofs.find((p) => p.id === blanks.projectId) ?? slots.proofs[0] ?? {
    id: "backend-work", name: "production backend services", stack: [],
    contributionClause: "built and maintained production web services",
    shortResult: "the services ran in production",
  };
  const pair = blanks.skillPair[0]?.trim() && blanks.skillPair[1]?.trim()
    ? [tech(blanks.skillPair[0].trim()), tech(blanks.skillPair[1].trim())]
    : (() => {
        const own = slots.verifiedSkills.map(tech);
        const fromStack = proof.stack.map(tech).filter((s) => !own.some((o) => o === s));
        return [...own, ...fromStack].slice(0, 2);
      })();
  const [skill1 = "TypeScript", skill2 = "Node.js"] = pair;
  const internship = slots.internshipProof.replace(/[.!?]+$/, "") ? (slots.internshipProof.trim().endsWith(".") ? slots.internshipProof.trim() : `${slots.internshipProof.trim()}.`) : "";
  // A hook derived verbatim from the lead's own public pages is preferred over the writer's,
  // because it cannot drift into a claim nobody can check.
  const hook = stripNoise(slots.companyHook || blanks.companyHook).replace(/[.!?]+$/, "");
  const reason = stripNoise(blanks.followupReason).replace(/[.!?]+$/, "");

  if (template === "dm") {
    // A DM without a verified company hook is not sent: there is no honest opening line.
    if (!hook) return { subject: "", body: "", dmDraft: "", commentDraft: "", template, incomplete: true };
    const dmDraft = `Hey ${slots.contactName || "there"}, I came across ${company} and found your work on ${hook} interesting. I'm a ${slots.candidateRole} with experience in ${skill1} and ${skill2}, and I've built ${proof.name}. I'd love to connect and explore whether there could be a fit with your team. Portfolio: ${slots.portfolioUrl}`;
    return { subject: "", body: "", dmDraft, commentDraft: stripNoise(blanks.commentDraft), template };
  }

  if (template === "followup") {
    const subject = shortenSubject(`Re: ${slots.originalSubject || `${role} at ${company}`}`);
    const body = paras(
      `${greeting}\nJust following up on my previous email about ${role}.`,
      `I'm still interested because ${reason || "the role matches my backend work"}, and I thought my experience with ${proof.name} might be worth considering.`,
      `Would this be relevant to your team at the moment?\nThanks,\n${slots.yourName}`,
    ).join("\n\n");
    return { subject, body, dmDraft: "", commentDraft: "", template };
  }

  if (template === "freelance_client") {
    if (!hook) return { subject: "", body: "", dmDraft: "", commentDraft: "", template, incomplete: true };
    const subject = shortenSubject(`An idea for ${company}`);
    const body = paras(
      `${greeting}\nI came across ${company} and noticed ${hook}.`,
      `I'm a ${slots.candidateRole} who has built ${proof.name} using ${skill1} and ${skill2}, where I ${proof.contributionClause}. ${internship}`.trim(),
      `I have a small idea that could help with that. Would it be useful to share a short note?\nThanks,\n${slots.yourName}\nPortfolio: ${slots.portfolioUrl}`,
    ).join("\n\n");
    return { subject, body, dmDraft: "", commentDraft: "", template };
  }

  if (template === "founder_startup") {
    // Without a verified company hook there is no honest first sentence to render.
    if (!hook) return { subject: "", body: "", dmDraft: "", commentDraft: "", template, incomplete: true };
    const subject = shortenSubject(`Interested in building with ${company}`);
    const body = paras(
      `${greeting}\nI came across ${company} and found your work on ${hook} interesting.`,
      `I'm a full stack developer with experience building ${proof.name} using ${skill1} and ${skill2}, where I ${proof.contributionClause}. ${internship}`.trim(),
      `I'd love to explore whether I could contribute to your team. Are you currently open to bringing on developers?`,
      `Portfolio: ${slots.portfolioUrl}\nGitHub: ${slots.githubUrl}\nThanks,\n${slots.yourName}`,
    ).join("\n\n");
    return { subject, body, dmDraft: "", commentDraft: "", template };
  }

  if (template === "referral") {
    // A verified company hook keeps the referral genuine instead of templated. When the lead
    // carries no verified hook, the sentence closes cleanly with no trailing clause at all.
    const openLine = hook
      ? (roleKnown
        ? `I came across the ${role} opening at ${company}, noticed that you work there, and I've been following your work on ${hook}.`
        : `I noticed you work on the engineering team at ${company} and I've been following your work on ${hook}.`)
      : (roleKnown
        ? `I came across the ${role} opening at ${company} and noticed that you work there.`
        : `I noticed you work on the engineering team at ${company}.`);
    const askLine = roleKnown
      ? "Here's my portfolio for context: [PORTFOLIO]. If you think my profile could be a fit, would you be comfortable referring me?"
      : "Here's my portfolio for context: [PORTFOLIO]. If your team is hiring interns or new grad engineers, would you be open to pointing me in the right direction or referring me?";
    const subject = shortenSubject(roleKnown ? `Quick question about ${role} at ${company}` : `Quick question about engineering at ${company}`);
    const body = paras(
      `${greeting}\n${openLine}`,
      `My experience includes ${skill1} and ${skill2}, particularly ${skill1}. I've also built ${proof.name}, where I ${proof.contributionClause}. ${internship}`.trim(),
      askLine.replace("[PORTFOLIO]", slots.portfolioUrl),
      `Thanks for your time!\n${slots.yourName}`,
    ).join("\n\n");
    return { subject, body, dmDraft: "", commentDraft: "", template };
  }

  const subject = shortenSubject(roleKnown ? `${role} at ${company} | ${skill1}` : `Building at ${company} with ${skill1}`);
  // A verified hook turns sentence 1 into a company-specific line instead of a clone sentence.
  const openLine = roleKnown
    ? (hook
      ? `I came across the ${role} opportunity at ${company}, noticed your work on ${hook}, and wanted to reach out directly.`
      : `I came across the ${role} opportunity at ${company} and wanted to reach out directly.`)
    : (hook
      ? `I came across your work at ${company} on ${hook} and wanted to reach out directly.`
      : `I came across your work at ${company} and wanted to reach out directly.`);
  const askLine = roleKnown
    ? "Are you still considering candidates for this position? I'd love to be considered."
    : "Are you currently considering intern or new grad engineers? I'd love to be considered.";
  const body = paras(
    `${greeting}\n${openLine}`,
    `I'm a full stack developer with hands-on experience in ${skill1} and ${skill2}. I've worked on ${proof.name}, where I ${proof.contributionClause}. ${internship}`.trim(),
    askLine,
    `Thanks,\n${slots.yourName}\nPortfolio: ${slots.portfolioUrl}\nLinkedIn: ${slots.linkedinUrl}`,
  ).join("\n\n");
  return { subject, body, dmDraft: "", commentDraft: "", template };
}