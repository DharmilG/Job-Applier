/** Seed boards for India and APAC remote discovery. The real file is private; the example is tracked. */
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { PATHS } from "../config.js";
import type { Board } from "./companies.js";

export const TargetFile = z.object({
  version: z.literal(1).default(1),
  boards: z.array(z.object({
    ats: z.enum(["greenhouse", "lever", "ashby"]),
    slug: z.string().min(1),
    company: z.string().min(1),
    region: z.string().default(""),
  })).default([]),
  ycSlugs: z.array(z.string().min(1)).default([]),
});
export type TargetFile = z.infer<typeof TargetFile>;

export function loadTargets(file = PATHS.companiesTarget): TargetFile {
  const source = existsSync(file) ? file : PATHS.companiesTargetExample;
  try {
    return TargetFile.parse(JSON.parse(readFileSync(source, "utf8")));
  } catch {
    return TargetFile.parse({});
  }
}

export function targetBoards(file = PATHS.companiesTarget): Board[] {
  return loadTargets(file).boards.map((b) => ({ ats: b.ats, slug: b.slug, company: b.company }));
}

/** YC company slugs, used only to build public job-page URLs. */
export function ycSlugs(file = PATHS.companiesTarget): string[] {
  return loadTargets(file).ycSlugs;
}
