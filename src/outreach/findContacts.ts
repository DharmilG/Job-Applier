/** Public, non-auth contact and people discovery from a company's own website. Every string is data. */
import { z } from "zod";
import { OUTREACH } from "../config.js";
import { getText } from "../util/http.js";
import { PublicContact, PublicPerson } from "../sources/xSchema.js";

export const ContactScan = z.object({
  domain: z.string().min(1),
  contacts: z.array(PublicContact),
  people: z.array(PublicPerson),
  atsLinks: z.array(z.string()),
  pages: z.array(z.string()),
});
export type ContactScan = z.infer<typeof ContactScan>;

const EXCLUDED = /^(noreply|no-reply|donotreply|support|privacy|legal|security|abuse|postmaster|webmaster|admin)\b/i;
const ASSET = /\.(png|jpe?g|svg|gif|webp|css|js)$/i;
const ATS = /https?:\/\/(?:[\w-]+\.)?(?:greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|rippling\.com|myworkdayjobs\.com)\/[^\s"'<>]+/gi;

export function normalizeDomain(input: string): string {
  const raw = input.trim();
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return raw.toLowerCase().replace(/^www\./, "");
  }
}

export function splitDomains(input: string): string[] {
  return [...new Set(input.split(/[\n,;\s]+/).map((s) => s.trim()).filter(Boolean).map(normalizeDomain))].slice(0, OUTREACH.maxDomainsPerRun);
}

function roleKind(email: string): z.infer<typeof PublicContact>["roleKind"] {
  const local = email.split("@")[0]?.toLowerCase() ?? "";
  if (/founder|ceo|owner/.test(local)) return "founder";
  if (/hr|people|recruit|talent/.test(local)) return "hr";
  if (/career|job|hiring|apply/.test(local)) return "hiring";
  if (/engineer|dev|tech/.test(local)) return "engineering";
  return "general";
}

/** A public email only. Asset names and mailbox aliases are never treated as contacts. */
export function extractEmails(html: string, sourceUrl: string, foundAt: string): PublicContact[] {
  const found = new Set<string>();
  for (const raw of html.match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g) ?? []) {
    const email = raw.toLowerCase().replace(/^mailto:/, "");
    if (EXCLUDED.test(email.split("@")[0] ?? "") || ASSET.test(email)) continue;
    found.add(email);
  }
  return [...found].map((email) => ({ email, roleKind: roleKind(email), sourceUrl, foundAt }));
}

function platformOf(url: string): z.infer<typeof PublicPerson>["platform"] | null {
  const h = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  if (/linkedin\.com$/.test(h)) return "linkedin";
  if (/github\.com$/.test(h)) return "github";
  if (/x\.com$|twitter\.com$/.test(h)) return "x";
  return null;
}

const NON_PERSON_SLUG = /^(en|de|fr|es|pt|it|company|companies|jobs?|about|people|posts|pulse|groups|dir|school|university|home)$/i;

/** A real person slug from a profile URL; locale and directory paths are not people. */
export function profileNameFromUrl(url: string): string | null {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    const at = parts.findIndex((p) => p === "in" || p === "pub");
    if (at < 0 || !parts[at + 1]) return null;
    const slug = decodeURIComponent(parts[at + 1] ?? "");
    if (slug.length < 3 || NON_PERSON_SLUG.test(slug) || /^[a-z]{2}(-[a-z]{2})?$/i.test(slug)) return null;
    return slug.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  } catch {
    return null;
  }
}

/** Public team/profile links on the company's own pages. LinkedIn login walls are never opened. */
export function extractPeople(html: string, sourceUrl: string): PublicPerson[] {
  const out = new Map<string, z.infer<typeof PublicPerson>>();
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = m[1] ?? "";
    if (!/^https?:\/\//i.test(url)) continue;
    const platform = platformOf(url);
    if (!platform) continue;
    const fromPath = platform === "linkedin" ? profileNameFromUrl(url) : null;
    if (platform === "linkedin" && !fromPath) continue;
    const name = (m[2] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || fromPath || new URL(url).pathname.split("/").filter(Boolean).pop() || platform;
    const roleKind: z.infer<typeof PublicPerson>["roleKind"] = /founder|ceo/i.test(name) ? "founder" : /hr|people|recruit|talent/i.test(name) ? "hr" : /engineer|developer/i.test(name) ? "engineering" : "other";
    if (!out.has(url)) out.set(url, { name, roleKind, profileUrl: url, platform, sourceUrl });
  }
  return [...out.values()];
}

export function extractAtsLinks(html: string): string[] {
  return [...new Set(html.match(ATS) ?? [])].map((u) => u.replace(/&amp;/g, "&").replace(/["'<>]+$/, ""));
}

/** Fetches public pages through the cached HTTP helper; a failed page is skipped, never guessed. */
export async function findContacts(input: string | string[], now = () => new Date()): Promise<ContactScan[]> {
  const domains = typeof input === "string" ? splitDomains(input) : input.map(normalizeDomain).slice(0, OUTREACH.maxDomainsPerRun);
  const foundAt = now().toISOString();
  const out: ContactScan[] = [];
  for (const domain of domains) {
    const emails = new Map<string, z.infer<typeof PublicContact>>();
    const people = new Map<string, z.infer<typeof PublicPerson>>();
    const ats = new Set<string>();
    const pages: string[] = [];
    for (const page of OUTREACH.pages) {
      const url = `https://${domain}${page}`;
      try {
        const html = await getText(url, { cacheMs: OUTREACH.pageCacheMs });
        pages.push(url);
        for (const c of extractEmails(html, url, foundAt)) emails.set(c.email, c);
        for (const p of extractPeople(html, url)) people.set(p.profileUrl, p);
        for (const a of extractAtsLinks(html)) ats.add(a);
      } catch {
        /* a public page that is missing says nothing; never log its body */
      }
    }
    out.push(ContactScan.parse({ domain, contacts: [...emails.values()], people: [...people.values()], atsLinks: [...ats], pages }));
  }
  return out;
}
