/** ATS adapters must keep structured workplace metadata for the deterministic geo gate. */
import { describe, expect, it, vi } from "vitest";

const { getJson } = vi.hoisted(() => ({ getJson: vi.fn() }));
vi.mock("../src/util/http.js", () => ({ getJson }));

import { fetchAshbyBoard } from "../src/sources/ats/ashby.js";
import { fetchGreenhouseBoard } from "../src/sources/ats/greenhouse.js";
import { fetchLeverBoard } from "../src/sources/ats/lever.js";

describe("ATS workplace metadata", () => {
  it("keeps Greenhouse workplaceType and offices", async () => {
    getJson.mockResolvedValueOnce({
      jobs: [{
        id: 1, title: "Software Engineer Intern", absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1",
        location: { name: "San Francisco, CA" }, offices: [{ name: "San Francisco", location: "San Francisco, CA" }],
        first_published: "2026-11-28", content: "Remote (Hybrid in San Francisco, CA — 3 days/week)", workplaceType: "Hybrid",
      }],
    });
    const jobs = await fetchGreenhouseBoard("acme", "Acme");
    expect(jobs[0]?.workplaceType).toBe("Hybrid");
    expect(jobs[0]?.offices).toEqual(["San Francisco, CA"]);
  });

  it("keeps Ashby isRemote and workplaceType", async () => {
    getJson.mockResolvedValueOnce({
      jobs: [{
        id: "a", title: "Software Engineer Intern", jobUrl: "https://jobs.ashbyhq.com/acme/8c035d3d-081d-4c8a-914a-72f4efaad254",
        location: "Bengaluru, India", publishedAt: "2026-11-28", isRemote: false, workplaceType: "Hybrid", descriptionPlain: "Hybrid — 3 days/week in Bengaluru, India",
      }],
    });
    const jobs = await fetchAshbyBoard("acme", "Acme");
    expect(jobs[0]?.workplaceType).toBe("Hybrid");
    expect(jobs[0]?.isRemote).toBe(false);
  });

  it("keeps Lever isRemote and workplaceType when present", async () => {
    getJson.mockResolvedValueOnce([{
      id: "l", text: "Software Engineer Intern", hostedUrl: "https://jobs.lever.co/acme/8c035d3d-081d-4c8a-914a-72f4efaad254",
      createdAt: 1764000000000, categories: { location: "Remote", workplaceType: "Remote" }, isRemote: true, descriptionPlain: "Remote, worldwide",
    }]);
    const jobs = await fetchLeverBoard("acme", "Acme");
    expect(jobs[0]?.workplaceType).toBe("Remote");
    expect(jobs[0]?.isRemote).toBe(true);
  });
});
