/**
 * Optional free-tier email APIs. Nothing is called unless a key is configured in .env, and only
 * after the zero-cost layers found no decision-maker address. Keys are registered as secrets and
 * never placed in a stored URL, evidence value, or log.
 */
import { z } from "zod";
import { getJson as httpGetJson } from "../util/http.js";
import { registerSecret } from "../util/redact.js";
import { contact } from "./deepContacts.js";
import { PublicContact } from "../sources/xSchema.js";

export type ApiDeps = {
  getJson?: (url: string, headers: Record<string, string>) => Promise<unknown>;
  hunterKey?: string;
  snovKey?: string;
  now?: () => Date;
};

const HunterReply = z.object({
  data: z.object({
    emails: z.array(z.object({
      value: z.string().email(),
      confidence: z.number().optional(),
      sources: z.array(z.object({ url: z.string() })).optional(),
    })).default([]),
  }),
});
const SnovReply = z.object({
  emails: z.array(z.object({ email: z.string().email(), confidence: z.number().optional() })).optional(),
  data: z.array(z.object({ email: z.string().email(), confidence: z.number().optional() })).optional(),
});

/** The key is part of the request URL but never of any stored evidence. */
export function hunterQueryUrl(domain: string, key: string): string {
  return `https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(domain)}&api_key=${encodeURIComponent(key)}`;
}

export function snovQueryUrl(domain: string, key: string): string {
  return `https://api.snov.io/v1/get-domain-emails?domain=${encodeURIComponent(domain)}&access_token=${encodeURIComponent(key)}`;
}

export async function hunterEmails(domain: string, deps: ApiDeps = {}): Promise<PublicContact[]> {
  const key = deps.hunterKey ?? process.env.HUNTER_API_KEY?.trim();
  if (!key) return [];
  registerSecret(key);
  const now = deps.now ?? (() => new Date());
  const foundAt = now().toISOString();
  const getJson = deps.getJson ?? ((url: string) => httpGetJson(url, { cacheMs: 0 }));
  try {
    const parsed = HunterReply.parse(await getJson(hunterQueryUrl(domain, key), {}));
    const out: PublicContact[] = [];
    const seen = new Set<string>();
    for (const item of parsed.data.emails) {
      const sourceUrl = item.sources?.[0]?.url ?? `https://${domain}`;
      const c = contact(item.value, "hunter_api", "hunter:domain-search", sourceUrl, foundAt, Math.min(1, (item.confidence ?? 70) / 100));
      if (c && !seen.has(c.email)) { seen.add(c.email); out.push(c); }
    }
    return out;
  } catch {
    return [];
  }
}

export async function snovEmails(domain: string, deps: ApiDeps = {}): Promise<PublicContact[]> {
  const key = deps.snovKey ?? process.env.SNOV_API_KEY?.trim();
  if (!key) return [];
  registerSecret(key);
  const now = deps.now ?? (() => new Date());
  const foundAt = now().toISOString();
  const getJson = deps.getJson ?? ((url: string) => httpGetJson(url, { cacheMs: 0 }));
  try {
    const parsed = SnovReply.parse(await getJson(snovQueryUrl(domain, key), {}));
    const out: PublicContact[] = [];
    const seen = new Set<string>();
    for (const item of [...(parsed.emails ?? []), ...(parsed.data ?? [])]) {
      const c = contact(item.email, "snov_api", "snov:get-domain-emails", `https://${domain}`, foundAt, Math.min(1, (item.confidence ?? 70) / 100));
      if (c && !seen.has(c.email)) { seen.add(c.email); out.push(c); }
    }
    return out;
  } catch {
    return [];
  }
}
