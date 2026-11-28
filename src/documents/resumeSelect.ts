/** Which resume a form gets. A second resume is used only for real Go requirements and only when enabled. */
import type { Job } from "../jobs/normalize.js";
import type { Profile } from "../profile/schema.js";

export type ResumeChoice = { path: string; filename: string; variant: "default" | "go"; reason: string };

const GO = /\b(golang|go)\b/i;
const CONTEXT = /\b(experience|skills?|stack|required|requirement|strong|proficient|developer|engineer|backend|services?|microservices?|programming|language)\b/i;

/** Go is a common English word; a match counts only beside a technical requirement. */
export function mentionsGo(text: string): boolean {
  if (!GO.test(text)) return false;
  return CONTEXT.test(text) || /\bgolang\b/i.test(text);
}

export function chooseResume(job: Job, profile: Profile): ResumeChoice {
  const go = profile.resumeVariants?.go;
  if (go?.enabled && mentionsGo(job.description ?? "")) {
    return { path: go.path, filename: go.filename, variant: "go", reason: "the posting asks for Go, so the Go resume is used" };
  }
  return { path: profile.resume.path, filename: profile.resume.filename, variant: "default", reason: "the default resume is used" };
}
