/** Milestone 19 deep email discovery, all offline with injected HTTP, DNS and search. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeCfEmail, decodeCfEmails, extractJsonLdEmails, decodeObfuscatedText, extractDeepEmails, extractHydrationEmails, extractSitemapUrls } from "../src/outreach/deepContacts.js";
import { githubOrgFromHtml, githubEmailsFromData, discoverGithubContacts } from "../src/outreach/githubContacts.js";
import { hunterEmails, hunterQueryUrl } from "../src/outreach/paidEmailApis.js";
import { findContacts, domainEmailQuery } from "../src/outreach/findContacts.js";
import { scrub } from "../src/util/redact.js";

const dirs: string[] = [];
const NOW = () => new Date("2026-11-29T09:00:00Z");
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  delete process.env.HUNTER_API_KEY;
});

const cfEncode = (email: string, key = 0x2a): string =>
  [key, ...[...Buffer.from(email, "utf8")].map((b) => b ^ key)].map((b) => b.toString(16).padStart(2, "0")).join("");

describe("Cloudflare decoders", () => {
  it("decodes a data-cfemail and a /cdn-cgi/l/email-protection hex payload", () => {
    const hex = cfEncode("founder@acme.invalid");
    expect(decodeCfEmail(hex)).toBe("founder@acme.invalid");
    const html = `<a data-cfemail="${hex}">contact</a><a href="/cdn-cgi/l/email-protection#${hex}">mail</a>`;
    const found = decodeCfEmails(html, "https://acme.invalid/contact", NOW().toISOString());
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ email: "founder@acme.invalid", discoveredVia: "cloudflare_cfemail", confidence: 0.85 });
    expect(found[0]?.evidenceSource).toContain("cfemail:");
  });

  it("decodes percent escapes and query strings without inventing an address", () => {
    expect(decodeCfEmail(cfEncode("founder%40acme.invalid?subject=hi"))).toBe("founder@acme.invalid");
    expect(decodeCfEmail("zz")).toBeNull();
  });
});

describe("JSON-LD and text de-obfuscation", () => {
  it("recurses into contactPoint.email", () => {
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","contactPoint":{"@type":"ContactPoint","email":"careers@acme.invalid"}}</script>`;
    const found = extractJsonLdEmails(html, "https://acme.invalid", NOW().toISOString());
    expect(found).toMatchObject([{ email: "careers@acme.invalid", discoveredVia: "json_ld", roleKind: "hiring" }]);
  });

  it("decodes [at]/[dot], (at)/dot and encoded mailto hrefs", () => {
    const html = `<p>founder [at] acme [dot] invalid</p><p>hr (at) acme dot invalid</p><a href="mailto%3Adev%40acme.invalid">dev</a>`;
    const found = decodeObfuscatedText(html, "https://acme.invalid", NOW().toISOString());
    const emails = found.map((c) => c.email);
    expect(emails).toContain("founder@acme.invalid");
    expect(emails).toContain("hr@acme.invalid");
    expect(emails).toContain("dev@acme.invalid");
    expect(found.every((c) => c.discoveredVia === "obfuscated_text")).toBe(true);
  });

  it("combines deep layers without duplicates", () => {
    const html = `<a data-cfemail="${cfEncode("hello@acme.invalid")}">x</a><script type="application/ld+json">{"email":"hello@acme.invalid"}</script>`;
    expect(extractDeepEmails(html, "https://acme.invalid", NOW().toISOString()).map((c) => c.email)).toEqual(["hello@acme.invalid"]);
  });

  it("keeps only relevant sitemap URLs and caps the set", () => {
    const xml = Array.from({ length: 14 }, (_, i) => `<loc>https://acme.invalid/careers/${i}</loc>`).join("")
      + "<loc>https://acme.invalid/blog/post</loc>";
    expect(extractSitemapUrls(xml)).toHaveLength(10);
    expect(extractSitemapUrls(xml)).not.toContain("https://acme.invalid/blog/post");
  });
});

describe("SPA hydration extraction", () => {
  it("finds a hidden hiring email in __NEXT_DATA__ and drops security@ from well-known text", () => {
    const html = `<script id="__NEXT_DATA__" type="application/json">{"props":{"careersEmail":"jobs@acme.invalid","security":"security@acme.invalid"}}</script>`;
    const found = extractHydrationEmails(html, "https://acme.invalid", "2026-11-30T00:00:00Z").map((c) => c.email);
    expect(found).toContain("jobs@acme.invalid");
    expect(found).not.toContain("security@acme.invalid");
  });
});

describe("public GitHub layer", () => {
  it("finds an org link but skips GitHub feature paths", () => {
    expect(githubOrgFromHtml('<a href="https://github.com/acme-labs">team</a>')).toBe("acme-labs");
    expect(githubOrgFromHtml('<a href="https://github.com/features/codespaces">x</a>')).toBeNull();
  });

  it("keeps own-domain human emails and drops bots and noreply addresses", () => {
    const data = {
      email: "founder@acme.invalid",
      login: "acme-labs",
      commits: [
        { author: { name: "Dev One", email: "dev@acme.invalid" } },
        { author: { name: "Bot", email: "12345+dependabot[bot]@users.noreply.github.com" } },
        { author: { name: "CI", email: "github-actions@acme.invalid" } },
        { author: { name: "Other", email: "someone@elsewhere.invalid" } },
      ],
    };
    const found = githubEmailsFromData(data, "acme.invalid", "https://api.github.com/orgs/acme-labs", NOW().toISOString());
    expect(found.map((c) => c.email).sort()).toEqual(["dev@acme.invalid", "founder@acme.invalid"]);
    expect(found.every((c) => c.discoveredVia === "github_public")).toBe(true);
  });

  it("queries only public endpoints with an injectable client", async () => {
    const calls: string[] = [];
    const getJson = async (url: string): Promise<unknown> => {
      calls.push(url);
      if (url.includes("/orgs/acme-labs/repos")) return [{ name: "web" }];
      if (url.includes("/commits")) return { author: { email: "dev@acme.invalid" } };
      return { email: "founder@acme.invalid" };
    };
    const found = await discoverGithubContacts("acme-labs", "acme.invalid", { getJson, now: NOW });
    expect(calls).toContain("https://api.github.com/orgs/acme-labs");
    expect(calls).toContain("https://api.github.com/repos/acme-labs/web/commits?per_page=5");
    expect(found.map((c) => c.email).sort()).toEqual(["dev@acme.invalid", "founder@acme.invalid"]);
  });
});

describe("optional Hunter fallback and redaction", () => {
  it("only calls Hunter with a key and never stores it in evidence", async () => {
    const KEY = "hunter-fake-secret-0123456789";
    process.env.HUNTER_API_KEY = KEY;
    let asked = "";
    const getJson = async (url: string): Promise<unknown> => {
      asked = url;
      return { data: { emails: [{ value: "hr@acme.invalid", confidence: 92, sources: [{ url: "https://acme.invalid/team" }] }] } };
    };
    const found = await hunterEmails("acme.invalid", { getJson, now: NOW });
    expect(found).toMatchObject([{ email: "hr@acme.invalid", discoveredVia: "hunter_api" }]);
    expect(found[0]?.confidence).toBeCloseTo(0.92);
    expect(found[0]?.evidenceSource).not.toContain(KEY);
    expect(hunterQueryUrl("acme.invalid", KEY)).toContain(KEY);
    expect(scrub(`key=${KEY} end`)).not.toContain(KEY);
    expect(asked).toContain("api.hunter.io");
    delete process.env.HUNTER_API_KEY;
    expect(await hunterEmails("acme.invalid", { getJson, now: NOW })).toEqual([]);
  });
});

describe("waterfall and daily cap", () => {
  it("uses one dork only when cheaper layers found no decision maker, and never guesses", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-deep-"));
    dirs.push(dir);
    const mxCache = path.join(dir, "mx.json");
    const pages = new Map<string, string>([
      ["https://acme.invalid/team", `<a data-cfemail="${cfEncode("hello@acme.invalid")}">hello</a>`],
      ["https://acme.invalid/sitemap.xml", "<urlset><loc>https://acme.invalid/careers/1</loc></urlset>"],
      ["https://acme.invalid/careers/1", `<script type="application/ld+json">{"email":"general@acme.invalid"}</script>`],
    ]);
    const getText = async (url: string): Promise<string> => pages.get(url) ?? "";
    const search = vi.fn(async (_query: string) => [{ url: "https://acme.invalid/team", title: "Backend", snippet: "Email founder@acme.invalid" }]);
    const resolver = async () => [{ exchange: "mail.acme.invalid", priority: 10 }];
    const scans = await findContacts("acme.invalid", NOW, { getText, search, resolver, mxCache });
    const contacts = scans[0]?.contacts ?? [];
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]?.[0]).toBe(domainEmailQuery("acme.invalid"));
    expect(contacts.map((c) => c.email)).toContain("founder@acme.invalid");
    expect(contacts.map((c) => c.email)).not.toContain("first.last@acme.invalid");
    expect(contacts.every((c) => c.mxStatus === "valid")).toBe(true);
    expect(contacts.some((c) => c.discoveredVia === "cloudflare_cfemail")).toBe(true);
    expect(contacts.some((c) => c.discoveredVia === "json_ld")).toBe(true);
    expect(contacts.some((c) => c.discoveredVia === "serper_domain_dork")).toBe(true);
  });

  it("skips the dork when a founder email was already found", async () => {
    const getText = async (url: string): Promise<string> => url === "https://acme.invalid/team" ? "founder@acme.invalid" : "";
    const search = vi.fn(async () => []);
    const resolver = async () => [{ exchange: "mail.acme.invalid", priority: 10 }];
    const scans = await findContacts("acme.invalid", NOW, { getText, search, resolver, mxCache: path.join(tmpdir(), "jev-mx-skip.json") });
    expect(search).not.toHaveBeenCalled();
    expect(scans[0]?.contacts.some((c) => c.roleKind === "founder")).toBe(true);
  });
});
