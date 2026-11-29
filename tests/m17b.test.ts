/** Milestone 17b: local-company dorks and X author classification, offline. */
import { describe, expect, it } from "vitest";
import { LOCAL_PACKS, localDailyCap, localQuery } from "../src/sources/localCompanies.js";
import { classifyXAuthor, isAggregator } from "../src/sources/xDiscover.js";
import { CapturedTweet } from "../src/sources/xSchema.js";

const tweet = (handle: string, text: string) => CapturedTweet.parse({
  tweetUrl: `https://x.com/${handle}/status/1`, tweetId: "1", authorHandle: handle, text, sourceKind: "search",
});

describe("local company packs", () => {
  it("targets India cities and remote companies while excluding fee traps", () => {
    expect(LOCAL_PACKS.length).toBeGreaterThanOrEqual(6);
    expect(localDailyCap()).toBeGreaterThanOrEqual(5);
    for (const pack of LOCAL_PACKS) {
      const q = localQuery(pack);
      expect(q).toContain("-bond");
      expect(q).toContain("-naukri");
      expect(q).toContain("engineering");
    }
    expect(localQuery("ahmedabad")).toContain("Gandhinagar");
    expect(localQuery("remote")).toContain("APAC");
  });
});

describe("X author classification", () => {
  it("blocks known aggregator bots", () => {
    expect(isAggregator("visajobsdaily")).toBe(true);
    expect(isAggregator("rozgarjobsdotin")).toBe(true);
    expect(isAggregator("techjobs")).toBe(true);
  });
  it("classifies without a model call for obvious cases", async () => {
    expect(await classifyXAuthor(tweet("visajobsdaily", "Hiring backend intern in Pune"))).toBe("job_aggregator_bot");
    expect(await classifyXAuthor(tweet("real_founder", "We are hiring a backend engineer for our team"))).toBe("founder_or_hiring_manager");
    expect(await classifyXAuthor(tweet("someone", "Just watched a movie"))).toBe("irrelevant");
  });
});
