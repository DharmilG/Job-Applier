/**
 * The fit rating. One JEV call per job with every question the pipeline
 * might need (speculative fan-out). Code turns the typed answers into a
 * composite score, hard skips, and human-readable reasons.
 */
import { FIT_WEIGHTS, GRADUATION_MISMATCH_MULTIPLIER, RECENCY_FLOOR, DISCOVER, WANTS, jevLocal } from "../config.js";
import type { JevClient } from "../jev/client.js";
import { choice, noul, score, scoreToUnit } from "../jev/questions.js";
import type { Answer, ChoiceAnswer, Questions } from "../jev/types.js";
import { monthName, sponsorshipLater, usStatus, type Profile } from "../profile/schema.js";
import { locationTier, type LocationTier } from "./hardFilters.js";
import { fastReject } from "./fastGate.js";
import { ageDays, type Job } from "./normalize.js";
import { hashOf, type KeyedCache } from "../util/cache.js";
import { LEVEL_WORDS, levelRefusedByTitle, placeMultiplier, wantsOf, type Level, type Wants } from "./wants.js";

const LEVELS5 = ["None", "Weak", "Partial", "Strong", "Near exact"];

/** Kev-4B compresses good fresher matches into 2.2–3.1 / 4; this curve restores useful spread. */
export const LOCAL_LEVEL_POINTS = [0, 0.2, 0.65, 1, 1] as const;
export function calibratedUnit(scoreValue: number, levels: number): number {
  if (!jevLocal() || levels !== LOCAL_LEVEL_POINTS.length) return scoreToUnit(scoreValue, levels);
  const clamped = Math.min(levels - 1, Math.max(0, scoreValue));
  const lo = Math.floor(clamped);
  const hi = Math.min(levels - 1, lo + 1);
  const fraction = clamped - lo;
  const from = LOCAL_LEVEL_POINTS[lo] ?? 0;
  const to = LOCAL_LEVEL_POINTS[hi] ?? from;
  return Math.min(1, Math.max(0, from * (1 - fraction) + to * fraction));
}

/** An explicit Indian place in the structured location or header wins over a model's "unclear". */
const INDIA_HEADER = /\b(india|bengaluru|bangalore|mumbai|pune|ahmedabad|gandhinagar|hyderabad|delhi ncr|delhi|gurugram|gurgaon|noida|chennai|kolkata)\b/i;

/** The term criteria, worded for the candidate's own graduation year so the same code serves any class. */
function termCriteria(gradMonth: number, gradYear: number, months?: number): Record<string, string> {
  const grad = `${monthName(gradMonth)} ${gradYear}`;
  return {
    summer: `Summer ${gradYear} internship or co-op (roughly May to August ${gradYear})${months ? ` of about ${months} months` : ""}`,
    new_grad: `Full-time role a candidate graduating in ${grad} could start by mid ${gradYear}`,
    winter: `Winter or Spring ${gradYear} term (January to April ${gradYear})`,
    earlier: `Fall ${gradYear - 1} or starts before January ${gradYear}`,
    other: "A different term, rolling with no term stated, or unclear",
  };
}

/** Every question for one posting, with the term and graduation wording taken from the profile. */
export function fitQuestions(profile: Pick<Profile, "education"> & Partial<Pick<Profile, "preferences">>): Questions {
  const edu = profile.education[0];
  const areas = (profile.preferences?.engineeringAreas ?? []).map((s) => s.trim()).filter(Boolean);
  const months = profile.preferences?.internshipMonths;
  const month = edu?.gradMonth ?? 4;
  const year = edu?.gradYear ?? new Date().getUTCFullYear() + 1;
  return {
    ...FIT_QUESTIONS,
    term: choice("Which term or start does this posting target?", termCriteria(month, year, months)),
    graduation_excluded: noul(`Does the posting require a graduation date or year of study that a candidate graduating in ${monthName(month)} ${year} does not meet?`, {
      true: `It names a graduation window, class year or "returning to school after" rule that excludes ${monthName(month)} ${year}`,
      false: `No graduation requirement is stated, or ${monthName(month)} ${year} fits it`,
    }),
    // Only when the person named areas, so the ratings cached for every other profile stay valid.
    ...(areas.length ? { area_match: score(`How closely does the role's main area of engineering match the areas the candidate prefers, best first: ${areas.join(", ")}?`, LEVELS5) } : {}),
  };
}

export const FIT_QUESTIONS: Questions = {
  is_software_role: noul("Is this a software engineering or software developer role (writing application, backend, frontend, mobile, infrastructure or platform code)?", {
    true: "The day-to-day work is writing software",
    false: "Hardware, data science, analytics, product, research, IT support, or anything else",
  }),
  level: choice("What level is this posting?", {
    internship: "Internship, co-op, student or work term",
    new_grad: "New grad, early career, entry level, or junior with 0 to 2 years",
    experienced: "Requires 3 or more years of professional experience, or is mid, senior or staff",
    other: "Unclear or not a job posting",
  }),
  is_unpaid: noul("Does the posting say the role is unpaid, volunteer, or for academic credit only?"),
  needs_advanced_degree: noul("Does the posting require (not merely prefer) a Master's degree or PhD?"),
  requires_non_india_office: noul("Does this role require the person to work from an office outside India, with no India office option? Treat hybrid or on-site in India as false, and hybrid or on-site in the US, EU, UK or Canada as true.", {
    true: "The role requires an office outside India, or a hybrid/on-site schedule outside India, and India is not offered as an option",
    false: "The role is remote, India is one of the office options, or the office is inside India",
  }),
  india_resident_eligible: noul("Can a candidate residing in India apply to this role, including work authorization and remote-region rules? Treat US-only, EU-only and UK-only roles as false.", {
    true: "A candidate resident in India is eligible, including India on-site, India remote and worldwide or APAC remote",
    false: "The role is limited to another country or requires authorization a person resident in India does not have",
  }),
  term: choice("Which term or start does this posting target?", termCriteria(4, new Date().getUTCFullYear() + 1)),
  graduation_excluded: noul("Does the posting require a graduation date or year of study the candidate does not meet?"),
  returning_student_required: noul("Does the posting require the candidate to return to school after the internship?"),
  stack_match: score("How well does the candidate's technical stack match what the posting asks for?", LEVELS5),
  experience_match: score("How well does the candidate's experience level and background match what the posting asks for?", LEVELS5),
  location_tier: choice("Where is the role?", {
    vancouver: "Vancouver or the Lower Mainland, BC",
    canada: "Elsewhere in Canada",
    remote: "Remote, and not restricted to the United States",
    us: "In the United States, or remote restricted to the United States",
    international: "Outside Canada and the United States",
    unclear: "Not stated",
  }),
  interview_practical: noul("Does the posting describe a practical interview process (take-home, pair programming, project review, or AI tools permitted) rather than algorithm puzzles?"),
  callback_likelihood: score("Given everything, how likely is this candidate to be invited to interview if they apply?", [
    "Very unlikely", "Unlikely", "Possible", "Likely", "Very likely",
  ]),
  needs_account: noul("Does applying require creating an account or logging in on the company's own careers portal (as opposed to a single form)?"),
  requires_references: noul("Does the posting say references are required with the application?"),
};

export type FitResult = {
  score: number;
  decision: "apply" | "below_threshold" | "skip";
  skipReason: string | null;
  reasons: string[];
  components: Record<string, number>;
  locationTier: LocationTier;
  answers: Record<string, Answer>;
};

export function buildFitState(job: Job, profile: Profile, now = new Date()): Record<string, unknown> {
  const age = ageDays(job, now);
  return {
    job: {
      company: job.company,
      title: job.title,
      locations: job.locations,
      posted_days_ago: age,
      terms_from_source: job.terms,
      sponsorship_flag_from_source: job.sponsorship,
      description: job.description || "(no description available; judge from the title and company)",
    },
    candidate: {
      summary: profile.summary,
      skills: profile.skills,
      facts: profile.facts,
      graduation: profile.education[0] ? `${monthName(profile.education[0].gradMonth)} ${profile.education[0].gradYear}` : "not given",
      citizenship: profile.workAuthorization.citizenships,
      authorized_to_work_in: profile.workAuthorization.authorizedCountries,
      residence_country: profile.address.country,
      // Only when the profile lists any, so the ratings cached for every other profile stay valid.
      ...(sponsorshipLater(profile).length ? { authorized_now_but_needs_sponsorship_later_in: sponsorshipLater(profile) } : {}),
      preferred_locations: profile.preferences.preferredLocations,
      ...(profile.preferences.engineeringAreas?.length ? { preferred_engineering_areas: profile.preferences.engineeringAreas } : {}),
    },
  };
}

/**
 * What a rating depends on: the posting as JEV sees it, the candidate, and the questions. The
 * posting's age is left out. It changes every day, it is not what the questions are about, and
 * the score takes it from the date, not from JEV.
 */
export function ratingKey(job: Job, profile: Profile): string {
  const state = buildFitState(job, profile, new Date(0)) as { job: Record<string, unknown>; candidate: unknown };
  const { posted_days_ago: _age, ...posting } = state.job;
  // Version 3: the two atomic India geo questions replace work_auth and remote_region_eligible.
  return hashOf({ version: 3, id: job.id, posting, candidate: state.candidate, questions: fitQuestions(profile) });
}

/** Rates a posting. With a cache, an unchanged posting gets the answers JEV gave before, and the score is worked out afresh for today. */
export async function rateJob(jev: JevClient, job: Job, profile: Profile, now = new Date(), cache?: KeyedCache<Record<string, Answer>>): Promise<FitResult> {
  const quick = fastReject(job, job.description ?? "");
  if (quick) {
    return { score: 0, decision: "skip", skipReason: quick, reasons: [quick], components: {}, locationTier: locationTier(job.locations), answers: {} };
  }
  const key = cache ? ratingKey(job, profile) : "";
  let answers = cache?.get(key);
  if (!answers) {
    answers = await jev.decide(buildFitState(job, profile, now), fitQuestions(profile), `rate:${job.company}:${job.title}`);
    cache?.set(key, answers);
  }
  return scoreFromAnswers(job, answers, now, usStatus(profile), wantsOf(profile));
}

const NO_WANTS: Wants = { levels: [], places: [], remote: "open", relocate: true, areas: [] };

export function scoreFromAnswers(job: Job, answers: Record<string, Answer>, now = new Date(), us: { authorized: boolean; citizen: boolean } = { authorized: false, citizen: false }, wants: Wants = NO_WANTS): FitResult {
  // A rating saved before a question existed simply lacks it; that reads as "no". A refusal is an
  // answer that cannot be used: core gates fail closed, optional ones are ignored.
  const a = (k: string) => answers[k];
  const n = (k: string) => { const x = a(k); return x?.type === "noul" ? x.noul : 0; };
  const c = (k: string) => { const x = a(k); return x?.type === "choice" ? x : undefined; };
  const s = (k: string) => { const x = a(k); return x?.type === "score" ? x : undefined; };
  const refused = (k: string) => a(k)?.type === "refusal";
  const reasons: string[] = [];

  const codeTier = locationTier(job.locations);
  const explicitIndia = INDIA_HEADER.test(`${job.locations.join(" ")} ${job.title} ${job.company}`);
  const tier: LocationTier = codeTier !== "unclear" ? codeTier : explicitIndia ? "india" : ((c("location_tier")?.choice as LocationTier | undefined) ?? "unclear");

  const regionAnswer = a("india_resident_eligible");
  let skipReason: string | null = null;
  if (["is_software_role", "level", "requires_non_india_office", "india_resident_eligible"].some(refused)) skipReason = "the decision model refused a geo or core judgement";
  else if (n("is_software_role") < 0.5) skipReason = "not a software role";
  else if (c("level")?.choice === "experienced" && (c("level")?.confidence ?? 0) >= 0.6) skipReason = "requires professional experience";
  else if (n("is_unpaid") > 0.7) skipReason = "unpaid";
  else if (n("needs_advanced_degree") > 0.7) skipReason = "advanced degree required";
  else if (n("requires_non_india_office") > 0.5) skipReason = "role requires an office outside India";
  else if (regionAnswer?.type === "noul" && regionAnswer.noul < 0.5) skipReason = "the role is not open to a candidate resident in India";
  else if (job.ats === "other" && n("needs_account") > 0.9) skipReason = "needs an account to apply";
  else if (n("requires_references") > 0.85) skipReason = "references required";
  else if (levelRefusedByTitle(job.title, wants)) skipReason = levelRefusedByTitle(job.title, wants);
  else if (unwantedLevel(c("level"), wants)) skipReason = `${c("level")?.choice === "internship" ? "an internship" : "a full-time role"}, and you asked for ${wants.levels.map((l) => LEVEL_WORDS[l]).join(" or ")}`;

  const level = c("level")?.choice;
  const levelFit = wants.levels.length && (level === "internship" || level === "new_grad") && !wants.levels.includes(level as Level)
    ? WANTS.otherLevelFit
    : ({ internship: 1, new_grad: 1, experienced: 0.1, other: 0.3 }[level ?? "other"] ?? 0.3);
  const termFit = ({ summer: 1, new_grad: 1, winter: 0.8, earlier: 0.3, other: 0.5 }[c("term")?.choice ?? "other"]) ?? 0.5;
  const components = {
    stackMatch: calibratedUnit(s("stack_match")?.score ?? 0, LEVELS5.length),
    experienceMatch: calibratedUnit(s("experience_match")?.score ?? 0, LEVELS5.length),
    callbackLikelihood: calibratedUnit(s("callback_likelihood")?.score ?? 0, 5),
    levelFit,
    termFit,
    interviewPractical: n("interview_practical"),
  };
  let base = 0;
  for (const [k, w] of Object.entries(FIT_WEIGHTS)) base += w * (components[k as keyof typeof components] ?? 0);
  // With areas named, the area match joins the score and the weights are scaled back to a total of one.
  const area = a("area_match");
  if (wants.areas.length && area?.type === "score") {
    const areaMatch = calibratedUnit(area.score, LEVELS5.length);
    (components as Record<string, number>).areaMatch = areaMatch;
    const total = Object.values(FIT_WEIGHTS).reduce((a, b) => a + b, 0);
    base = (base + WANTS.areaWeight * areaMatch) / (total + WANTS.areaWeight);
  }
  const age = ageDays(job, now);
  const recency = age === null ? 0.85 : 1 - (1 - RECENCY_FLOOR) * Math.min(1, age / DISCOVER.maxAgeDays);
  // The candidate may still apply, so a graduation window that excludes them lowers the rank instead of dropping the job.
  const gradExcluded = n("graduation_excluded") > 0.7;
  const scoreValue = Math.round(base * placeMultiplier(job, tier, wants) * recency * (gradExcluded ? GRADUATION_MISMATCH_MULTIPLIER : 1) * 1000) / 1000;

  if (n("india_resident_eligible") < 0.75 && n("india_resident_eligible") >= 0.5) reasons.push("work authorization or region unclear");
  if (tier === "us" && !us.authorized) reasons.push("US role, sponsorship not stated");
  if (gradExcluded) reasons.push("asks for a different graduation date");
  if (n("returning_student_required") > 0.6) reasons.push("may require returning to school after the term");
  if (n("interview_practical") > 0.6) reasons.push("practical interview process");
  reasons.push(`stack ${LEVELS5[Math.round(s("stack_match")?.score ?? 0)] ?? ""}`.toLowerCase());
  reasons.push(`callback ${s("callback_likelihood")?.legend?.[String(Math.round(s("callback_likelihood")?.score ?? 0))] ?? ""}`.toLowerCase());

  const decision: FitResult["decision"] = skipReason ? "skip" : scoreValue >= DISCOVER.applyThreshold ? "apply" : "below_threshold";
  return { score: scoreValue, decision, skipReason, reasons, components, locationTier: tier, answers };
}

/** True when the rating is sure the job is a kind the person did not ask for. */
function unwantedLevel(level: ChoiceAnswer | undefined, w: Wants): boolean {
  if (!w.levels.length || !level) return false;
  if (level.choice !== "internship" && level.choice !== "new_grad") return false;
  return !w.levels.includes(level.choice as Level) && level.confidence >= WANTS.levelSkipConfidence;
}
