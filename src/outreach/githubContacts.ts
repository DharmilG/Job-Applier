/**
 * Public GitHub org and commit emails. No key is required; an optional GITHUB_TOKEN is registered
 * as a secret and never logged. Only addresses on the company's own domain are kept.
 */
import { getJson as httpGetJson } from "../util/http.js";
import { registerSecret } from "../util/redact.js";
import { contact, roleKindFor } from "./deepContacts.js";
import { githubLanguagesFromData } from "./techStack.js";
import { PublicContact } from "../sources/xSchema.js";

const BOT = /^(?:dependabot|github-actions|renovate|bot|ci|noreply|no-reply)/i;

export type GithubDeps = {
  getJson?: (url: string, headers: Record<string, string>) => Promise<unknown>;
  token?: string;
  now?: () => Date;
};

/** A verified github.com/<org> link on the company's own site; never a docs or feature path. */
export function githubOrgFromHtml(html: string): string | null {
  const reserved = new Set(["features", "topics", "sponsors", "marketplace", "apps", "login", "signup", "orgs", "settings", "about", "pricing", "docs"]);
  for (const m of html.matchAll(/https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)/gi)) {
    const org = m[1] ?? "";
    if (org.length < 2 || reserved.has(org.toLowerCase())) continue;
    return org;
  }
  return null;
}

function isOwnDomain(email: string, domain: string): boolean {
  const host = email.split("@")[1]?.toLowerCase() ?? "";
  return host === domain.toLowerCase() || host.endsWith(`.${domain.toLowerCase()}`);
}

/** Walks public GitHub JSON for email strings, keeping only real people on the target domain. */
export function githubEmailsFromData(value: unknown, domain: string, sourceUrl: string, foundAt: string): PublicContact[] {
  const out: PublicContact[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown, depth: number): void => {
    if (depth > 10 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return; }
    const obj = node as Record<string, unknown>;
    for (const [key, child] of Object.entries(obj)) {
      if ((key.toLowerCase() === "email" || key.toLowerCase() === "author_email") && typeof child === "string") {
        const email = child.trim().toLowerCase();
        const local = email.split("@")[0] ?? "";
        if (!isOwnDomain(email, domain) || BOT.test(local) || /users\.noreply\.github\.com$/i.test(email)) continue;
        const name = typeof obj.name === "string" ? obj.name : typeof obj.login === "string" ? obj.login : "";
        const c = contact(email, "github_public", `github:${sourceUrl}`, sourceUrl, foundAt, 0.8);
        if (!c) continue;
        // A commit author on a public repo is an engineer; the local part alone reads as "general".
        if (/\/commits\b/i.test(sourceUrl) || "author" in obj || "commit" in obj) c.roleKind = "engineering";
        if (name) c.name = name.slice(0, 120);
        if (!seen.has(c.email)) { seen.add(c.email); out.push(c); }
      } else walk(child, depth + 1);
    }
  };
  walk(value, 0);
  return out;
}

/** Queries a handful of public endpoints. Any failure is skipped, never guessed. */
export async function discoverGithubContacts(org: string, domain: string, deps: GithubDeps = {}): Promise<PublicContact[]> {
  const safeOrg = org.replace(/[^A-Za-z0-9_.-]/g, "");
  if (!safeOrg) return [];
  const token = deps.token ?? process.env.GITHUB_TOKEN?.trim();
  if (token) registerSecret(token);
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "jev-job-search",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const getJson = deps.getJson ?? ((url: string) => httpGetJson(url, { headers, cacheMs: 0 }));
  const now = deps.now ?? (() => new Date());
  const foundAt = now().toISOString();
  const out: PublicContact[] = [];
  const seen = new Set<string>();
  const collect = async (url: string): Promise<void> => {
    try {
      const data = await getJson(url, headers);
      for (const c of githubEmailsFromData(data, domain, url, foundAt)) {
        if (!seen.has(c.email)) { seen.add(c.email); out.push(c); }
      }
    } catch {
      /* an unavailable public endpoint says nothing; no secret or body is logged */
    }
  };
  const orgUrl = `https://api.github.com/orgs/${encodeURIComponent(safeOrg)}`;
  await collect(orgUrl);
  const reposUrl = `https://api.github.com/orgs/${encodeURIComponent(safeOrg)}/repos?sort=updated&per_page=5`;
  let repos: { name?: string }[] = [];
  try {
    const data = await getJson(reposUrl, headers);
    for (const c of githubEmailsFromData(data, domain, reposUrl, foundAt)) if (!seen.has(c.email)) { seen.add(c.email); out.push(c); }
    if (Array.isArray(data)) repos = data as { name?: string }[];
  } catch {
    /* optional */
  }
  for (const repo of repos.slice(0, 3)) {
    const name = repo.name;
    if (!name || !/^[A-Za-z0-9_.-]+$/.test(name)) continue;
    await collect(`https://api.github.com/repos/${encodeURIComponent(safeOrg)}/${encodeURIComponent(name)}/commits?per_page=5`);
  }
  // Turn a GitHub login into a real public display name when GitHub exposes one.
  for (const c of out) {
    const login = (c.name ?? "").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{1,38}$/.test(login) || /\s/.test(login)) continue;
    try {
      const user = await getJson(`https://api.github.com/users/${encodeURIComponent(login)}`, headers) as { name?: string } | null;
      const display = user?.name?.trim();
      if (display && /^[A-Z][a-z]{1,18}(\s[A-Z][a-z]{1,18})?$/.test(display)) c.name = display;
    } catch {
      /* a missing profile keeps the login; the greeting sanitizer will not use it */
    }
  }
  return out;
}

/** Kept for callers that only need the role of a GitHub contact. */
export const githubRole = roleKindFor;

/** Repo languages of a public GitHub org, most common first. Re-exported for the stack detector. */
export { githubLanguagesFromData as parseGithubLanguages } from "./techStack.js";

/** Reads the public repo-language signal of a GitHub org without touching any contact data. */
export async function detectGithubOrgStack(org: string, deps: GithubDeps = {}): Promise<string[]> {
  const safeOrg = org.replace(/[^A-Za-z0-9_.-]/g, "");
  if (!safeOrg) return [];
  const token = deps.token ?? process.env.GITHUB_TOKEN?.trim();
  if (token) registerSecret(token);
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "jev-job-search",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const getJson = deps.getJson ?? ((url: string) => httpGetJson(url, { headers, cacheMs: 0 }));
  try {
    const data = await getJson(`https://api.github.com/orgs/${encodeURIComponent(safeOrg)}/repos?sort=updated&per_page=30`, headers);
    return githubLanguagesFromData(data);
  } catch {
    return [];
  }
}
