/**
 * Zero-cost decoders for public, hidden email addresses. Every decoder returns an address with the
 * exact evidence that produced it. Nothing here invents firstname@domain guesses.
 */
import { z } from "zod";
import { isHardBlocked } from "./recipientGuard.js";
import { PublicContact } from "../sources/xSchema.js";

export type Via = z.infer<typeof PublicContact>["discoveredVia"];
const EXCLUDED = /^(noreply|no-reply|donotreply|mailer-daemon|support|privacy|legal|security|abuse|postmaster|webmaster|admin|team|info|contact)\b/i;
const ASSET = /\.(png|jpe?g|svg|gif|webp|css|js)$/i;
const EMAIL = /^[\w.+-]+@([\w-]+\.)+[A-Za-z]{2,}$/;

export function roleKindFor(email: string): z.infer<typeof PublicContact>["roleKind"] {
  const local = email.split("@")[0]?.toLowerCase() ?? "";
  if (/founder|ceo|owner/.test(local)) return "founder";
  if (/hr|people|recruit|talent/.test(local)) return "hr";
  if (/career|job|hiring|apply/.test(local)) return "hiring";
  if (/engineer|dev|tech/.test(local)) return "engineering";
  return "general";
}

/** Domains used by docs, SDK samples and testimonials — never the hiring company. */
export const NOISE_DOMAINS = new Set([
  "example.com", "example.org", "example.net", "acme.com", "northwind.com", "quillbase.com",
  "lumetric.io", "brightloop.ai", "sentry.io", "wixpress.com", "cloudflare.com", "schema.org",
  "w3.org", "test.com", "domain.com", "yourcompany.com", "company.com", "email.com", "mail.com",
]);
export const FREEMAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "proton.me", "protonmail.com"]);

/** Unescapes JS/JSON unicode escapes and HTML entities before any address is matched. */
export function normalizeScraped(text: string): string {
  return decodeEntities(text
    .replace(/\\u00([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))));
}

/** Strips `u003e`, `__`, quotes and other scrape garbage from an address. */
export function cleanEmailAddress(value: string): string {
  const raw = (value ?? "").trim().toLowerCase().replace(/^mailto:/i, "").replace(/^["'\s]+|["'\s]+$/g, "").split(/[?\s<>"']/)[0] ?? "";
  const at = raw.indexOf("@");
  if (at < 1) return "";
  const local = raw.slice(0, at).replace(/^(?:\\u[0-9a-f]{4}|\\x[0-9a-f]{2}|u003e|u003c|3e|20|&gt;|&lt;|>|"|'|_|\\\\)+/i, "").replace(/[>"']+$/, "");
  const domain = raw.slice(at + 1).replace(/[),;.:]+$/, "");
  return `${local}@${domain}`;
}

/** One validated, annotated contact. Junk aliases and asset names are refused. */
export function contact(email: string, via: NonNullable<Via>, evidenceSource: string, sourceUrl: string, foundAt: string, confidence: number): PublicContact | null {
  const clean = cleanEmailAddress(email);
  if (!EMAIL.test(clean) || EXCLUDED.test(clean.split("@")[0] ?? "") || ASSET.test(clean)) return null;
  if (NOISE_DOMAINS.has(clean.split("@")[1] ?? "")) return null;
  if (isHardBlocked(clean, clean.split("@")[1])) return null;
  return PublicContact.parse({ email: clean, roleKind: roleKindFor(clean), sourceUrl, foundAt, discoveredVia: via, evidenceSource, confidence });
}

/** Company-website layers keep only addresses on the verified domain; hiring posts may use freemail. */
export function filterContactsForDomain(contacts: PublicContact[], targetDomain: string, allowFreemail = false): PublicContact[] {
  const domain = targetDomain.toLowerCase();
  return contacts.filter((c) => {
    const host = c.email.split("@")[1]?.toLowerCase() ?? "";
    if (NOISE_DOMAINS.has(host)) return false;
    if (allowFreemail && FREEMAIL.has(host)) return true;
    return host === domain || host.endsWith(`.${domain}`);
  });
}

/** Decodes numeric and named HTML entities plus percent escapes used in mailto links. */
export function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&commat;/gi, "@").replace(/&dot;/gi, ".")
    .replace(/&amp;/gi, "&").replace(/&#39;|&apos;/gi, "'").replace(/&quot;/gi, '"')
    .replace(/%40/gi, "@").replace(/%2e/gi, ".").replace(/%2b/gi, "+").replace(/%20/g, " ");
}

/** Cloudflare obfuscation: the first hex byte is the XOR key for all following bytes. */
export function decodeCfEmail(hex: string): string | null {
  if (!/^[0-9a-f]{4,}$/i.test(hex) || hex.length % 2 !== 0) return null;
  const bytes = hex.match(/../g)?.map((b) => parseInt(b, 16)) ?? [];
  const key = bytes[0];
  if (key === undefined) return null;
  const decoded = bytes.slice(1).map((b) => String.fromCharCode(b ^ key)).join("");
  return decodeEntities(decoded).replace(/^mailto:/i, "").split(/[?\s<>"']/)[0] ?? null;
}

export function decodeCfEmails(html: string, sourceUrl: string, foundAt: string): PublicContact[] {
  const out: PublicContact[] = [];
  const seen = new Set<string>();
  const patterns = [/data-cfemail=["']([0-9a-f]+)["']/gi, /email-protection#([0-9a-f]+)/gi];
  for (const re of patterns) {
    for (const m of html.matchAll(re)) {
      const hex = m[1];
      if (!hex) continue;
      const email = decodeCfEmail(hex);
      const c = email ? contact(email, "cloudflare_cfemail", `cfemail:${hex.slice(0, 8)}`, sourceUrl, foundAt, 0.85) : null;
      if (c && !seen.has(c.email)) { seen.add(c.email); out.push(c); }
    }
  }
  return out;
}

/** Recursively walks a parsed JSON-LD value, taking every Schema.org email string. */
export function jsonLdEmails(value: unknown): string[] {
  const out: string[] = [];
  const walk = (node: unknown, depth: number): void => {
    if (depth > 12 || node === null) return;
    if (typeof node === "string") {
      if (EMAIL.test(node.trim().toLowerCase())) out.push(node.trim().toLowerCase());
      return;
    }
    if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return; }
    if (typeof node !== "object") return;
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      if (key.toLowerCase() === "email" && typeof child === "string") out.push(child.trim().toLowerCase());
      else walk(child, depth + 1);
    }
  };
  walk(value, 0);
  return [...new Set(out)];
}

export function extractJsonLdEmails(html: string, sourceUrl: string, foundAt: string): PublicContact[] {
  const out: PublicContact[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let parsed: unknown;
    try { parsed = JSON.parse(m[1] ?? ""); } catch { continue; }
    for (const email of jsonLdEmails(parsed)) {
      const c = contact(email, "json_ld", "ld+json:email", sourceUrl, foundAt, 0.9);
      if (c && !seen.has(c.email)) { seen.add(c.email); out.push(c); }
    }
  }
  return out;
}

/** `[at]` / `(at)` / ` dot ` text obfuscation and percent-encoded mailto hrefs. */
export function decodeObfuscatedText(html: string, sourceUrl: string, foundAt: string): PublicContact[] {
  const out: PublicContact[] = [];
  const seen = new Set<string>();
  const text = normalizeScraped(html);
  const add = (email: string, evidence: string): void => {
    const c = contact(email, "obfuscated_text", evidence, sourceUrl, foundAt, 0.7);
    if (c && !seen.has(c.email)) { seen.add(c.email); out.push(c); }
  };
  for (const m of text.matchAll(/([\w.+-]+)\s*(?:\[at\]|\(at\)|\{at\}| at )\s*([\w-]+)\s*(?:\[dot\]|\(dot\)|\{dot\}| dot )\s*([A-Za-z]{2,}(?:\.[\w-]+)?)/gi)) {
    add(`${m[1]}@${m[2]}.${m[3]}`, "text:[at]/[dot]");
  }
  for (const m of html.matchAll(/href=["']mailto(?:%3A|:)([^"']+)["']/gi)) {
    for (const found of normalizeScraped(m[1] ?? "").match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g) ?? []) add(found, "mailto:encoded");
  }
  return out;
}

/** Next.js hydration and inline JSON payloads that hide hiring emails outside visible HTML. */
export function extractHydrationEmails(html: string, sourceUrl: string, foundAt: string): PublicContact[] {
  const out: PublicContact[] = [];
  const seen = new Set<string>();
  const blocks = [
    ...[...html.matchAll(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1] ?? ""),
    ...[...html.matchAll(/<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1] ?? ""),
  ];
  for (const block of blocks) {
    let parsed: unknown;
    try { parsed = JSON.parse(block); } catch { continue; }
    for (const email of jsonLdEmails(parsed)) {
      const c = contact(email, "json_ld", "hydration:json", sourceUrl, foundAt, 0.85);
      if (c && !seen.has(c.email)) { seen.add(c.email); out.push(c); }
    }
  }
  return out;
}

/** All zero-cost deep layers for one already-fetched page. */
export function extractDeepEmails(html: string, sourceUrl: string, foundAt: string): PublicContact[] {
  const out: PublicContact[] = [];
  const seen = new Set<string>();
  for (const c of [
    ...decodeCfEmails(html, sourceUrl, foundAt),
    ...extractJsonLdEmails(html, sourceUrl, foundAt),
    ...extractHydrationEmails(html, sourceUrl, foundAt),
    ...decodeObfuscatedText(html, sourceUrl, foundAt),
  ]) {
    if (seen.has(c.email)) continue;
    seen.add(c.email);
    out.push(c);
  }
  return out;
}

/** Public sitemap URLs limited to pages that could name a hiring contact. */
export function extractSitemapUrls(xml: string, cap = 10): string[] {
  const relevant = /career|job|team|about|contact|hire|people/i;
  const urls = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decodeEntities(m[1] ?? "").trim());
  return [...new Set(urls.filter((u) => /^https?:\/\//i.test(u) && relevant.test(u)))].slice(0, Math.max(0, cap));
}

/** Only a genuine hiring/founder address from a decision maker counts for the waterfall stop rule. */
export const isDecisionMaker = (c: PublicContact): boolean => c.roleKind !== "general";
