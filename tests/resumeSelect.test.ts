import { describe, expect, it } from "vitest";
import { chooseResume, mentionsGo } from "../src/documents/resumeSelect.js";
import { loadProfile } from "../src/profile/schema.js";
import { PATHS } from "../src/config.js";
import type { Job } from "../src/jobs/normalize.js";

const profile = loadProfile(PATHS.profileExample);
const job = (description: string, title = "Software Engineer Intern"): Job => ({
  id: "j", source: "test", company: "Example", title, url: "https://boards.greenhouse.io/example/jobs/1",
  ats: "greenhouse", locations: ["Remote"], postedAt: null, terms: [], sponsorship: "unknown",
  degrees: [], category: null, description,
});

describe("resume selection", () => {
  it("does not treat ordinary English 'go' as a Go requirement", () => {
    expect(mentionsGo("We are ready to go to market.")).toBe(false);
    expect(mentionsGo("Strong experience with Go and microservices required.")).toBe(true);
  });

  it("uses the default resume while the Go variant is disabled", () => {
    const choice = chooseResume(job("Go, Golang, backend engineer"), profile);
    expect(choice.variant).toBe("default");
    expect(choice.path).toBe(profile.resume.path);
  });

  it("uses the Go resume only when enabled and Go is a real requirement", () => {
    const enabled = { ...profile, resumeVariants: { go: { path: "/tmp/go.pdf", filename: "go.pdf", enabled: true } } };
    expect(chooseResume(job("Go backend engineer, REST APIs"), enabled).variant).toBe("go");
    expect(chooseResume(job("We are ready to go to market"), enabled).variant).toBe("default");
    expect(chooseResume(job("Golang"), enabled).variant).toBe("go");
  });
});
