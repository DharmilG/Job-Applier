/** Zero-cost pre-JEV gate. Only obvious, deterministic refusals are rejected here. */
import { postDescribeFilter } from "./hardFilters.js";
import type { Job } from "./normalize.js";

const CLEAR_NON_SOFTWARE = /^(hardware|mechanical|electrical|civil|chemical|aerospace|manufacturing|industrial|product manager|program manager|project manager|product designer|graphic designer|marketing|sales|recruit|accountant|teacher|nurse|psychiatrist)\b/i;
const CLEAR_UNPAID = /\b(unpaid|volunteer|academic credit only|training fee|pay after placement|placement fee|service agreement)\b/i;

/** Returns a skip reason when the model call can be avoided with certainty. */
export function fastReject(job: Job, description = ""): string | null {
  if (postDescribeFilter(job, description)) return "role is geo-restricted outside India/APAC";
  if (CLEAR_NON_SOFTWARE.test(job.title.trim())) return "title is not a software role";
  if (CLEAR_UNPAID.test(`${job.title} ${description}`.slice(0, 2000))) return "unpaid, volunteer or fee-based role";
  return null;
}
