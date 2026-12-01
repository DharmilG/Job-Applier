/** Zod contracts for the assisted X handoff. No payload is trusted before it is parsed. */
import { z } from "zod";

export const CapturedTweet = z.object({
  tweetUrl: z.string().min(1),
  tweetId: z.string().min(1),
  authorHandle: z.string().min(1),
  authorName: z.string().optional(),
  postedAt: z.string().optional(),
  text: z.string().default(""),
  /** Expanded destinations copied from the logged-in X page by @opencode/browse. */
  expandedUrls: z.array(z.string()).default([]),
  sourceKind: z.enum(["bookmark", "search", "list", "watchlist"]),
  extractedEmail: z.string().optional(),
  dmRequested: z.boolean().optional(),
  company: z.string().optional(),
  /**
   * The author's own replies, which is where aggregator accounts put the apply links. Expanded
   * destinations come from the logged-in X page, so a link only appears once it is followed.
   */
  authorReplies: z.array(z.object({
    tweetId: z.string().min(1),
    text: z.string().default(""),
    expandedUrls: z.array(z.string()).default([]),
  })).default([]),
});
export type CapturedTweet = z.infer<typeof CapturedTweet>;
export type AuthorReply = z.infer<typeof CapturedTweet>["authorReplies"][number];

export const XImportFile = z.object({ version: z.literal(1).default(1), tweets: z.array(CapturedTweet).default([]) });
export type XImportFile = z.infer<typeof XImportFile>;

export const WatchAccount = z.object({
  handle: z.string().min(1),
  discoveredAt: z.string(),
  lastCheckedAt: z.string().nullable().default(null),
  lastSeenTweetId: z.string().optional(),
  hitCount: z.number().int().nonnegative().default(0),
  followed: z.boolean().optional(),
  /**
   * A job account watched on purpose, so the aggregator blocklist never applies to it. The
   * person adds this; the tool never decides that an account is a curated source by itself.
   */
  curated_job_source: z.boolean().default(false),
});
export const XWatchlistFile = z.object({ version: z.literal(1).default(1), accounts: z.array(WatchAccount).default([]) });
export type XWatchlistFile = z.infer<typeof XWatchlistFile>;

export const OUTREACH_STATUSES = ["new", "emailed", "dmed", "replied", "interview", "ignored", "bounced"] as const;

export const ROLE_KINDS = ["founder", "hr", "hiring", "engineering", "general"] as const;
export const DISCOVERY_VIA = ["html", "cloudflare_cfemail", "json_ld", "obfuscated_text", "github_public", "serper_domain_dork", "sitemap_subdomain", "hunter_api", "snov_api"] as const;
export const PublicContact = z.object({
  email: z.string().email(),
  roleKind: z.enum(ROLE_KINDS),
  name: z.string().optional(),
  sourceUrl: z.string(),
  foundAt: z.string(),
  /** The exact layer and evidence that produced this address; never a synthesized guess. */
  discoveredVia: z.enum(DISCOVERY_VIA).optional(),
  evidenceSource: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
  mxStatus: z.enum(["valid", "invalid", "unchecked"]).optional(),
});
export type PublicContact = z.infer<typeof PublicContact>;

export const PublicPerson = z.object({
  name: z.string().min(1),
  title: z.string().optional(),
  roleKind: z.enum(["founder", "hr", "engineering", "other"]),
  profileUrl: z.string().url(),
  platform: z.enum(["linkedin", "github", "x", "website"]),
  sourceUrl: z.string(),
});
export type PublicPerson = z.infer<typeof PublicPerson>;

export const ResearchBrief = z.object({
  companySummary: z.string().max(2000).default(""),
  productNotes: z.string().max(2000).default(""),
  stackHints: z.string().max(1000).default(""),
  hiringNotes: z.string().max(1000).default(""),
  sources: z.array(z.string().max(2000)).max(20).default([]),
  fetchedAt: z.string(),
});
export type ResearchBrief = z.infer<typeof ResearchBrief>;

export const DELIVERY_TIERS = ["tier1_manual", "tier2_draft", "tier3_send"] as const;
export const EmailDraft = z.object({
  subject: z.string().min(1).max(300),
  body: z.string().min(1).max(5000),
  kind: z.enum(["initial", "followup"]),
  createdAt: z.string(),
  approved: z.boolean().default(false),
  templateUsed: z.string().optional(),
  writerUsed: z.string().optional(),
  selectedProject: z.string().optional(),
  dmDraft: z.string().optional(),
  commentDraft: z.string().optional(),
});
export type EmailDraft = z.infer<typeof EmailDraft>;

export const DraftEval = z.object({
  /** True only when every one of the nine checks passes, so it gates auto-send. */
  passed: z.boolean(),
  /** True only when the eight deterministic checks pass; this is what gates a manual Tier-2 draft. */
  deterministicPassed: z.boolean().default(false),
  /** Kev-4B quality verdict, kept separate from the deterministic gates. */
  kevPassed: z.boolean().default(true),
  /** Why the Kev-4B quality layer fell short, kept apart from the deterministic reasons. */
  kevReasons: z.array(z.string()).default([]),
  reasons: z.array(z.string()).default([]),
  scores: z.record(z.string(), z.number()).default({}),
  evaluatedAt: z.string(),
});
export type DraftEval = z.infer<typeof DraftEval>;

export const FollowUpRecord = z.object({
  sentAt: z.string(),
  subject: z.string(),
  deliveryTier: z.enum(DELIVERY_TIERS),
  messageId: z.string().optional(),
  threadId: z.string().optional(),
  rfcMessageId: z.string().optional(),
  templateUsed: z.string().optional(),
  writerUsed: z.string().optional(),
});
export type FollowUpRecord = z.infer<typeof FollowUpRecord>;

export const FundingInfo = z.object({
  stage: z.enum(["pre_seed", "seed", "series_a", "series_b", "bootstrapped"]),
  amount: z.string().max(80).optional(),
  announcedAt: z.string().max(40).optional(),
  investors: z.array(z.string().max(120)).max(20).default([]),
  articleUrl: z.string(),
  source: z.string(),
});
export type FundingInfo = z.infer<typeof FundingInfo>;

export const OutreachEntry = z.object({
  id: z.string().min(1),
  tweetUrl: z.string().min(1),
  founderHandle: z.string().min(1),
  company: z.string().optional(),
  domain: z.string().optional(),
  sourceKind: z.enum(["x", "company_seed", "manual_domain", "dork_post", "funded_radar", "local_company", "email_hiring", "gullyhire"]).default("x"),
  funding: FundingInfo.optional(),
  mxStatus: z.enum(["valid", "invalid", "unchecked"]).optional(),
  mxCheckedAt: z.string().optional(),
  draftEval: DraftEval.optional(),
  rfcMessageId: z.string().optional(),
  email: z.string().optional(),
  dmMethod: z.string().optional(),
  contacts: z.array(PublicContact).default([]),
  people: z.array(PublicPerson).default([]),
  atsLinks: z.array(z.string()).default([]),
  researchBrief: ResearchBrief.optional(),
  /** Public tech stack, ordered by confidence: JD text, GitHub repo languages, careers keywords. */
  techStack: z.array(z.string().max(40)).max(12).optional(),
  /** One on-demand web research, cached so a lead is never researched twice. */
  research: z.record(z.string(), z.unknown()).optional(),
  resumeVariant: z.enum(["default", "go"]).default("default"),
  draft: EmailDraft.optional(),
  followUps: z.array(FollowUpRecord).default([]),
  followUpCount: z.number().int().nonnegative().default(0),
  lastContactedAt: z.string().optional(),
  threadId: z.string().optional(),
  draftId: z.string().optional(),
  sendStatus: z.enum(["none", "drafted", "sent", "failed"]).default("none"),
  roleSummary: z.string().default(""),
  score: z.number().min(0).max(1).optional(),
  status: z.enum(OUTREACH_STATUSES).default("new"),
  discoveredAt: z.string(),
  updatedAt: z.string(),
  replyAt: z.string().optional(),
  replyKind: z.string().optional(),
  replySnippet: z.string().optional(),
  replyMessageId: z.string().optional(),
});
export type OutreachEntry = z.infer<typeof OutreachEntry>;

export const XOutreachFile = z.object({ version: z.literal(1).default(1), entries: z.array(OutreachEntry).default([]) });
export type XOutreachFile = z.infer<typeof XOutreachFile>;
