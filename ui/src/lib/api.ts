/** The dashboard's own JSON API. Every shape here mirrors a server response; nothing is hardcoded. */

/** The shipped OpenCode cascade, mirroring src/config.ts. The server sends the live list. */
export const OPENCODE_MODELS_DEFAULT = [
  "opencode/beam-free",
  "opencode/deepseek-v4.1-flash-free",
  "nvidia/stepfun-ai/step-5-preview",
  "opencode/hy4-flash-free",
];

export type EngineJob = { id: string; command: string; state: "running" | "done" | "failed"; startedAt: string; endedAt?: string; result?: unknown; error?: string };
export type Preset = { perWindow: number; windowMs: number; perBoardPerDay: number; perEmployerPerDay: number; perEmployerWindowDays: number; warning: string };
export type Mode = "manual" | "auto" | "hands_free";
export type Pace = "careful" | "steady" | "fast";

export type SearchStatus = { provider: "serper" | "tavily" | "searxng"; configured: boolean; usedToday: number; dailyCap: number };
export type FundedStatus = { includeBootstrapped: boolean; feeds: string[] };

export type EngineStatus = {
  decisionServer: { reachable: boolean; endpoint: string };
  writer: string;
  gpu: { bothLocal: boolean };
  pace: Pace | null;
  preset: Preset | null;
  today: { sent: number; limit: number };
  run: { command?: string } | null;
  jobs: EngineJob[];
  search: SearchStatus;
  funded: FundedStatus;
  discoverMeta: Record<string, { lastRunAt: string; queued: number; companiesAdded: number; outreachAdded: number; queriesUsed: number }>;
};

export type CandidateProfile = {
  name: { first: string; last: string; preferred?: string };
  email: string;
  phone: { national: string; countryCode: string };
  address: Record<string, string>;
  links: Record<string, string | undefined>;
  education: Record<string, unknown>[];
  experience: Record<string, unknown>[];
  projects: { name: string; link?: string }[];
  skills: { languages: string[]; frameworks: string[]; tools: string[] };
  spokenLanguages: unknown[];
  workAuthorization: { statement: string; authorizedCountries: string[]; requiresSponsorshipElsewhere: boolean; citizenships: string[] };
  demographics: Record<string, string>;
  preferences: { preferredLocations: string[]; roleTypes?: string[]; remote: string; earliestStart?: string; availability?: string };
  resume: { path: string; filename: string };
  resumeVariants?: { go?: { path: string; filename: string; enabled: boolean } };
  career?: {
    currentlyEmployed?: boolean; currentCompany?: string; currentCtc?: string; expectedCtc?: string;
    expectedCtcRange?: string; expectedStipend?: string; noticePeriod?: string; yearsOfExperience?: string;
    fullTimeYearsOfExperience?: string; headline?: string;
  };
  summary: string;
  facts: string[];
  answers: { question: string; answer: string }[];
};

export type Policy = {
  version?: number;
  target?: number;
  mode?: Mode;
  pace?: Pace;
  outreachSendEnabled?: boolean;
  outreachAutoSend?: boolean;
  outreachDailyCap?: number;
  outreachGapMs?: number[];
  outreachMaxBouncesPerDay?: number;
  writerChain?: string[];
  writerProviders?: Record<string, boolean>;
  writerModels?: Record<string, string>;
  opencodeModels?: string[];
  opencodeDisabled?: string[];
  followupWaitBusinessDays?: number;
  maxFollowUps?: number;
  [key: string]: unknown;
};

export type PlaybookConversion = { delivered: number; replies: number; positive: number; outcome: number; replyRate: number; positiveReplyRate: number; outcomeRate: number };
export type WriterProviderStatus = { id: string; installed: boolean; enabled: boolean; model: string; coolingDown: boolean; lastError?: string };

export type Targets = { version?: number; boards: { ats: string; slug: string; company: string; region: string }[]; ycSlugs: string[] };
export type ProfileData = { profile: CandidateProfile; bank: Record<string, string>; voice: string; policy: Policy | null; targets: Targets };

export type ReportRow = {
  job_id: string; company: string; role: string; job_link: string; ats: string; source: string;
  location: string; fit_score: string; status: string; status_key: string; applied_on: string;
  notes: string; response: string; what_they_do: string; why_fit: string; takehome_link: string;
};
export type Totals = { applied: number; appliedToday: number; unconfirmed: number; waitingForYou: number; leftForYou: number; queued: number; skipped: number; considered: number };
export type ReportData = {
  rows: ReportRow[];
  totals: Totals;
  byStatus: Record<string, number>;
  byBoard: Record<string, number>;
  byDay: { day: string; applied: number }[];
  outreach: OutreachView[];
  byHand: ByHandView[];
  generatedAt: string;
  run: unknown;
};
export type ByHandView = { id: string; company: string; role: string; link: string; reason: string; source: string; fit: string; status: string };

export type FundingView = { stage: string; amount?: string; announcedAt?: string; investors: string[]; articleUrl: string; source: string };
export type FeedbackVerdict = "correct" | "wrong_geo" | "too_senior" | "wrong_stack" | "wrong_field";
export type Analytics = {
  runs: { at: string; collected: number; preFiltered: number; geoDropped: number; rated: number; queued: number; jevCalls: number }[];
  feedback: { id: string; verdict: FeedbackVerdict; at: string }[];
  latency: { p50: number; p95: number; max: number; samples: number };
  cacheHitRate: number;
  xPrecision: { total: number; humans: number };
  outreach: {
    mxPassRate: number;
    evalPassRate: number;
    topRejections: { reason: string; count: number }[];
    bySource: Record<string, { total: number; replies: number; bounced: number; replyRate: number; bounceRate: number }>;
    playbook: {
      delivered: number;
      byTemplate: Record<string, PlaybookConversion>;
      bySource: Record<string, PlaybookConversion>;
    };
  };
  emailEval: {
    at: string; companies: number; domainCoverage: number; directPersonRate: number;
    recall: number; precision: number; layerLift: Record<string, number>;
    badInboxRejections: number; sendableRate: number; autoSendEligibleRate: number;
    details: { domain: string; found: number; expected: number; missed: string[]; falsePositives: string[] }[];
  } | null;
  gpu: { tempC: number | null; vramUsedMiB: number | null; vramTotalMiB: number | null; utilPct: number | null; sampledAt: string };
  draftEval: {
    at: string; evaluated: number; manualDraftReady: number; autoSendReady: number; passRate: Record<string, number>; overallReadyRate: number;
    details: { id: string; checks: Record<string, boolean>; failures: string[] }[];
  } | null;
  /** The per-model writer benchmark from `npx jev eval --writers`. */
  writerEval: {
    at: string; models: WriterBenchmark[]; samples: { id: string; company: string; drafts: { model: string; subject: string; body: string; evalTag: string }[] }[];
  } | null;
};

export type WriterBenchmark = {
  model: string;
  provider: string;
  drafts: number;
  passRate: number;
  autoSendReady: number;
  avgPersonalization: number;
  avgStack: number;
  avgSpam: number;
  avgProfessional: number;
  p50LatencyMs: number;
  research?: { companyFound: boolean; recipientNameFound: boolean; techStackFound: boolean; citedUrls: number; latencyMs: number };
};

export type OutreachView = {
  id: string; tweetUrl: string; founderHandle: string; company: string; domain: string; sourceKind: string;
  email: string; dmMethod: string;
  contacts: {
    email: string; roleKind: string; sourceUrl: string;
    discoveredVia?: string; evidenceSource?: string; confidence?: number; mxStatus?: string;
  }[];
  people: { name: string; title: string; profileUrl: string; platform: string; roleKind: string }[];
  atsLinks: string[];
  researchBrief: string; resumeVariant: string; draftSubject: string; draftBody: string; draftApproved: boolean;
  sendStatus: string; followUpCount: number; lastContactedAt: string; threadId: string;
  mxStatus: string; mxCheckedAt: string;
  draftEval: { passed: boolean; deterministicPassed: boolean; kevPassed: boolean; kevReasons: string[]; reasons: string[]; scores: Record<string, number>; evaluatedAt: string } | null;
  templateUsed: string; writerUsed: string; playbookGate: string;
  rfcMessageId: string;
  funding: FundingView | null;
  followUps: { sentAt: string; subject: string; deliveryTier: string; messageId?: string; threadId?: string }[];
  roleSummary: string; score: number; status: string; replyKind: string; replySnippet: string; updatedAt: string;
};

export type QueueView = {
  id: string; company: string; title: string; url: string; ats: string; location: string;
  status: string; statusReason: string; fit: number | null; matchBand: string; approved: boolean;
  updatedAt: string; appliedAt: string; answers: { question: string; answer: string }[];
  fields: { label: string; shown: string; note: string; action: string; required: boolean }[];
  leftBlank: string[]; missingRequired: string[]; ready: boolean; resumeVariant: string;
};

export type Question = { question: string; kind: "ask" | "profile" | "sign"; options: string[]; canRemember: boolean; note: string };
export type Needs = {
  waiting: { id: string; company: string; title: string; todo: string; reason: string; mail: string | null; open: boolean }[];
  questions: { id: string; company: string; title: string; link: string; reason: string; items: Question[]; open: boolean }[];
  unconfirmed: { id: string; company: string; title: string; link: string }[];
  mail: { id: string; from: string; subject: string; on: string; kind: string | null; why: string; jobs: { id: string; company: string; title: string }[] }[];
};
export type Answer = { question: string; answer: string; remember?: boolean };

export type CompanyView = { company: string; ats: string; slug: string; region: string; openRoles: number; source: "target" | "discovered" };
export type CompaniesData = { boards: CompanyView[]; ycSlugs: string[] };
export type WatchAccount = { handle: string; discoveredAt: string; lastCheckedAt: string | null; lastSeenTweetId?: string; hitCount: number; followed?: boolean };
export type Watchlist = { version: number; accounts: WatchAccount[] };
export type Automation = {
  policy: Policy | null; policyError: string; defaults: Policy;
  limits: { maxTarget: number; perBoard: number; perEmployerPerDay: number; gapMinutes: number[]; maxMinutes: number };
  schedule: { on: boolean; at: string; next: string | null };
  timezone: string; today: unknown; running: boolean; stopAsked: boolean;
};
export type JobReply = { ok: true; jobId?: string };

const token = () => document.querySelector<HTMLMetaElement>('meta[name="jev-token"]')?.content ?? "";

async function parse<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error((await response.text()).slice(0, 300) || `request failed (${response.status})`);
  return response.json() as Promise<T>;
}

export const api = {
  get: async <T>(path: string): Promise<T> => parse<T>(await fetch(path, { headers: { accept: "application/json" } })),
  post: async <T>(path: string, body: unknown = {}): Promise<T> => parse<T>(await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-jev-token": token() },
    body: JSON.stringify(body),
  })),
};

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
