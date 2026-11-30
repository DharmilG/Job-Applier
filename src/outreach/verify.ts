/** Deliverability and cooldown checks before any outreach email. No external packages. */
import { existsSync, readFileSync } from "node:fs";
import { resolveMx as dnsResolveMx } from "node:dns/promises";
import { z } from "zod";
import { OUTREACH, PATHS } from "../config.js";
import { withStore, writeAtomic } from "../util/store.js";
import { isHardBlocked } from "./recipientGuard.js";
import type { OutreachEntry } from "../sources/xSchema.js";

export type MxResolver = (domain: string) => Promise<{ exchange: string; priority: number }[]>;
const BLOCKED_LOCAL = /^(noreply|no-reply|donotreply|mailer-daemon|support|privacy|legal|billing|admin|team|hello|contact|info)\b/i;
const DISPOSABLE = /(mailinator|tempmail|10minutemail|guerrillamail|throwaway|disposable|yopmail)/i;
const EMAIL = /^[\w.+-]+@([\w-]+\.)+[A-Za-z]{2,}$/;
const MxCache = z.record(z.string(), z.object({ status: z.enum(["valid", "invalid"]), checkedAt: z.string() }));

function loadCache(file: string): z.infer<typeof MxCache> {
  if (!existsSync(file)) return {};
  try { return MxCache.parse(JSON.parse(readFileSync(file, "utf8"))); }
  catch { return {}; }
}

/** Live MX lookup through an injectable resolver, cached for 24 hours outside git. */
export async function checkMx(domain: string, opts: { resolver?: MxResolver; now?: Date; cacheFile?: string } = {}): Promise<"valid" | "invalid"> {
  const now = opts.now ?? new Date();
  const file = opts.cacheFile ?? PATHS.mxCache;
  const cache = loadCache(file);
  const hit = cache[domain.toLowerCase()];
  if (hit && now.getTime() - Date.parse(hit.checkedAt) < OUTREACH.mxCacheMs) return hit.status;
  const resolver = opts.resolver ?? ((name: string) => dnsResolveMx(name));
  let status: "valid" | "invalid" = "invalid";
  try {
    const records = await resolver(domain);
    status = records.length > 0 ? "valid" : "invalid";
  } catch {
    status = "invalid";
  }
  withStore(() => {
    const next = loadCache(file);
    next[domain.toLowerCase()] = { status, checkedAt: now.toISOString() };
    writeAtomic(file, JSON.stringify(next, null, 2));
  });
  return status;
}

export type Verification = { ok: boolean; reason?: string; email?: string; domain?: string; mxStatus: "valid" | "invalid" | "unchecked" };

const CONTACT_PRIORITY: Record<string, number> = { founder: 0, hiring: 1, hr: 2, engineering: 3, general: 4 };

/** Top-level recipient first, then public contacts from founder → hiring → HR → engineering → general. */
export function recipientCandidates(entry: OutreachEntry): string[] {
  const ranked = [...entry.contacts].sort((a, b) => (CONTACT_PRIORITY[a.roleKind] ?? 5) - (CONTACT_PRIORITY[b.roleKind] ?? 5));
  return [...new Set([entry.email ?? "", ...ranked.map((c) => c.email ?? "")].map((e) => e.trim().toLowerCase()).filter(Boolean))];
}

/** A copy of the entry with a specific recipient, for verification and delivery. */
export function withRecipient(entry: OutreachEntry, email: string): OutreachEntry {
  return { ...entry, email };
}

/** Syntax, alias, MX, never-twice and 14-day company cooldown in one pure check. */
export async function verifyOutreachTarget(
  entry: OutreachEntry,
  allEntries: OutreachEntry[],
  opts: { resolver?: MxResolver; now?: Date; cacheFile?: string } = {},
): Promise<Verification> {
  const now = opts.now ?? new Date();
  const email = (entry.email ?? "").trim().toLowerCase();
  if (!EMAIL.test(email)) return { ok: false, reason: "invalid_email", mxStatus: "unchecked" };
  const [local, domain] = email.split("@") as [string, string];
  if (BLOCKED_LOCAL.test(local) || DISPOSABLE.test(domain) || isHardBlocked(email, domain)) return { ok: false, reason: "blocked_recipient", email, domain, mxStatus: "unchecked" };

  const others = allEntries.filter((e) => e.id !== entry.id);
  if (others.some((e) => (e.email ?? "").toLowerCase() === email && (e.followUpCount > 0 || ["emailed", "replied", "interview"].includes(e.status)))) {
    return { ok: false, reason: "already_contacted_recipient", email, domain, mxStatus: entry.mxStatus ?? "unchecked" };
  }
  const fourteenDays = 14 * 86_400_000;
  if (others.some((e) => {
    const otherDomain = (e.email ?? e.domain ?? "").split("@").pop()?.toLowerCase();
    return otherDomain === domain && e.lastContactedAt && now.getTime() - Date.parse(e.lastContactedAt) < fourteenDays;
  })) {
    return { ok: false, reason: "company_cooldown_active", email, domain, mxStatus: entry.mxStatus ?? "unchecked" };
  }

  const mxStatus = await checkMx(domain, { ...opts, now });
  if (mxStatus !== "valid") return { ok: false, reason: "mx_invalid", email, domain, mxStatus };
  return { ok: true, email, domain, mxStatus };
}
