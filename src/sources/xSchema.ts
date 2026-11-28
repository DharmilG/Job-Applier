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
});
export type CapturedTweet = z.infer<typeof CapturedTweet>;

export const XImportFile = z.object({ version: z.literal(1).default(1), tweets: z.array(CapturedTweet).default([]) });
export type XImportFile = z.infer<typeof XImportFile>;

export const WatchAccount = z.object({
  handle: z.string().min(1),
  discoveredAt: z.string(),
  lastCheckedAt: z.string().nullable().default(null),
  lastSeenTweetId: z.string().optional(),
  hitCount: z.number().int().nonnegative().default(0),
  followed: z.boolean().optional(),
});
export const XWatchlistFile = z.object({ version: z.literal(1).default(1), accounts: z.array(WatchAccount).default([]) });
export type XWatchlistFile = z.infer<typeof XWatchlistFile>;

export const OUTREACH_STATUSES = ["new", "emailed", "dmed", "replied", "interview", "ignored"] as const;
export const OutreachEntry = z.object({
  id: z.string().min(1),
  tweetUrl: z.string().min(1),
  founderHandle: z.string().min(1),
  company: z.string().optional(),
  email: z.string().optional(),
  dmMethod: z.string().optional(),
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
