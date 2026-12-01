/**
 * Single source of every tunable: paths, thresholds, weights, limits.
 * Nothing else in the codebase hardcodes a number that changes behaviour.
 */
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const PATHS = {
  root: ROOT,
  data: path.join(ROOT, "data"),
  profile: path.join(ROOT, "data", "profile.json"),
  profileExample: path.join(ROOT, "data", "profile.example.json"),
  /** The style guide for written answers. data/voice.local.md, when present, is the candidate's own and wins over the shipped one. */
  voice: existsSync(path.join(ROOT, "data", "voice.local.md")) ? path.join(ROOT, "data", "voice.local.md") : path.join(ROOT, "data", "voice.md"),
  bank: path.join(ROOT, "data", "bank.json"),
  bankExample: path.join(ROOT, "data", "bank.example.json"),
  queue: path.join(ROOT, "data", "queue.json"),
  /** Every job the tool considered, with what happened to it. */
  /** The four records a person reads, in one folder at the top of the project: applications/. */
  applications: path.join(ROOT, "applications", "all.csv"),
  /** Only the applications that were sent, newest first. It sits at the top of the folder so it is easy to find. */
  applied: path.join(ROOT, "applications", "applied.csv"),
  /** Answers the writer has given before, kept so the same question is not paid for twice. */
  memory: path.join(ROOT, "data", "memory.json"),
  /** Open questions saved by a phased fill, resolved in a later phase. */
  writerInbox: path.join(ROOT, "data", "writer-inbox.json"),
  /** Seed boards for India and APAC remote discovery. The real file is git-ignored. */
  companiesTarget: path.join(ROOT, "data", "companies-target.json"),
  companiesTargetExample: path.join(ROOT, "data", "companies-target.example.json"),
  /** Assisted X discovery: private watchlist, outreach records and their CSV. */
  xWatchlist: path.join(ROOT, "data", "x-watchlist.json"),
  outreach: path.join(ROOT, "data", "outreach.json"),
  outreachCsv: path.join(ROOT, "applications", "outreach.csv"),
  cache: path.join(ROOT, "data", "cache"),
  /** What every user's runs have taught the tool about sites. Shipped with the repository. */
  knowledgeShipped: path.join(ROOT, "knowledge", "sites.json"),
  /** What this machine's runs have learned since. Merged with the shipped notes on reading. */
  knowledgeLocal: path.join(ROOT, "data", "knowledge.json"),
  /** Left by earlier versions: sites found behind a sign-in. Read once more and folded into the notes above. */
  walledHosts: path.join(ROOT, "data", "cache", "walled-hosts.json"),
  /** JEV's ratings of postings, kept so an unchanged posting is not rated again. */
  ratings: path.join(ROOT, "data", "cache", "ratings.json"),
  /** Where each short link in a job list leads, so it is followed once. */
  shortLinks: path.join(ROOT, "data", "cache", "short-links.json"),
  /** JEV's field mappings of forms, kept so an unchanged form is not mapped again. */
  plans: path.join(ROOT, "data", "cache", "plans.json"),
  /** Jobs the tool could not finish and left for the person, with the reason and the link. */
  manual: path.join(ROOT, "applications", "manual.csv"),
  /** Applications sent to a company that also wants a take-home assignment: the link and the instructions, for the person to do. */
  takehome: path.join(ROOT, "applications", "takehome.csv"),
  runs: path.join(ROOT, "data", "runs"),
  /** The person's standing instructions for the daily run. Without this file `daily` does nothing. */
  policy: path.join(ROOT, "data", "policy.json"),
  policyExample: path.join(ROOT, "data", "policy.example.json"),
  /** Emails already looked at for replies, and the ones waiting for the person to confirm. */
  inbox: path.join(ROOT, "data", "runs", "inbox.json"),
  /** Boards the daily run leaves alone until a date, because they asked for a human check or refused a burst. */
  boardPauses: path.join(ROOT, "data", "runs", "board-pauses.json"),
  /** Left by the person to ask a daily run that is working to stop after its current application. */
  dailyStop: path.join(ROOT, "data", "runs", "daily.stop"),
  /** What the scheduled run prints. */
  dailyLog: path.join(ROOT, "data", "runs", "daily.log"),
  /** The job-board accounts the person allowed, and the rule for making new ones. No secret is in it. */
  accounts: path.join(ROOT, "data", "accounts.json"),
  accountsExample: path.join(ROOT, "data", "accounts.example.json"),
  /** What the tool remembers about each account between runs: when it last signed in, attempts, a pause after a lockout. */
  accountsState: path.join(ROOT, "data", "runs", "accounts-state.json"),
  /** The Gmail connection: the OAuth client id and the address. The tokens are in the Keychain. */
  gmail: path.join(ROOT, "data", "gmail.json"),
  /** Verification emails already used, so one message never answers two requests. */
  verifications: path.join(ROOT, "data", "runs", "verifications.json"),
  /** Short locks around read-modify-write of the records, and the lock a browser run holds. */
  locks: path.join(ROOT, "data", "runs", "locks"),
  runLock: path.join(ROOT, "data", "runs", "run.lock"),
  /** Daily search-dork query count, kept outside git like every other run record. */
  searchUsage: path.join(ROOT, "data", "runs", "search-usage.json"),
  /** Last-run counts for each dork/funded pack, also git-ignored. */
  discoverMeta: path.join(ROOT, "data", "runs", "discover-meta.json"),
  /** X author classification precision, one line per classified post. */
  xEval: path.join(ROOT, "data", "runs", "x-eval.jsonl"),
  /** Per-run filter funnel and inline feedback, both git-ignored. */
  discoverStats: path.join(ROOT, "data", "runs", "discover-stats.jsonl"),
  feedback: path.join(ROOT, "data", "runs", "feedback.jsonl"),
  mxCache: path.join(ROOT, "data", "cache", "mx.json"),
  /** Sanitized email-discovery gold set (the local, real-address file is git-ignored). */
  emailEvalSet: path.join(ROOT, "data", "email-eval-set.json"),
  emailEvalSetExample: path.join(ROOT, "data", "email-eval-set.example.json"),
  emailEvalRuns: path.join(ROOT, "data", "runs", "email-eval.jsonl"),
  /** Detached decision-server stdout/stderr, truncated on every fresh launch. */
  decisionServerLog: path.join(ROOT, "data", "runs", "decision-server.log"),
  outreachPlaybookExample: path.join(ROOT, "data", "outreach-playbook.example.md"),
  draftEvalRuns: path.join(ROOT, "data", "runs", "draft-eval.jsonl"),
  /** The multi-model writer benchmark: metrics as jsonl, full drafts as markdown. */
  writerEval: path.join(ROOT, "data", "runs", "writer-eval.jsonl"),
  writerEvalSamples: path.join(ROOT, "data", "runs", "writer-eval-samples.md"),
  outreachPauses: path.join(ROOT, "data", "runs", "outreach-pauses.json"),
  /** PIDs of a manually started local decision server and of the runner's Chrome, for GPU handover. */
  gpuSlot: path.join(ROOT, "data", "gpu-slot.json"),
  chromePid: path.join(ROOT, "data", "runs", "chrome.pid"),
  jevUsage: path.join(ROOT, "data", "runs", "jev-usage.jsonl"),
  writerUsage: path.join(ROOT, "data", "runs", "writer-usage.jsonl"),
  imports: path.join(ROOT, "data", "imports"),
  /** Tailored resumes and cover letters, one folder per job: documents/tailored/<Company>_<Role>_<job id>/. */
  documents: path.join(ROOT, "documents", "tailored"),
  /** The person's own files, at the top of the project: the resume to send, a transcript, and the tailored pairs under tailored/. */
  documentsDir: path.join(ROOT, "documents"),
  browserScripts: path.join(ROOT, "src", "forms"),
} as const;

/** Loads KEY=value lines from .env into process.env without overriding existing values. */
export function loadEnv(file = path.join(ROOT, ".env")): void {
  if (!existsSync(file)) return;
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export type JevProvider = "typesafe" | "openrouter" | "local";

export const JEV = {
  /**
   * Two ways to reach the same model. TypeSafe sells JEV directly; OpenRouter resells it. Both take
   * the same request ({ model, state, questions }) and answer in the same shape. `jevProvider()`
   * picks one from the keys in .env.
   */
  providers: {
    typesafe: {
      name: "TypeSafe",
      endpoint: "https://api.typesafe.ai/v1/systemone",
      model: "jev-1.13.0",
      keyEnv: "TYPESAFE_API_KEY",
      keysUrl: "https://console.typesafe.ai/keys",
    },
    openrouter: {
      name: "OpenRouter",
      endpoint: "https://openrouter.ai/api/alpha/decisions",
      model: "typesafe/jev-1.13",
      keyEnv: "OPENROUTER_API_KEY",
      keysUrl: "https://openrouter.ai/keys",
    },
    /** A local llama.cpp System One endpoint. No key: the server listens on loopback only. */
    local: {
      name: "Local System One",
      endpoint: "http://127.0.0.1:9931/v1/systemone",
      model: "ggml-org/Kev-4B-GGUF:Q4_K_M",
      keyEnv: "",
      keysUrl: "",
    },
  },
  /**
   * The list price per input token, $0.042 per million at both providers; output tokens are free.
   * Used for the spend cap and the usage log when a response carries no cost (TypeSafe's never does).
   */
  inputUsdPerToken: 0.042 / 1_000_000,
  /** Context window per the model page. We keep requests well under it. */
  contextTokens: 32_000,
  /** Approximate budget for the job description inside a rating request (chars, ~4 chars per token). */
  maxDescriptionChars: 14_000,
  /** Approximate budget for a page's text when deciding page state. */
  maxPageTextChars: 8_000,
  timeoutMs: 20_000,
  maxRetries: 3,
  retryBaseMs: 500,
  /** Hard stop for one discover run, in USD. The model page lists $0.042 per million input tokens. */
  runSpendCapUsd: 1.0,
} as const;

/**
 * Smaller requests for a local decision model on a 6 GB laptop GPU. llama.cpp evaluates a whole
 * decision prompt in one ubatch; the map-form guard bisects chunks that would exceed this budget.
 */
export const JEV_LOCAL = {
  fieldsPerCall: 6,
  maxOptionsForJev: 25,
  contextTokens: 6144,
  maxDescriptionChars: 5500,
  timeoutMs: 60_000,
  /** Suggested llama-server launch flags for the supported CUDA build. */
  serverFlags: ["-c", "6144", "-b", "1024", "-ub", "1024", "-fa", "on", "-ctk", "q4_0", "-ctv", "q4_0", "-ngl", "99", "--parallel", "1"] as const,
  /** Stop rating briefly when the GPU is this hot, resume once it has cooled this far. */
  thermalPauseC: 73,
  thermalResumeC: 69,
  /** RAM KV cache so repeated questions in one System One request share their prefix. */
  cacheRamMb: 512,
  /**
   * q4_0 KV cache at 6144 context leaves over 1 GB of VRAM headroom on a 6 GB RTX 3050.
   * Keep JEV_RATE_CONCURRENCY=1 until a larger context has been benchmarked.
   */
  parallelHint: "-c 10240 --parallel 2 -ctk q4_0 -ctv q4_0",
} as const;

/** US/Canada list sources are opt-in: they drown out India/APAC fresher roles by default. */
export const enableNaLists = (env: NodeJS.ProcessEnv = process.env): boolean => {
  const raw = (env.JEV_ENABLE_NA_LISTS ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
};

/** A whole number from the environment, kept between lo and hi; the default when it is unset or not a number. */
function envCount(name: string, fallback: number, lo = 1, hi = 8): number {
  const n = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
}

/** 0, false or no means off; anything else means on. */
function envBool(name: string, fallback: boolean): boolean {
  const raw = (process.env[name] ?? "").trim().toLowerCase();
  if (!raw) return fallback;
  return raw !== "0" && raw !== "false" && raw !== "no";
}

export const DISCOVER = {
  /** Only postings this fresh are considered. */
  maxAgeDays: 14,
  /** Concurrency for board and description fetches (JEV_FETCH_CONCURRENCY raises it on a machine with bandwidth to spare). */
  fetchConcurrency: envCount("JEV_FETCH_CONCURRENCY", 8, 1, 32),
  /** Concurrency for JEV rating calls (JEV_RATE_CONCURRENCY; mind the provider's rate limit). */
  rateConcurrency: envCount("JEV_RATE_CONCURRENCY", 1, 1, 32),
  /** Fetch timeout for job pages and ATS APIs. */
  fetchTimeoutMs: 15_000,
  /** How many jobs to surface in the queue per run. */
  queueSize: 150,
  /**
   * Minimum composite score to be queued. Hard rules (work authorization,
   * degree, pay, level) are skips, not scores, so this only trims the long
   * tail of weak matches. The queue is ranked, so the best apply first.
   */
  applyThreshold: 0.3,
  /** When no job clears applyThreshold, this many of the closest are queued anyway, marked as below the usual bar. */
  fallbackTop: 10,
  /** ...but never one scoring under this. */
  fallbackMinScore: 0.15,
  /**
   * Careers sites known to need an account or a login before the form, by hostname fragment.
   * Jobs there are skipped before rating. Sites the apply run finds walled are remembered in
   * data/cache/walled-hosts.json and skipped the same way next time.
   */
  /** Link shorteners some lists put in front of every job. Followed by redirect only, to find the real posting. */
  shortLinkHosts: ["go.vansh.nyc", "t.co"],
  shortLinkTimeoutMs: 5000,
  accountWalledHosts: ["eightfold.ai", "careers.microsoft.com", "jobs.intuit.com", "jobs.ea.com"],
  /** Job boards whose forms the page scripts cannot read yet. Their jobs are skipped with that reason. */
  unreadableAts: ["smartrecruiters"],
  /** Sources that are read from GitHub. Each entry names the raw file and its parser. */
  sources: {
    simplifyInternships:
      "https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json",
    simplifyNewGrad:
      "https://raw.githubusercontent.com/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json",
    canadianInternships2027:
      "https://raw.githubusercontent.com/negarprh/Canadian-Tech-Internships-2027/main/README.md",
    vanshSummer2027:
      "https://raw.githubusercontent.com/vanshb03/Summer2027-Internships/dev/README.md",
    canadaSummer2027:
      "https://raw.githubusercontent.com/michelleokolie/canada-tech-internships-summer-2027/main/README.md",
    /** India trackers. The primary table links straight to company ATS boards. */
    indiaFresher:
      "https://raw.githubusercontent.com/Paulie-Aditya/india-internships-and-fresher-jobs/main/README.md",
    indiaFresherSecondary:
      "https://raw.githubusercontent.com/itjayesh/fresher-jobs-india/main/README.md",
    /** No-auth remote APIs. Remotive asks for attribution and at most a few calls a day. */
    remotive: "https://remotive.com/api/remote-jobs",
    jobicy: "https://jobicy.com/api/jobs",
    himalayas: "https://himalayas.app/jobs/api",
    /** YC company job pages; slugs come from data/companies-target.json, not a guessed API. */
    ycJobs: "https://www.ycombinator.com/companies",
    /** JobsWithPay public API: intern and entry-level tech jobs read from company job boards (no key). */
    jobsWithPay: "https://jobswithpay.com/api/v1/jobs/search",
  },
  /** Pages of 40 jobs read from JobsWithPay in one search. */
  jobsWithPayPages: 15,
  /** How often a rate-limited public feed may be fetched. 6 hours keeps Remotive under 4 calls a day. */
  publicFeedCacheMs: 6 * 60 * 60_000,
} as const;

/**
 * Composite fit score. Every component is 0..1 before weighting.
 * Weights sum to 1; location and recency are multipliers applied after.
 */
export const FIT_WEIGHTS = {
  stackMatch: 0.22,
  experienceMatch: 0.18,
  callbackLikelihood: 0.3,
  levelFit: 0.15,
  termFit: 0.1,
  interviewPractical: 0.05,
} as const;

export const LOCATION_MULTIPLIER = {
  vancouver: 1.0,
  canada: 0.92,
  india: 1.0,
  apac_remote: 0.95,
  remote: 0.9,
  us: 0.75,
  international: 0.6,
  unclear: 0.7,
} as const;

/** Applied when the posting asks for a graduation date the candidate does not have. They can still apply, so it ranks lower instead of being dropped. */
/**
 * Place multipliers once the person names places they want (src/jobs/wants.ts). Their own places
 * first, then remote when they are open to it, then the same country, then anywhere else.
 */
export const PLACE_MULTIPLIER = {
  preferred: 1.0,
  remoteWanted: 1.0,
  remoteOpen: 0.9,
  unclear: 0.7,
  sameCountryWillMove: 0.85,
  sameCountry: 0.72,
  elsewhereWillMove: 0.65,
  elsewhere: 0.5,
} as const;

/** Local engine presets. These govern this private branch's cadence when selected in data/policy.json. */
export const PACE_PRESETS = {
  careful: { perWindow: 3, windowMs: 30 * 60_000, perBoardPerDay: 5, perEmployerPerDay: 1, perEmployerWindowDays: 7, warning: "" },
  steady: { perWindow: 5, windowMs: 15 * 60_000, perBoardPerDay: 8, perEmployerPerDay: 1, perEmployerWindowDays: 1, warning: "" },
  fast: { perWindow: 8, windowMs: 5 * 60_000, perBoardPerDay: 12, perEmployerPerDay: 2, perEmployerWindowDays: 1, warning: "Boards may ask for emailed codes when many go out quickly." },
} as const;
export type PacePreset = keyof typeof PACE_PRESETS;

/** The live viewer never streams password or sign-in pages. */
export const LIVE = {
  format: "jpeg", quality: 60, maxWidth: 1280, everyNthFrame: 2,
  blockedUrl: /(^|\/)(login|signin|sign-in|auth|authenticate|verify|account)(\/|$|\?)/i,
  heartbeatMs: 15_000,
} as const;

/** Fit bands. An exact match may go out unattended; a partial one is for the person to apply by hand. */
export const MATCH = {
  exact: 0.85,
  partial: 0.55,
  /** A 0..4 stack score of at least this value is needed for the exact band. */
  minStack: 3,
  /** Probability that the posting accepts the candidate's region, 0..1. */
  minRemoteRegion: 0.8,
} as const;

/** What the person asked for, in the fit score: weight of the area match when they named areas, and the level fit of the kind of job they did not ask for. */
export const WANTS = {
  areaWeight: 0.15,
  otherLevelFit: 0.2,
  /** A rated level at or above this confidence that is not a kind the person asked for skips the job. */
  levelSkipConfidence: 0.7,
} as const;

export const GRADUATION_MISMATCH_MULTIPLIER = 0.6;

/** Recency multiplier: 1.0 for today, decaying linearly to this floor at maxAgeDays. */
export const RECENCY_FLOOR = 0.7;

export const FORM = {
  /** JEV confidence at or above which a mapping is applied without note. */
  autoConfidence: 0.9,
  /** Below this, Claude decides the field by hand. */
  reviewConfidence: 0.5,
  /**
   * Stricter rules for the answers that must be true. A checkbox is ticked at or above `tick` and
   * left at or below `leave`; between the two a person decides. An answer about the right to work
   * whose option is not a plain yes or no needs `authority` confidence. A choice among at most
   * `statementOptions` statements about the person that code cannot check (can you work in the
   * office, yes or no; office, hybrid or remote) is filled at or above `statement`; below it the
   * writer answers from the facts and the standing answers.
   */
  gates: { tick: 0.7, leave: 0.3, authority: 0.85, statement: 0.8, statementOptions: 6 },
  /** An answer this short (or a plain yes or no) must be what the box shows, not merely inside it: "No" is not "Not applicable". */
  shortAnswerChars: 3,
  /** Selects with more options than this are pre-filtered in code before JEV sees them. */
  maxOptionsForJev: 40,
  /** How many lists under a list a dropdown is followed into: a choice that is a heading opens the choices under it. */
  maxListLevels: 2,
  /** How many items of a list of several (skills) are searched for and picked in a box that takes many. */
  maxListPicks: 8,
  /** How many extra copies of an attached file are taken off a form that kept them from earlier visits. */
  maxExtraCopies: 5,
  /** How many screens of a list that only draws the rows in view are gone through, and how many of its choices are named when none fits. */
  maxListScreens: 25,
  maxListed: 120,
  /** How many times a page that grew while its lists were being read is read again before it is planned. */
  rereads: 3,
  /** How many of a form's boxes may be switched off when it is read back before the page counts as not on screen: this many, or this share of its boxes, whichever is more. */
  maxSwitchedOff: 3,
  switchedOffShare: 0.34,
  /** How many times an option's place is read while waiting for two reads in a row to agree, before the click is given up. */
  steadyReads: 6,
  /** How many times a page is read again after a fill, for questions that only appear once another is answered. */
  followUpRounds: 3,
  /** The most optional fields that may be left blank because they could not be set. More than this means the fill itself went wrong, and the form is held. */
  maxLeftBlank: 2,
  /** Fields per JEV call. Larger forms are split into several calls. */
  fieldsPerCall: 40,
} as const;

/** Answers JEV already gave to an unchanged question are reused. Turning this off only costs money and time. */
export const CACHE = {
  ratings: true,
  plans: true,
  /** The most form mappings kept. Each is a few kilobytes. */
  maxPlans: 400,
} as const;

/**
 * Where Chrome is usually installed, per system, in the order they are tried. Chromium and, on
 * Windows, Edge speak the same DevTools protocol and are taken when Chrome itself is not there.
 */
export function chromeCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === "darwin") {
    const app = "Google Chrome.app/Contents/MacOS/Google Chrome";
    return [`/Applications/${app}`, path.join(env.HOME ?? os.homedir(), "Applications", app), "/Applications/Chromium.app/Contents/MacOS/Chromium"];
  }
  if (platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter((r): r is string => !!r);
    return [...roots.map((r) => path.win32.join(r, "Google", "Chrome", "Application", "chrome.exe")), ...roots.map((r) => path.win32.join(r, "Microsoft", "Edge", "Application", "msedge.exe"))];
  }
  return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"];
}

/** The browser the runner drives: CHROME_PATH from .env when set, else the first usual place that holds one, else the first usual place, so a message can name it. */
export function findChrome(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = existsSync): string {
  const asked = (env.CHROME_PATH ?? "").trim();
  if (asked) return asked;
  const candidates = chromeCandidates(platform, env);
  return candidates.find((c) => exists(c)) ?? (candidates[0] as string);
}

export const BROWSER = {
  /** The Chrome binary the fill runner drives over the DevTools protocol. Looked up when it is needed, so CHROME_PATH in .env counts. */
  get chromePath(): string {
    return findChrome();
  },
  /** Local DevTools port of the runner's own Chrome window. */
  port: 9333,
  /** Its profile lives with the other run data, so it is git-ignored and keeps cookies between runs. */
  profileDir: path.join(ROOT, "data", "runs", "chrome-profile"),
  /** Longest wait for a page to load and its form controls to stop changing. */
  settleMs: 15_000,
  /** A form whose labels keep changing is taken as settled once its controls have held still for this many reads. */
  settleCountPolls: 12,
  /** How long a loaded page with no form controls is given before it is read as having no form. */
  emptyPageMs: 6_000,
  /** Longest wait for a dropdown's options to appear after a click or typing. */
  optionsMs: 4_000,
  /** A page that answered with an error is reopened once after this pause. */
  retryAfterMs: 8_000,
  /** The most months a calendar is turned to reach a date. */
  calendarTurns: 48,
  /** Waits before a typed value the page did not keep is put back: once soon, once later. */
  putBackAfterMs: [1_500, 5_000],
  /** Longest wait for a form to finish saving one field to its own server before the next field is set. */
  saveMs: 3_000,
  /** Longest wait for an uploaded resume to reach the form's server. */
  uploadMs: 20_000,
  /** Longest wait for the page to change after Submit is clicked. */
  submitMs: 12_000,
  /** A page that still looks like the form after that, with no error on it, is given this much longer: some boards take their time to confirm. */
  confirmMs: 20_000,
  pollMs: 150,
} as const;

/**
 * The writer for what JEV cannot type: open questions, and fields it was unsure of.
 * By default it is Claude Code itself, run headless, so it uses the person's own subscription and
 * no API key. With ANTHROPIC_API_KEY in .env the Claude API is called directly instead. A person
 * who works with another model picks it with WRITER_BACKEND: see `writerBackend` below.
 */
export const WRITER = {
  command: "claude",
  model: "claude-sonnet-5-5",
  effort: "low",
  timeoutMs: 180_000,
  /** Job description characters handed to the writer. The posting is most of what each call costs. */
  maxDescriptionChars: 4_000,
  /** Posting characters per job when writing the two sheet notes, where the opening paragraph is enough. */
  maxNoteChars: 1_500,
  /**
   * Where the headless call runs. Claude Code adds the CLAUDE.md of the folder it starts in to every
   * prompt, and this project's CLAUDE.md is about changing the code, not about writing answers.
   * An empty folder outside the project keeps those 1,300 tokens out of every call.
   */
  cwd: path.join(os.tmpdir(), "jev-job-search-writer"),
  /**
   * The candidate's context is cached by the provider. A run reads it again within seconds, so the
   * five-minute cache is enough, and writing to it costs 1.25 times the input price where the
   * one-hour cache costs 2 times.
   */
  env: { FORCE_PROMPT_CACHING_5M: "1" },
  /** The Claude API, used instead of Claude Code when ANTHROPIC_API_KEY is in .env. */
  apiUrl: "https://api.anthropic.com/v1/messages",
  apiVersion: "2023-06-01",
  maxOutputTokens: 4_096,
  /**
   * Claude API prices per million tokens for the model above, only to report what API calls cost.
   * Check them against https://www.anthropic.com/pricing when the model changes.
   */
  apiPricesPerMillion: { input: 3, cacheWrite: 3.75, cacheRead: 0.3, output: 15 },
  /**
   * The Codex CLI, run headless on the person's ChatGPT plan (WRITER_BACKEND=codex). An empty model
   * means the one Codex itself is set to; WRITER_MODEL in .env names another.
   */
  codex: { command: "codex", model: "" },
  /**
   * Any service that speaks OpenAI's chat completions (WRITER_BACKEND=openai): OpenAI, OpenRouter,
   * Gemini's compatible endpoint, or a model on this machine. WRITER_BASE_URL in .env replaces the
   * address, and WRITER_MODEL names the model; there is no default one.
   */
  openai: { baseUrl: "https://api.openai.com/v1", noThinkSuffix: "/no_think" },
  /** OpenCode headless: the free opencode/hy4-flash-free model by default, with a no-tools agent. */
  opencode: { command: "opencode", model: "opencode/hy4-flash-free", agent: "jev-writer" },
  /** No model at all: open questions go to the dashboard and the job waits for the person. */
  human: { model: "human" },
} as const;

/** Tailored resumes and cover letters, written per job from the profile and rendered to PDF by the runner's Chrome. */
export const DOCUMENTS = {
  /** Writing a resume deserves more thought than finishing a form field. */
  effort: "high",
  /** A second writer pass that reads the first draft as a reviewer and tightens it. Twice the writer calls per job. */
  review: true,
  /** The most skills the tailored resume lists. */
  maxSkills: 14,
  /** Bullets per experience or project entry on the tailored resume, at most. */
  maxBullets: 4,
  /** Pages the resume may run to. A longer one loses its lowest-ranked bullets until it fits. */
  resumePages: 1,
  /** Pages the cover letter may run to. */
  coverPages: 1,
  /** Paper for the PDFs, in inches. US Letter; A4 is 8.27 by 11.69. */
  paper: { width: 8.5, height: 11 },
  /** How long one headless Chrome print may take. */
  printTimeoutMs: 30_000,
  /** The stock templates shipped with the tool, and where a person's own go. */
  templatesShipped: path.join(ROOT, "src", "documents", "templates"),
  templatesLocal: path.join(ROOT, "documents", "templates"),
  /** Which template is in use, kept in data/. */
  activeTemplate: path.join(ROOT, "data", "template.json"),
  /**
   * Phrases that mark a letter as machine-written. A cover letter that uses one is sent back once to
   * be rewritten in the person's own register, and refused if it still does. Matched without case.
   */
  machinePhrases: [
    "i am writing to", "i am applying for", "i am applying to", "i would like to apply", "i am excited", "i'm excited", "i am thrilled", "i'm thrilled", "i am passionate", "passionate about", "i believe i would", "i am confident that", "great fit", "perfect fit", "strong fit",
    "aligns with", "aligned with", "resonates", "resonate with", "leverage", "utilize", "furthermore", "moreover", "additionally", "in conclusion", "in today's", "fast-paced", "cutting-edge", "innovative", "dynamic", "impactful",
    "world-class", "best-in-class", "delve", "tapestry", "journey", "seamless", "robust", "spearheaded", "synergy", "eager to contribute", "contribute to your team", "hone my skills", "hit the ground running", "thrive",
    "unique opportunity", "i look forward to hearing", "thank you for considering", "not only", "testament to", "deeply", "truly", "it is worth noting", "skill set", "wealth of experience",
  ],
  /** The longest a cover letter sentence may run, in words, and the longest letter. People write short. */
  maxSentenceWords: 28,
  maxLetterWords: 260,
  /** Words that may be capitalized in a sentence without being a claim about the candidate. */
  plainWords: ["I", "A", "An", "The", "My", "In", "At", "On", "For", "With", "And", "As", "To", "Of", "This", "That", "It", "We", "You", "Your", "Our", "If", "When", "While", "After", "Before", "Over", "Since", "Through", "Then", "There", "Here", "What", "Which", "Who", "How", "Why", "Yes", "No", "Dear", "Hi", "Hello", "Sincerely", "Best", "Regards", "Thank", "Thanks", "Team", "Hiring", "Manager", "Regarding", "Re"],
} as const;

/** Reading the mailbox for replies to applications (`src/mail/status.ts`). */
export const INBOX = {
  /** How many days back a run looks, and how many emails it reads at most. */
  days: 7,
  maxMessages: 60,
  /** How much of an email JEV is shown, when the rules cannot name it: its subject and Gmail's own preview, cut to these lengths. */
  subjectChars: 160,
  snippetChars: 240,
  /** JEV's answer is taken only at or above this confidence. Under it the email waits for the person. */
  jevConfidence: 0.8,
  /** A company name shorter than this is too common a word to match on. */
  minCompanyChars: 4,
  clockSkewMs: 10 * 60_000,
} as const;

/**
 * The daily run (`src/run/daily.ts`). No rate is known to be safe, so these are set to look like
 * one careful person: few applications, spread over boards and employers, minutes apart, and a
 * full stop at the first signs that a board is asking whether a person is there.
 */
export const DAILY = {
  /** Applications a day when the policy names no number, and the most a policy or a flag may ask for. */
  target: 15,
  maxTarget: 25,
  /** Applications to one job board in a day. */
  perBoard: 8,
  /** Applications to one employer in a day, and forms open or unconfirmed with one employer at once. */
  perEmployerPerDay: 1,
  openPerEmployer: 2,
  /** The pause between two submissions to one board: a random time between these two. */
  gapMs: [3 * 60_000, 6 * 60_000],
  /** Boards that asked for a human check in one run before the whole run stops. */
  challengesStopRun: 2,
  /** Jobs one run opens at most, whatever became of them. */
  maxAttempts: 30,
  /** Longest one run lasts. */
  maxMinutes: 90,
  /** The most JEV may cost in a day before the run stops, when the policy names no number. */
  jevBudgetUsd: 0.5,
  /** The name the scheduled run is registered under with macOS, and the time it runs when none is given. */
  label: "com.jev-job-search.daily",
  /** The same on Linux (a systemd user timer and its service) and on Windows (a task in Task Scheduler). */
  systemdUnit: "jev-job-search-daily",
  windowsTask: "jev-job-search daily",
  at: "09:00",
} as const;

/** Signing in to job boards the person has an account on, and making an account where they allowed it (`src/accounts/`). */
export const ACCOUNTS = {
  /** The name every secret is kept under in the Keychain, the keyring or Credential Manager. */
  keychainService: "jev-job-search",
  /** The one password used for employer accounts, set with `jev accounts password`. */
  passwordItem: "accounts-password",
  /** How long a password the tool makes for a new account is. */
  generatedLength: 24,
  /** How long the window that asks for the password waits for the person, in seconds, and how many times it asks again after a password that misses a rule. */
  askSeconds: 300,
  askRounds: 3,
  /** Sign-in tries per account per day. A wrong password is never retried; this bounds everything else (a sign-in before and after an email verification is two). */
  maxLoginAttempts: 3,
  /** How many times the tool asks a board to send its verification email again. */
  maxResends: 1,
  /** Steps one sign-in may take before it is handed to the person. */
  maxSteps: 16,
  /** New employer accounts per day when the person set no number of their own. */
  maxNewAccountsPerDay: 3,
  /** The pause after a click on a sign-in page before the page is read again. */
  stepMs: 2_500,
  /** Reads after a click on Sign In or Create Account, while the page has neither moved nor said anything. */
  settleReads: 6,
  /** Extra time a form on an account board gets, for the sign-in and the verification email, on top of RUN.fillTimeoutMs. */
  signInBudgetMs: 240_000,
  /** Reads of a page the sign-in does not know before it is handed to the person: a page still drawing itself gets this many. */
  unknownReads: 4,
  /** What the boards the tool supports ask of a new account's secret (Workday's rules). Only these rules are ever printed, never the secret. */
  mustHave: { minLength: 8, digit: true, lower: true, upper: true, special: true },
} as const;

/** Reading the person's Gmail, with their consent, for the email a board sends to prove an inbox is theirs (`src/mail/`). */
export const GMAIL = {
  scope: "https://www.googleapis.com/auth/gmail.readonly",
  /** A separate, opt-in scope for drafts and sending. Never merged with the readonly token. */
  composeScope: "https://www.googleapis.com/auth/gmail.compose",
  composeRefreshTokenItem: "gmail-compose-refresh-token",
  authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  revokeUrl: "https://oauth2.googleapis.com/revoke",
  apiUrl: "https://gmail.googleapis.com/gmail/v1/users/me",
  clientSecretItem: "gmail-client-secret",
  refreshTokenItem: "gmail-refresh-token",
  /** How long `gmail connect` waits for the person to finish Google's consent page. */
  consentWaitMs: 5 * 60_000,
  /** The waits between looks for a verification email. The total is how long a board gets to send it. */
  pollMs: [5_000, 8_000, 12_000, 15_000, 20_000, 30_000, 30_000],
  /** A verification email older than the request by more than this is not the one asked for. */
  clockSkewMs: 60_000,
  /** A verification request is given up after this long. */
  requestTtlMs: 15 * 60_000,
  /** Messages looked at per poll. More than one fresh match is ambiguous and is refused. */
  maxResults: 5,
  timeoutMs: 20_000,
} as const;

/** Public outreach research, drafting and delivery. Sending is off unless the person opts in. */
export const OUTREACH = {
  maxDomainsPerRun: 25,
  pages: ["/", "/about", "/team", "/people", "/careers", "/jobs", "/contact"],
  pageCacheMs: 6 * 60 * 60_000,
  briefChars: 4000,
  initialMaxWords: 160,
  followupMaxWords: 90,
  dailyCap: 10,
  gapMs: 60_000,
  composeLink: "https://mail.google.com/mail/?view=cm",
  /** Paced automated cold email. Strictly off until the person opts in. */
  autoSend: false,
  autoSendDailyCap: 12,
  autoSendGapMs: [4 * 60_000, 8 * 60_000] as const,
  maxBouncesPerDay: 2,
  mxCacheMs: 24 * 60 * 60_000,
  /** Playbook follow-up cadence: 4 business days, at most 2 total, 1 auto-eligible. */
  followupWaitBusinessDays: 4,
  maxFollowUps: 2,
  autoEligibleFollowUps: 1,
} as const;

/** Kev-4B noul probabilities run low; calibrated local draft gates (truth gates stay strict). */
export const DRAFT_EVAL_LOCAL = {
  personalizationMin: 0.45,
  stackMin: 0.55,
  spamMax: 0.30,
  professionalMin: 0.70,
} as const;

/**
 * The writer providers, in default order: the account-default ChatGPT plan first (no key, no
 * quota), then agy, then the free OpenCode cascade, then the local model, then the human.
 * `freebuff` was removed: it has no headless mode and launched an interactive TUI, which only
 * produced hangs and timeouts. An old policy file that still names it is migrated away rather
 * than rejected.
 */
export const WRITER_PROVIDER_IDS = ["codex", "antigravity", "opencode", "local", "human"] as const;
/** Providers a policy file may still name from an earlier version, mapped to their replacement. */
export const RETIRED_PROVIDERS: Record<string, string> = { freebuff: "opencode" };
export const WRITER_CHAIN_DEFAULT = [...WRITER_PROVIDER_IDS];
export const WRITER_PROVIDERS_DEFAULT: Record<(typeof WRITER_PROVIDER_IDS)[number], boolean> = {
  opencode: true, codex: true, antigravity: true, local: true, human: true,
};
export const WRITER_MODELS_DEFAULT: Record<string, string> = {
  // An empty Codex model lets Codex use the account's own default, so a provider-side rename
  // never breaks the tool. The model actually used is read back from Codex's JSONL telemetry.
  codex: "", antigravity: "gemini-4-hydrogen-low", opencode: "opencode/beam-free", local: "kev-4b", human: "human",
};
/**
 * The OpenCode fallback cascade. Free models first, the paid NVIDIA key last, so quota is
 * preserved. Each model may be switched off individually in policy without touching the others.
 * IDs are the exact ones `opencode models` reports.
 */
export const OPENCODE_MODELS_DEFAULT = [
  "opencode/beam-free",
  "opencode/deepseek-v4.1-flash-free",
  "nvidia/stepfun-ai/step-5-preview",
  "opencode/hy4-flash-free",
] as const;
/** The web-research provider order: Codex searches best, Antigravity is the failover. */
export const RESEARCH_CHAIN_DEFAULT = ["codex", "antigravity"] as const;
/** Polite India city/fresher source. Paths are read-only public listing pages. */
export const GULLYHIRE = {
  base: "https://gullyhire.in",
  paths: ["fresher-jobs/ahmedabad", "fresher-jobs/bengaluru", "fresher-jobs/pune", "fresher-jobs/mumbai", "fresher-jobs/hyderabad", "fresher-jobs/delhi-ncr", "internships", "remote-jobs"],
  delayMs: 1000,
  maxPages: 8,
  maxAgeDays: 30,
} as const;

/** Mega-cap platforms are never cold-email targets for local-company outreach. */
export const MEGA_CAP_DOMAINS = new Set(["google.com", "microsoft.com", "amazon.com", "apple.com", "meta.com", "facebook.com"]);

export const WRITER_HARNESS = {
  /** Default CLI timeout; agy gets a longer allowance for a full playbook prompt. */
  timeoutMs: envCount("WRITER_TIMEOUT_MS", 120_000, 1_000, 600_000),
  agyTimeoutMs: 240_000,
  cooldownMs: 15 * 60_000,
  sandbox: path.join(ROOT, "data", "runs", "writer-sandbox"),
} as const;

/** Public search-dork discovery. Keys stay in .env; the runner never logs them. */
export const SEARCH = {
  providers: ["serper", "tavily", "searxng"] as const,
  defaultProvider: "serper" as const,
  /** One credit per query at num=10 on Serper's free tier. */
  dailyCap: envCount("SEARCH_DAILY_CAP", 30, 1, 500),
  afterDays: envCount("SEARCH_AFTER_DAYS", 7, 1, 90),
  /** Meaningful enrichment queries per day for local-company and domain resolution work. */
  enrichmentCap: envCount("SEARCH_ENRICHMENT_CAP", 6, 1, 8),
  /** Per-lane shares of dailyCap (defaults total 30). A lane may never consume another lane's share. */
  lanes: {
    dorks: envCount("SEARCH_LANE_DORKS", 12, 1, 500),
    funded: envCount("SEARCH_LANE_FUNDED", 6, 1, 500),
    local: envCount("SEARCH_LANE_LOCAL", 6, 1, 500),
    deepEmail: envCount("SEARCH_LANE_DEEP_EMAIL", 6, 1, 500),
  },
  serper: { url: "https://google.serper.dev/search", num: envCount("SEARCH_NUM", 10, 1, 100) },
  tavily: { url: "https://api.tavily.com/search", maxResults: envCount("SEARCH_NUM", 10, 1, 100) },
  searxng: { url: process.env.SEARXNG_URL?.trim() || "http://127.0.0.1:8888/search" },
  timeoutMs: 20_000,
} as const;

export type SearchProvider = (typeof SEARCH.providers)[number];

/** Public funding-news radar. Feeds were checked read-only; Entrackr has no working RSS. */
export const FUNDED = {
  feeds: [
    { name: "inc42", url: "https://inc42.com/feed/", kind: "rss" as const },
    { name: "inc42-startups", url: "https://inc42.com/startups/feed/", kind: "rss" as const },
    { name: "yourstory", url: "https://yourstory.com/feed", kind: "rss" as const },
    { name: "techcrunch-startups", url: "https://techcrunch.com/category/startups/feed/", kind: "rss" as const },
  ],
  entrackr: { url: "https://entrackr.com/", kind: "html" as const },
  maxAgeDays: 14,
  includeBootstrapped: envBool("FUNDED_INCLUDE_BOOTSTRAPPED", true),
  maxArticlesPerRun: 40,
  atsProbeLimitPerCompany: 3,
  softwareMinFunded: 0.65,
  softwareMinBootstrapped: 0.75,
  indiaOrRemoteMin: 0.55,
  pageCacheMs: 6 * 60 * 60_000,
} as const;

export function searchProvider(): SearchProvider {
  const asked = (process.env.SEARCH_PROVIDER ?? "").trim().toLowerCase();
  return SEARCH.providers.find((p) => p === asked) ?? SEARCH.defaultProvider;
}

/** Help for the person when a form waits on them (`src/run/assist.ts`). */
export const ASSIST = {
  /** Post a notification on the desktop. */
  notify: true,
  /** For an emailed human-check code, open the person's own mail at a search for it. The tool reads no mail for this. */
  openMail: true,
  mailSearchBase: "https://mail.google.com/mail/u/0/#search/",
} as const;

/** What a child process may inherit from the environment. Keys and passwords are not on the list, so no child ever sees one. */
export const CHILD_ENV = {
  allow: [
    "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME",
    "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "__CF_USER_TEXT_ENCODING", "DISPLAY",
    // A Linux desktop: the session a window, a notification or the keyring is reached through.
    "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP", "DBUS_SESSION_BUS_ADDRESS",
    // Windows: where the system, the person's folders and programs are. A program does not start without them.
    "SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "USERNAME", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "CommonProgramFiles",
    // Without it Windows PowerShell searches the disk for its modules on every start: 18 seconds in place of a third of one, measured.
    "PSModulePath",
  ],
} as const;

/** The environment for a child process: the allowed names only, plus what the caller adds on purpose. */
export function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const k of CHILD_ENV.allow) if (process.env[k] !== undefined) out[k] = process.env[k];
  return { ...out, ...extra };
}

/** How files are written and locked (`src/util/store.ts`). */
export const STORE = {
  /** How long a command waits for another command's write to finish. */
  lockWaitMs: 15_000,
  lockPollMs: 25,
  /** How many times replacing a file is tried again on Windows while another process has it open. */
  renameRetries: 40,
  /** A write lock older than this was left by a process that hung. */
  lockStaleMs: 60_000,
  /** A run lock older than this was left behind: no run lasts this long. */
  runStaleMs: 6 * 60 * 60_000,
} as const;

/** The dashboard: a page on your own machine that reads the records and lets you change a status by hand. */
export const REPORT = {
  port: 4545,
  /** The statuses the page lets a person set, in the order they are offered. */
  statuses: ["applied", "needs_review", "queued", "skipped", "blocked", "failed"],
} as const;

/**
 * Which provider JEV is reached through. JEV_PROVIDER in .env decides when it names one. Otherwise
 * TypeSafe when TYPESAFE_API_KEY is set, else OpenRouter when OPENROUTER_API_KEY is set. Null when
 * neither key is there.
 */
export function jevProvider(): JevProvider | null {
  const asked = (process.env.JEV_PROVIDER ?? "").trim();
  if (asked === "typesafe" || asked === "openrouter" || asked === "local") return asked;
  if (process.env.TYPESAFE_API_KEY?.trim()) return "typesafe";
  if (process.env.OPENROUTER_API_KEY?.trim()) return "openrouter";
  return null;
}

/** True when the decision model runs on this machine. Local mode needs smaller requests and no key. */
export const jevLocal = (): boolean => jevProvider() === "local";
/** The endpoint a JEV client uses. JEV_BASE_URL overrides the local default. */
export function jevEndpoint(provider: JevProvider = jevProvider() ?? "openrouter"): string {
  return provider === "local" ? (process.env.JEV_BASE_URL?.trim() || JEV.providers.local.endpoint) : JEV.providers[provider].endpoint;
}
/** The model a JEV client names. JEV_MODEL overrides any provider's pinned model. */
export function jevModel(provider: JevProvider = jevProvider() ?? "openrouter"): string {
  return process.env.JEV_MODEL?.trim() || JEV.providers[provider].model;
}
export const jevFieldsPerCall = (): number => (jevLocal() ? JEV_LOCAL.fieldsPerCall : FORM.fieldsPerCall);
export const jevMaxOptions = (): number => (jevLocal() ? JEV_LOCAL.maxOptionsForJev : FORM.maxOptionsForJev);
export const jevMaxDescriptionChars = (): number => (jevLocal() ? JEV_LOCAL.maxDescriptionChars : JEV.maxDescriptionChars);
export const jevTimeoutMs = (): number => (jevLocal() ? JEV_LOCAL.timeoutMs : JEV.timeoutMs);

export type WriterBackend = "claude-code" | "api" | "codex" | "openai" | "opencode" | "human";
const WRITER_BACKENDS: readonly WriterBackend[] = ["claude-code", "api", "codex", "openai", "opencode", "human"];

/**
 * Who writes. Claude Code runs headless on the person's own subscription and is the default. With
 * ANTHROPIC_API_KEY in .env the Claude API is called directly and billed to that key.
 * WRITER_BACKEND in .env picks one on purpose: "claude-code", "api" (the Claude API), "codex" (the
 * Codex CLI on a ChatGPT plan), "openai" (any service that speaks OpenAI's chat completions),
 * "opencode" (a headless OpenCode model with no tools) or "human" (no model at all).
 * A name that is none of these is a mistake in .env, and is said so instead of guessed around.
 */
export function writerBackend(): WriterBackend {
  const asked = (process.env.WRITER_BACKEND ?? "").trim().toLowerCase();
  if (asked) {
    if ((WRITER_BACKENDS as readonly string[]).includes(asked)) return asked as WriterBackend;
    throw new Error(`WRITER_BACKEND in .env is "${asked}". It can be ${WRITER_BACKENDS.join(", ")}, or empty.`);
  }
  return process.env.ANTHROPIC_API_KEY ? "api" : "claude-code";
}

/** The model the writer runs on: WRITER_MODEL from .env when set, else the backend's own. Empty for Codex means the model Codex is set to. */
export function writerModel(backend: WriterBackend = writerBackend()): string {
  const asked = (process.env.WRITER_MODEL ?? "").trim();
  if (asked) return asked;
  if (backend === "codex") return WRITER.codex.model;
  if (backend === "opencode") return WRITER.opencode.model;
  if (backend === "human") return WRITER.human.model;
  if (backend === "openai") throw new Error("WRITER_BACKEND=openai needs WRITER_MODEL in .env: the name of the model at that service.");
  return WRITER.model;
}

/** Where WRITER_BACKEND=openai sends its calls, and the key it sends. A model on this machine needs no key. */
export function writerApi(): { baseUrl: string; key: string } {
  return { baseUrl: (process.env.WRITER_BASE_URL ?? "").trim().replace(/\/+$/, "") || WRITER.openai.baseUrl, key: (process.env.WRITER_API_KEY ?? "").trim() };
}

/** What the writer is called in what the tool prints, and whether its calls are billed per token to a key. */
export function writerName(backend: WriterBackend = writerBackend()): { name: string; how: string; billed: boolean } {
  if (backend === "api") return { name: "Claude", how: "the Claude API, billed to your key", billed: true };
  if (backend === "codex") return { name: "Codex", how: "Codex on your ChatGPT plan", billed: false };
  if (backend === "openai") return { name: "The writer", how: `${(process.env.WRITER_MODEL ?? "").trim() || "a model"} at ${writerApi().baseUrl.replace(/^https?:\/\//, "").replace(/\/.*$/, "")}, billed to your key`, billed: true };
  if (backend === "opencode") return { name: "OpenCode", how: `headless ${writerModel(backend)} with no tools`, billed: false };
  if (backend === "human") return { name: "You", how: "open questions wait in the dashboard", billed: false };
  return { name: "Claude", how: "Claude Code on your subscription", billed: false };
}

/** The answer memory: what the writer already answered, reused instead of asked again. */
export const MEMORY = {
  enabled: true,
  /** JEV's confidence that a new question asks for the same thing as a remembered one, at or above which the remembered answer is used. */
  sameQuestionConfidence: 0.9,
  /** Remembered questions shown to JEV per open field, closest wording first. */
  candidates: 5,
  /** Share of the shorter question's words the two must have in common before JEV is asked at all. */
  minWordOverlap: 0.3,
} as const;

/** What `doctor` checks against. */
export const DOCTOR = {
  minNodeMajor: 22,
  /** Most job boards refuse a larger resume. */
  maxResumeBytes: 5_000_000,
  /** A queue older than this is worth refreshing before a run: postings close. */
  staleQueueHours: 24,
} as const;

export const RUN = {
  /** How many queued jobs `discover` lists when it is done. */
  listed: 50,
  /**
   * Forms the runner fills side by side, one tab each. One means one job at a time: open, fill, send,
   * close, next. That is the cleanest to watch and the fastest per form, because no tab waits for the
   * window; the documents for the next job are written while this one is being filled.
   * JEV_FILL_CONCURRENCY raises it on a machine with cores to spare, such as a hosted runner, where most of a
   * form's time is spent waiting for pages and answers rather than typing.
   */
  fillConcurrency: envCount("JEV_FILL_CONCURRENCY", 1),
  /** Of those, how many may be on the same site at once (JEV_PER_HOST_CONCURRENCY), and the pause between opening two forms there. Job boards throttle bursts. */
  perHostConcurrency: envCount("JEV_PER_HOST_CONCURRENCY", 1),
  /** Sites that save every field to their server as it changes, and rate-limit bursts: one form at a time, with a longer pause. */
  gentleHosts: ["ashbyhq.com"],
  gentleGapMs: 3_000,
  /** The pause before a submission to a site that has answered a burst with an emailed code before. */
  submitGapAfterCodeMs: 15_000,
  /** The pause between two submissions to the same site. A burst of applications from one person reads as a robot; one form at a time is most of the pacing already. */
  submitGapMs: 5_000,
  /** Longer pauses for sites that react to bursts. Greenhouse asked for an emailed code on 7 of 13 forms sent within minutes. */
  submitGapByHost: { "greenhouse.io": 90_000 } as Record<string, number>,
  /** The most forms one run takes from the same employer. The rest stay queued for another run. */
  perEmployerPerRun: 3,
  /** The pause between two submissions to the same employer, so several of its roles do not arrive within a minute. */
  employerGapMs: 8 * 60_000,
  /** The most pages of one form the tool will walk. A form that goes on longer is left for the person. */
  maxPages: 8,
  /** How long `resume` watches one waiting form for the person to finish it. */
  resumeWaitMs: 5 * 60_000,
  /** How long `apply` on a job the person named waits at a sign-in for them to sign in, before it leaves the page open and moves on. */
  signInWaitMs: 5 * 60_000,
  /** A form kept open for the person is given up after this long: its session has usually expired by then. */
  waitingExpiryHours: 12,
  /** How long an abandoned fill is given to stop before its form is tried again. */
  abortGraceMs: 5_000,
  /** How many times a form is opened and filled when values did not land. The second go comes when the other forms are done, with the window to itself. */
  fillAttempts: 2,
  /** How much of a page's own text `inspect --text` prints. */
  inspectChars: 12_000,
  /** How many times the writer is asked about one page: once, then again with what did not land and why, as long as a round changes something. */
  resolveRounds: 3,
  /** How many times a page whose Next did not move the form is put right, or pressed again, before the form is left for the person. */
  nextRetries: 2,
  /** Longest one form may take to open and fill. A page that never settles is recorded as blocked instead of holding up the run. */
  fillTimeoutMs: 180_000,
  /** Forms handed to the writer at once. Lower it to 1 when a local writer shares the GPU (JEV_WRITER_CONCURRENCY). */
  writerConcurrency: envCount("JEV_WRITER_CONCURRENCY", 3),
  hostGapMs: 1_000,
} as const;
