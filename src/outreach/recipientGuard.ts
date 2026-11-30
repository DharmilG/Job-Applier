/** Recipient hygiene: never draft or send to ticketing, service, bot or role mailboxes. */
export type RecipientTier = "blocked" | "manual_only" | "auto_ok";

const BLOCKED = new Set([
  "jira", "bugs", "bug", "issues", "tickets", "ticket", "help", "helpdesk", "desk", "support",
  "customerservice", "service", "sales", "marketing", "billing", "invoice", "invoices", "accounts",
  "accounting", "finance", "security", "infosec", "abuse", "spam", "dmca", "legal", "privacy",
  "gdpr", "dpo", "compliance", "press", "media", "pr", "partners", "partner", "investors", "ir",
  "events", "newsletter", "alerts", "notifications", "notify", "noreply", "no-reply", "donotreply",
  "mailer-daemon", "postmaster", "hostmaster", "webmaster", "admin", "root", "bot", "ci", "github",
  "gitlab", "bitbucket", "jenkins", "sentry", "devnull", "feedback", "unsubscribe",
]);
const MANUAL_ONLY = new Set(["info", "contact", "hello", "office", "enquiry", "inquiry", "general", "team"]);
const HIRING = new Set(["careers", "jobs", "hiring", "talent", "recruiting", "recruitment", "hr", "people", "internships", "founders"]);
const PERSON = /^[a-z][a-z.'-]{1,20}$/i;

/** Verified humans may use their own name; role aliases never get auto-send. */
export function classifyRecipientEmail(email: string, companyDomain?: string): RecipientTier {
  const clean = (email ?? "").trim().toLowerCase().split("@")[0] ?? "";
  if (BLOCKED.has(clean)) return "blocked";
  if (HIRING.has(clean)) return "auto_ok";
  if (MANUAL_ONLY.has(clean)) return "manual_only";
  // A real named human: first name, first.last or flast, without role words or the company slug.
  if (PERSON.test(clean) && !/[0-9_]/.test(clean) && !clean.includes("-")) {
    const company = (companyDomain ?? "").split(".")[0]?.toLowerCase() ?? "";
    if (company.length > 2 && clean.includes(company)) return "manual_only";
    return "auto_ok";
  }
  return "manual_only";
}

let badInboxRejections = 0;
export const countBadInboxRejection = (): void => { badInboxRejections++; };
export const getBadInboxRejections = (): number => badInboxRejections;
export const resetBadInboxRejections = (): void => { badInboxRejections = 0; };

const ROLE_INBOXES = new Set(["careers", "jobs", "hiring", "talent", "recruiting", "recruitment", "hr", "people", "internships", "founders", "team"]);
export const isRoleInbox = (email: string): boolean => ROLE_INBOXES.has((email ?? "").trim().toLowerCase().split("@")[0] ?? "");
export const isPersonalInbox = (email: string): boolean => !!email && !isRoleInbox(email);

/** A display name is usable as a greeting only when it is a real given name. */
export function verifiedFirstName(name: string | undefined, company: string): string | null {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  if (!/^[A-Z][a-z]{1,18}$/.test(first)) return null;
  if (ROLE_WORDS.has(first.toLowerCase()) || first.toLowerCase().includes(company.toLowerCase().split(".")[0] ?? "##")) return null;
  return first;
}
const ROLE_WORDS = new Set(["jobs", "team", "admin", "jira", "careers", "hiring", "founder", "support", "hello", "info", "contact", "career", "talent"]);

export const isHardBlocked = (email: string, companyDomain?: string): boolean => {
  const blocked = classifyRecipientEmail(email, companyDomain) === "blocked";
  if (blocked) countBadInboxRejection();
  return blocked;
};

/**
 * Training institutes, coaching academies and paid-placement schemes. They masquerade as
 * hiring companies, they are not employers, and they burn outreach quota, so a lead that
 * matches is never drafted, emailed or counted as a hiring company.
 */
export const TRAINING_INSTITUTE_PATTERN = /(training institute|software training|technology training|online training|it training|classroom training|coaching|bootcamp|academix|academy|courses|placement guarantee|placement assurance|skillplac|certification program|paid internship program|learnbay|simplilearn|besant|qspiders|jspiders|pyspiders|ducat|nareshit)/i;

/** A domain label, not a sentence: ascentcourses.com and bharatacademix.com must match on a substring. */
const TRAINING_DOMAIN_PATTERN = /(training|institute|academy|academix|coaching|bootcamp|courses|placement|skillplac|learnbay|simplilearn|besant|qspiders|jspiders|pyspiders|ducat|nareshit)/i;

/** True when any text the lead carries marks it as a training centre or placement scheme. */
export function isTrainingInstitute(...parts: (string | undefined)[]): boolean {
  const strings = parts.filter((p): p is string => !!p).map((p) => p.trim()).filter(Boolean);
  for (const part of strings) {
    if (TRAINING_INSTITUTE_PATTERN.test(part)) return true;
    // A bare domain or URL carries no spaces, so test its label directly.
    if (/^https?:\/\//i.test(part) || (/^[\w-]+(\.[\w-]+)+$/.test(part) && !/\s/.test(part))) {
      const label = part.replace(/^https?:\/\//i, "").split(/[/?#]/)[0]!.split(".")[0]!.toLowerCase();
      if (TRAINING_DOMAIN_PATTERN.test(label)) return true;
    }
  }
  return false;
}
