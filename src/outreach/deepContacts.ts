/**
 * Zero-cost decoders for public, hidden email addresses. Every decoder returns an address with the
 * exact evidence that produced it. Nothing here invents firstname@domain guesses.
 */
import { z } from "zod";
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

/** One validated, annotated contact. Junk aliases and asset names are refused. */
export function contact(email: string, via: NonNullable<Via>, evidenceSource: string, sourceUrl: string, foundAt: string, confidence: number): PublicContact | null {
  const clean = email.trim().toLowerCase().replace(/^mailto:/i, "").split("?")[0] ?? "";
  if (!EMAIL.test(clean) || EXCLUDED.test(clean.split("@")[0] ?? "") || ASSET.test(clean)) return null;
  return PublicContact.parse({ email: clean, roleKind: roleKindFor(clean), sourceUrl, foundAt, discoveredVia: via, evidenceSource, confidence });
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
  const text = decodeEntities(html);
  const add = (email: string, evidence: string): void => {
    const c = contact(email, "obfuscated_text", evidence, sourceUrl, foundAt, 0.7);
    if (c && !seen.has(c.email)) { seen.add(c.email); out.push(c); }
  };
  for (const m of text.matchAll(/([\w.+-]+)\s*(?:\[at\]|\(at\)|\{at\}| at )\s*([\w-]+)\s*(?:\[dot\]|\(dot\)|\{dot\}| dot )\s*([A-Za-z]{2,}(?:\.[\w-]+)?)/gi)) {
    add(`${m[1]}@${m[2]}.${m[3]}`, "text:[at]/[dot]");
  }
  for (const m of html.matchAll(/href=["']mailto(?:%3A|:)([^"']+)["']/gi)) {
    for (const found of decodeEntities(m[1] ?? "").match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g) ?? []) add(found, "mailto:encoded");
  }
  return out;
}

/** All zero-cost deep layers for one already-fetched page. */
export function extractDeepEmails(html: string, sourceUrl: string, foundAt: string): PublicContact[] {
  const out: PublicContact[] = [];
  const seen = new Set<string>();
  for (const c of [...decodeCfEmails(html, sourceUrl, foundAt), ...extractJsonLdEmails(html, sourceUrl, foundAt), ...decodeObfuscatedText(html, sourceUrl, foundAt)]) {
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
