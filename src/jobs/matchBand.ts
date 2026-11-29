/** How closely a rated job matches, in plain bands the run can act on. */
import { MATCH } from "../config.js";
import type { NoulAnswer } from "../jev/types.js";
import type { FitResult } from "./rate.js";

export type MatchBand = "exact" | "partial" | "none";

/** An exact match may be sent unattended; a partial match is for the person to apply by hand. */
export function bandOf(fit: FitResult | null | undefined): MatchBand {
  if (!fit || fit.decision !== "apply" || fit.skipReason) return "none";
  const stack = fit.components.stackMatch ?? 0;
  const region = (fit.answers.india_resident_eligible as NoulAnswer | undefined)?.noul ?? 0;
  if (fit.score >= MATCH.exact && stack * 4 >= MATCH.minStack && region >= MATCH.minRemoteRegion) return "exact";
  if (fit.score >= MATCH.partial) return "partial";
  return "none";
}

/** Why a partial match was held, for the by-hand list. */
export function partialReason(fit: FitResult | null | undefined): string {
  if (!fit) return "partial match: no rating";
  const gaps: string[] = [];
  if ((fit.components.stackMatch ?? 0) * 4 < MATCH.minStack) gaps.push(`stack ${(fit.components.stackMatch ?? 0) * 4}/4`);
  const region = (fit.answers.india_resident_eligible as NoulAnswer | undefined)?.noul;
  if (region !== undefined && region < MATCH.minRemoteRegion) gaps.push("region eligibility");
  const missing = fit.reasons.filter((r) => /missing|not stated|unknown/i.test(r)).slice(0, 2);
  gaps.push(...missing);
  return `partial match: ${gaps.length ? gaps.join(", ") : `fit ${fit.score} below ${MATCH.exact}`}`;
}
