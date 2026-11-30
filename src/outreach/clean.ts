/** Idempotent hygiene for stored outreach and the X watchlist. No network, no sends. */
import { canonicalUrl } from "../jobs/normalize.js";
import { MEGA_CAP_DOMAINS } from "../config.js";
import { filterContactsForDomain } from "./deepContacts.js";
import { isAggregator } from "../sources/xDiscover.js";
import { loadOutreach, mutateOutreach, mutateWatchlist, saveOutreachCsv } from "../sources/xDiscover.js";
import { profileNameFromUrl } from "./findContacts.js";
import { isHardBlocked, isTrainingInstitute } from "./recipientGuard.js";
import { discardRecordedDraft } from "./delivery.js";
import type { ComposeClient } from "../mail/gmail.js";
import type { SecretStore } from "../accounts/secrets.js";
import type { OutreachEntry } from "../sources/xSchema.js";

export type CleanSummary = {
  before: number;
  after: number;
  duplicatesRemoved: number;
  roundupsRemoved: number;
  slugsFixed: number;
  migrated: number;
  junkEmailsRemoved: number;
  botsRemoved: number;
  garbledRemoved: number;
  megaCapRemoved: number;
  trainingRemoved: number;
  brokenDraftsCleared: number;
  /** Gmail draft ids this pass removed from the record and which should be deleted. */
  discardedDraftIds: string[];
};

const PEDIGREE = /^former\s+\w+\s*|^nov vc\s*|former\s+\w+\s+|nov vc|weekly[- ]funding[- ]roundup|vc inflow dips/i;
const ROUNDUP_URL = /weekly-funding-roundup|funding-roundup/i;
const FREEMAIL_SOURCE = new Set(["email_hiring", "x"]);
const GARBLED_TAIL = /\b(?:to|and|of|for|in|on|with)$/i;

/** Shortest name without editorial prefixes wins. */
function cleanestName(entry: OutreachEntry): string {
  const candidates = [entry.company, entry.founderHandle].filter((v): v is string => !!v && v.trim().length > 0);
  const cleaned = candidates.map((v) => v.replace(/^former\s+\w+\s+/i, "").replace(PEDIGREE, "").trim()).filter(Boolean);
  return (cleaned.sort((a, b) => a.length - b.length)[0] ?? entry.founderHandle).slice(0, 120);
}

function richness(e: OutreachEntry): number {
  return (e.funding ? 4 : 0) + (e.researchBrief ? 3 : 0) + e.contacts.length + e.people.length * 2 + (e.draftEval ? 2 : 0) + (e.draft ? 2 : 0);
}

function isValidPersonUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (!/linkedin\.com$/i.test(u.hostname.replace(/^www\./, ""))) return true;
    const parts = u.pathname.split("/").filter(Boolean);
    const at = parts.findIndex((p) => p === "in" || p === "pub");
    if (at < 0 || !parts[at + 1] || parts[at + 1] !== parts.at(-1)) return false;
    return !!profileNameFromUrl(url);
  } catch {
    return false;
  }
}

/** Dedupes, prunes, migrates and normalises the stored records in one atomic pass. */
export function cleanOutreach(files: { outreach?: string; csv?: string; watchlist?: string } = {}): CleanSummary {
  const before = loadOutreach(files.outreach).entries.length;
  let duplicatesRemoved = 0, roundupsRemoved = 0, slugsFixed = 0, migrated = 0, junkEmailsRemoved = 0, garbledRemoved = 0, megaCapRemoved = 0, trainingRemoved = 0, brokenDraftsCleared = 0, cloudDraftsToDiscard = 0;
  let entries: OutreachEntry[] = [];
  // Draft ids this pass dropped from the record; the caller deletes them from Gmail.
  const discardedDraftIds = new Set<string>();

  mutateOutreach((list) => {
    let out: OutreachEntry[] = [];
    for (const raw of list.entries) {
      const e: OutreachEntry = { ...raw, contacts: [...raw.contacts], people: [...raw.people] };
      const article = e.funding?.articleUrl ? canonicalUrl(e.funding.articleUrl) : canonicalUrl(e.tweetUrl);
      if (PEDIGREE.test(e.company ?? "") || ROUNDUP_URL.test(article) || /^(?:former\s+\w+|nov vc)$/i.test((e.company ?? "").trim())) { roundupsRemoved++; continue; }

      e.company = cleanestName(e);
      if (GARBLED_TAIL.test(e.company.trim())) { garbledRemoved++; continue; }
      if (e.sourceKind === "local_company" && MEGA_CAP_DOMAINS.has((e.domain ?? "").toLowerCase().replace(/^www\./, ""))) { megaCapRemoved++; continue; }
      // A training institute, coaching academy or placement scheme is never a hiring employer.
      if (isTrainingInstitute(e.company, e.roleSummary, e.domain, e.replySnippet, e.founderHandle, e.email, e.tweetUrl)) {
        if (e.draftId) discardedDraftIds.add(e.draftId);
        trainingRemoved++;
        continue;
      }
      // Any previously rendered broken draft is discarded so the lead is drafted again cleanly.
      if (isBrokenDraft(e.draft)) {
        if (e.draftId) discardedDraftIds.add(e.draftId);
        e.draft = undefined;
        delete (e as OutreachEntry & { draftId?: string }).draftId;
        delete (e as OutreachEntry & { threadId?: string }).threadId;
        delete (e as OutreachEntry & { rfcMessageId?: string }).rfcMessageId;
        delete (e as OutreachEntry & { draftEval?: unknown }).draftEval;
        e.sendStatus = "none";
        brokenDraftsCleared++;
        cloudDraftsToDiscard++;
      }
      if (e.id.startsWith("local:") && e.sourceKind !== "local_company") { e.sourceKind = "local_company"; migrated++; }
      else if (e.id.startsWith("email:") && e.sourceKind !== "email_hiring") { e.sourceKind = "email_hiring"; migrated++; }

      const beforePeople = e.people.length;
      e.people = e.people.filter((p) => {
        if (isValidPersonUrl(p.profileUrl)) return true;
        const fixed = p.profileUrl.replace(/\/en$/, "");
        if (isValidPersonUrl(fixed)) { p.profileUrl = fixed; slugsFixed++; return true; }
        slugsFixed++;
        return false;
      });
      if (e.people.length !== beforePeople) slugsFixed++;

      const target = e.domain ?? e.email?.split("@")[1] ?? "";
      if (target) {
        const kept = filterContactsForDomain(e.contacts, target, FREEMAIL_SOURCE.has(e.sourceKind))
          .filter((c) => !isHardBlocked(c.email, target));
        junkEmailsRemoved += e.contacts.length - kept.length;
        e.contacts = kept;
      }
      if (e.email && isHardBlocked(e.email, target)) { junkEmailsRemoved++; e.email = ""; }

      const existing = out.findIndex((x) => {
        const other = x.funding?.articleUrl ? canonicalUrl(x.funding.articleUrl) : canonicalUrl(x.tweetUrl);
        return other === article;
      });
      if (existing < 0) { out.push(e); continue; }
      duplicatesRemoved++;
      const keep = richness(out[existing] as OutreachEntry) >= richness(e) ? (out[existing] as OutreachEntry) : e;
      const merge = keep === e ? (out[existing] as OutreachEntry) : e;
      if (!keep.funding && merge.funding) keep.funding = merge.funding;
      if (!keep.researchBrief && merge.researchBrief) keep.researchBrief = merge.researchBrief;
      if (!keep.email && merge.email) keep.email = merge.email;
      keep.contacts = [...new Map([...keep.contacts, ...merge.contacts].map((c) => [c.email, c])).values()];
      keep.people = [...new Map([...keep.people, ...merge.people].map((p) => [p.profileUrl, p])).values()];
      keep.company = cleanestName(keep);
      out[existing] = keep;
    }
    entries = out;
    list.entries = out;
    return out;
  }, files.outreach);

  let botsRemoved = 0;
  mutateWatchlist((list) => {
    const before = list.accounts.length;
    list.accounts = list.accounts.filter((a) => !isAggregator(a.handle));
    botsRemoved = before - list.accounts.length;
  }, files.watchlist);

  saveOutreachCsv(entries, files.csv);
  return { before, after: entries.length, duplicatesRemoved, roundupsRemoved, slugsFixed, migrated, junkEmailsRemoved, botsRemoved, garbledRemoved, megaCapRemoved, trainingRemoved, brokenDraftsCleared, discardedDraftIds: [...discardedDraftIds] };
}

/**
 * Runs the clean pass and then deletes ONLY the Gmail drafts this pass just dropped from the
 * record. Each id came from `entry.draftId`, written by this tool, so no unrelated draft is
 * ever listed or touched. Best effort: a 404 or a disconnected Gmail is not an error.
 */
export async function cleanOutreachAndDiscardDrafts(
  files: { outreach?: string; csv?: string; watchlist?: string } = {},
  deps: { compose?: ComposeClient | null; store?: SecretStore } = {},
): Promise<CleanSummary> {
  const summary = cleanOutreach(files);
  for (const id of summary.discardedDraftIds) await discardRecordedDraft(id, deps);
  return summary;
}

/** A draft that renders an incomplete blank, a truncation, an em-dash or invented filler is unusable. */
export function isBrokenDraft(draft: OutreachEntry["draft"]): boolean {
  if (!draft) return false;
  const text = `${draft.subject ?? ""} ${draft.body ?? ""}`;
  return (
    /where I\s*\.|\bwith\s*\.|\bfor\s*\.|\s[.,!?]| {2,}/i.test(text)
    || /\.{3}|…/.test(text)
    || /—|–/.test(text)
    || /short demo|available on request/i.test(text)
    || /[{}#]/i.test(text)
    || /as a n? opportunity/i.test(text)
    // A placeholder role phrase and a mangled acronym are the two check-9 failures.
    || /the engineering role opening|about engineering role at|the engineering role opportunity|the engineering role at/i.test(text)
    || /\b(Ai|Ml|Saas|Erp|Api)\b/.test(text)
  );
}
