/** Funded radar: offline feeds, Kev screening, safe domains, ATS probe, dedupe and truth gate. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PATHS } from "../src/config.js";
import type { JevClient } from "../src/jev/client.js";
import { loadProfile } from "../src/profile/schema.js";
import { checkDraft } from "../src/outreach/draftEmail.js";
import {
  parseEntrackrHtml, parseRss, preFilterArticles, probeAts, registerBoard,
  resolveDomain, screenArticle, screenByKeywords, upsertLead, type Article, type Screened,
} from "../src/sources/fundedStartups.js";
import { TargetFile } from "../src/sources/companiesTarget.js";
import { loadOutreach } from "../src/sources/xDiscover.js";
import { XOutreachFile } from "../src/sources/xSchema.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const profile = loadProfile(PATHS.profileExample);
const now = new Date("2026-11-29T12:00:00Z");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); vi.restoreAllMocks(); });

function fakeJev(stage: string, software: number, o: { refusal?: boolean; spotlight?: number; hiring?: number } = {}): JevClient {
  const answers = o.refusal
    ? { is_funding_or_spotlight: { type: "refusal" }, stage: { type: "refusal" }, is_software_or_ai_product: { type: "refusal" }, india_or_remote_hiring_fit: { type: "refusal" } }
    : {
      is_funding_or_spotlight: { type: "noul", noul: o.spotlight ?? 0.95 },
      stage: { type: "choice", choice: stage, probabilities: {}, confidence: 0.9 },
      is_software_or_ai_product: { type: "noul", noul: software },
      india_or_remote_hiring_fit: { type: "noul", noul: o.hiring ?? 0.8 },
    };
  return { decide: vi.fn(async () => answers) } as unknown as JevClient;
}

function files() {
  const dir = mkdtempSync(path.join(tmpdir(), "jev-funded-"));
  dirs.push(dir);
  const outreach = path.join(dir, "outreach.json");
  const csv = path.join(dir, "outreach.csv");
  const targets = path.join(dir, "targets.json");
  writeFileSync(outreach, JSON.stringify(XOutreachFile.parse({})));
  return { outreach, csv, targets };
}

function screened(company: string, amount: string, publishedAt: string): Screened {
  const article: Article = { title: `${company} raises ${amount} seed`, url: `https://news.example/${company}-${publishedAt}`, publishedAt, html: "", source: "test" };
  return { article, company, stage: "seed", ...(amount ? { amount } : {}), investors: ["Acme Ventures"], isSoftware: 0.9, hiringFit: 0.8 };
}

describe("feed parsers", () => {
  it("reads RSS items from Inc42, YourStory and TechCrunch", () => {
    expect(parseRss(fixture("funding-inc42.xml"), "inc42")).toHaveLength(3);
    expect(parseRss(fixture("funding-yourstory.xml"), "yourstory")[0]?.title).toMatch(/Pinpoint Labs/);
    expect(parseRss(fixture("funding-techcrunch.xml"), "techcrunch")[0]?.html).toContain("vertexkit.dev");
  });
  it("reads Entrackr HTML cards", () => {
    const cards = parseEntrackrHtml(fixture("funding-entrackr.html"));
    expect(cards).toHaveLength(2);
    expect(cards[0]?.title).toMatch(/Flowkit/);
    expect(cards[0]?.publishedAt).toContain("2026-11-28");
  });
  it("drops stale or unrelated articles before rating", () => {
    const all = parseRss(fixture("funding-inc42.xml"), "inc42");
    const fresh = preFilterArticles(all, now, 14);
    expect(fresh.some((a) => /Oldcorp/.test(a.title))).toBe(false);
    expect(fresh).toHaveLength(2);
  });
});

describe("Kev screening", () => {
  const article = parseRss(fixture("funding-inc42.xml"), "inc42")[0]!;
  it("keeps a seed software company", async () => {
    expect(await screenArticle(fakeJev("seed", 0.9), article, profile, now)).not.toBeNull();
  });
  it("keeps a bootstrapped AI devtool only when enabled", async () => {
    const bootstrapped = parseRss(fixture("funding-inc42.xml"), "inc42")[1]!;
    expect(await screenArticle(fakeJev("bootstrapped", 0.9), bootstrapped, profile, now, true)).not.toBeNull();
    expect(await screenArticle(fakeJev("bootstrapped", 0.9), bootstrapped, profile, now, false)).toBeNull();
  });
  it("drops bootstrapped non-software, later stage and refusals", async () => {
    expect(await screenArticle(fakeJev("bootstrapped", 0.4), article, profile, now)).toBeNull();
    expect(await screenArticle(fakeJev("later_stage", 0.95), article, profile, now)).toBeNull();
    expect(await screenArticle(fakeJev("seed", 0.9, { refusal: true }), article, profile, now)).toBeNull();
  });
  it("uses headline keywords when rating is off", () => {
    expect(screenByKeywords(article)?.stage).toBe("series_a");
    expect(screenByKeywords(parseRss(fixture("funding-inc42.xml"), "inc42")[2]!)).toBeNull();
  });
});

describe("safe domain resolution", () => {
  it("finds the startup link and refuses social, news and blind guesses", () => {
    const article = parseRss(fixture("funding-inc42.xml"), "inc42")[0]!;
    expect(resolveDomain(article, ["inc42.com"])).toBe("flowkit.ai");
    const noisy: Article = { ...article, html: '<a href="https://x.com/flowkit">x</a><a href="https://inc42.com/other">news</a><a href="https://acme.vc/portfolio">vc</a>' };
    expect(resolveDomain(noisy, ["inc42.com"])).toBeNull();
    expect(resolveDomain({ ...article, html: "" }, ["inc42.com"])).toBeNull();
  });
});

describe("ATS probe and target seeding", () => {
  it("registers only a verified active board", async () => {
    const f = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("boards-api.greenhouse.io")) return new Response(JSON.stringify({ jobs: [{ id: 1 }] }), { status: 200 });
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const board = await probeAts("Flowkit", "flowkit.ai", f);
    expect(board).toEqual({ ats: "greenhouse", slug: "flowkit" });
    const f2 = files();
    expect(registerBoard(board!, "Flowkit", f2.targets)).toBe(true);
    const target = TargetFile.parse(JSON.parse(readFileSync(f2.targets, "utf8")));
    expect(target.boards.some((b) => b.slug === "flowkit" && b.ats === "greenhouse")).toBe(true);
  });
});

describe("outreach deduplication and truth gate", () => {
  it("merges two feeds covering the same round into one lead", () => {
    const f = files();
    upsertLead(screened("Flowkit", "$12 Mn", "2026-11-28T10:00:00Z"), "flowkit.ai", undefined, [], [], f);
    upsertLead(screened("Flowkit", "$20 Mn", "2026-11-29T10:00:00Z"), "flowkit.ai", undefined, [], [], f);
    const leads = loadOutreach(f.outreach).entries;
    expect(leads).toHaveLength(1);
    expect(leads[0]?.funding?.amount).toBe("$20 Mn");
    expect(leads[0]?.sourceKind).toBe("funded_radar");
  });

  it("allows the startup's own funding facts but never invented candidate claims", () => {
    const reply = { subject: "Congrats on the round", body: "Congrats on the $12 Mn Series A from Acme Ventures. I build TypeScript backends." };
    const funding = screened("Flowkit", "$12 Mn", "2026-11-28T10:00:00Z").article && XOutreachFile.parse({ version: 1, entries: [{
      id: "x", tweetUrl: "https://news.example/flowkit", founderHandle: "flowkit", company: "Flowkit", sourceKind: "funded_radar",
      funding: { stage: "seed", amount: "$12 Mn", investors: ["Acme Ventures"], articleUrl: "https://news.example/flowkit", source: "test" },
      status: "new", discoveredAt: "2026-11-28T00:00:00Z", updatedAt: "2026-11-28T00:00:00Z",
    }] }).entries[0]!.funding;
    expect(() => checkDraft(reply, profile, "initial", { funding })).not.toThrow();
    expect(() => checkDraft(reply, profile, "initial")).toThrow(/profile does not say/);
  });
});
