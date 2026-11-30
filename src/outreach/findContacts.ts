/** Public contact discovery as a layered waterfall. Every address carries exact evidence; none is guessed. */
import { z } from "zod";
import { OUTREACH } from "../config.js";
import { getText } from "../util/http.js";
import { PublicContact, PublicPerson } from "../sources/xSchema.js";
import { searchQuery } from "../sources/searchDorks.js";
import { cleanEmailAddress, extractDeepEmails, extractSitemapUrls, filterContactsForDomain, isDecisionMaker, normalizeScraped, roleKindFor } from "./deepContacts.js";
import { isHardBlocked } from "./recipientGuard.js";
import { discoverGithubContacts, detectGithubOrgStack, githubOrgFromHtml } from "./githubContacts.js";
import { hunterEmails, snovEmails } from "./paidEmailApis.js";
import { checkMx, type MxResolver } from "./verify.js";

export const ContactScan = z.object({
  domain: z.string().min(1),
  contacts: z.array(PublicContact),
  people: z.array(PublicPerson),
  atsLinks: z.array(z.string()),
  pages: z.array(z.string()),
  /** Languages of the company's public GitHub org repos, most common first. */
  techStack: z.array(z.string()).default([]),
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
  return roleKindFor(email);
}

/** A public email only. Asset names and mailbox aliases are never treated as contacts. */
export function extractEmails(html: string, sourceUrl: string, foundAt: string): PublicContact[] {
  const found = new Set<string>();
  for (const raw of normalizeScraped(html).match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g) ?? []) {
    const email = cleanEmailAddress(raw);
    if (!email || EXCLUDED.test(email.split("@")[0] ?? "") || ASSET.test(email) || isHardBlocked(email, email.split("@")[1])) continue;
    found.add(email);
  }
  return [...found].map((email) => PublicContact.parse({
    email, roleKind: roleKind(email), sourceUrl, foundAt,
    discoveredVia: "html", evidenceSource: "html:body", confidence: 0.6, mxStatus: "unchecked",
  }));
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
    const publicTitle = /title=["']([^"']+)["']/i.exec(m[0] ?? "")?.[1]?.trim().slice(0, 120) ?? "";
    if (!out.has(url)) out.set(url, { name, roleKind, profileUrl: url, platform, sourceUrl, ...(publicTitle ? { title: publicTitle } : {}) });
  }
  return [...out.values()];
}

export function extractAtsLinks(html: string): string[] {
  return [...new Set(html.match(ATS) ?? [])].map((u) => u.replace(/&amp;/g, "&").replace(/["'<>]+$/, ""));
}

/** The single capped public dork used only when cheaper layers found no decision maker. */
export function domainEmailQuery(domain: string): string {
  return `"@${domain}" ("founder" OR "CTO" OR "careers" OR "hiring" OR "talent" OR "HR" OR "apply") (site:notion.site OR site:notion.so OR site:ycombinator.com OR site:wellfound.com OR site:substack.com OR filetype:pdf OR site:github.com) -"users.noreply.github.com"`;
}

export type DeepDiscoveryDeps = {
  getText?: (url: string, opts?: { cacheMs?: number }) => Promise<string>;
  getJson?: (url: string, headers: Record<string, string>) => Promise<unknown>;
  search?: (query: string) => Promise<{ url: string; title: string; snippet: string }[]>;
  resolver?: MxResolver;
  mxCache?: string;
  githubToken?: string;
  hunterKey?: string;
  snovKey?: string;
  usageFile?: string;
};

/** Fetches public pages through the cached HTTP helper; a failed page is skipped, never guessed. */
export async function findContacts(input: string | string[], now = () => new Date(), deps: DeepDiscoveryDeps = {}): Promise<ContactScan[]> {
  const domains = typeof input === "string" ? splitDomains(input) : input.map(normalizeDomain).slice(0, OUTREACH.maxDomainsPerRun);
  const foundAt = now().toISOString();
  const get = deps.getText ?? ((url: string) => getText(url, { cacheMs: OUTREACH.pageCacheMs }));
  const out: ContactScan[] = [];
  for (const domain of domains) {
    const emails = new Map<string, PublicContact>();
    const people = new Map<string, PublicPerson>();
    const ats = new Set<string>();
    const pages: string[] = [];
    let siteHtml = "";
    const add = (list: PublicContact[]): void => {
      for (const c of list) {
        const prior = emails.get(c.email);
        if (!prior || (c.confidence ?? 0) > (prior.confidence ?? 0)) emails.set(c.email, c);
      }
    };
    const fetchPage = async (url: string): Promise<void> => {
      try {
        const html = await get(url, { cacheMs: OUTREACH.pageCacheMs });
        pages.push(url);
        siteHtml += `\n${html}`;
        add(extractEmails(html, url, foundAt));
        add(extractDeepEmails(html, url, foundAt));
        for (const p of extractPeople(html, url)) people.set(p.profileUrl, p);
        for (const a of extractAtsLinks(html)) ats.add(a);
      } catch {
        /* a public page that is missing says nothing; never log its body */
      }
    };

    // Layer 1: the company's own pages.
    for (const page of OUTREACH.pages) await fetchPage(`https://${domain}${page}`);

    // Careers subdomains and a capped set of relevant sitemap URLs.
    for (const sub of ["careers", "jobs"]) await fetchPage(`https://${sub}.${domain}/`);
    try {
      const xml = await get(`https://${domain}/sitemap.xml`, { cacheMs: OUTREACH.pageCacheMs });
      pages.push(`https://${domain}/sitemap.xml`);
      for (const url of extractSitemapUrls(xml)) await fetchPage(url);
    } catch {
      /* no sitemap is not an error */
    }
    // Well-known text files often publish real hiring addresses outside the HTML body.
    for (const well of ["/robots.txt", "/humans.txt", "/.well-known/security.txt"]) {
      try {
        const text = await get(`https://${domain}${well}`, { cacheMs: OUTREACH.pageCacheMs });
        for (const c of extractDeepEmails(text, `https://${domain}${well}`, foundAt)) {
          if (!emails.has(c.email)) emails.set(c.email, c);
        }
      } catch {
        /* optional */
      }
    }

    // Layer 2: public GitHub org and commit authors on the company's own domain.
    // The same org's repo languages are the company's verified public stack.
    let techStack: string[] = [];
    const org = githubOrgFromHtml(siteHtml);
    if (org) {
      const ghDeps: Parameters<typeof discoverGithubContacts>[2] = { now };
      if (deps.getJson) ghDeps.getJson = deps.getJson;
      if (deps.githubToken) ghDeps.token = deps.githubToken;
      add(await discoverGithubContacts(org, domain, ghDeps));
      try {
        techStack = await detectGithubOrgStack(org, ghDeps);
      } catch {
        /* an unreadable org says nothing about the stack */
      }
    }

    // Layer 3: one capped domain dork when no decision-maker address was found.
    if (![...emails.values()].some(isDecisionMaker)) {
      try {
        const searchOpts: { usageFile?: string; now?: Date } = { now: now() };
        if (deps.usageFile) searchOpts.usageFile = deps.usageFile;
        const results = deps.search
          ? await deps.search(domainEmailQuery(domain))
          : await searchQuery(domainEmailQuery(domain), searchOpts, "email_hiring");
        for (const r of results) {
          for (const c of extractEmails(`${r.title} ${r.snippet}`, r.url, foundAt)) {
            if ((c.email.split("@")[1] ?? "").toLowerCase() !== domain.toLowerCase()) continue;
            c.discoveredVia = "serper_domain_dork";
            c.evidenceSource = "dork:site-snippet";
            c.confidence = 0.6;
            add([c]);
          }
        }
      } catch {
        /* a missing key or an exhausted daily cap simply ends the waterfall */
      }
    }

    // Layer 4: optional free APIs, only when still no decision-maker address.
    if (![...emails.values()].some(isDecisionMaker)) {
      const apiDeps: Parameters<typeof hunterEmails>[1] = { now };
      if (deps.getJson) apiDeps.getJson = deps.getJson;
      if (deps.hunterKey) apiDeps.hunterKey = deps.hunterKey;
      if (deps.snovKey) apiDeps.snovKey = deps.snovKey;
      add(await hunterEmails(domain, apiDeps));
      if (![...emails.values()].some(isDecisionMaker)) add(await snovEmails(domain, apiDeps));
    }

    // Company-site layers never promote off-domain or escaped junk to a lead contact.
    for (const [key, c] of emails) {
      if (!filterContactsForDomain([c], domain).length) emails.delete(key);
    }

    // MX is checked for every unique domain so no unverified address reaches outreach.
    const hosts = [...new Set([...emails.values()].map((c) => c.email.split("@")[1] ?? "").filter(Boolean))];
    const mx = new Map<string, string>();
    for (const host of hosts) {
      const mxOpts: { resolver?: MxResolver; now?: Date; cacheFile?: string } = { now: now() };
      if (deps.resolver) mxOpts.resolver = deps.resolver;
      if (deps.mxCache) mxOpts.cacheFile = deps.mxCache;
      mx.set(host, await checkMx(host, mxOpts));
    }
    for (const c of emails.values()) c.mxStatus = mx.get(c.email.split("@")[1] ?? "") === "valid" ? "valid" : "invalid";

    out.push(ContactScan.parse({ domain, contacts: [...emails.values()], people: [...people.values()], atsLinks: [...ats], pages, techStack }));
  }
  return out;
}
