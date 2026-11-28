import { describe, expect, it } from "vitest";
import { buildMime, header } from "../src/outreach/mime.js";

describe("pure Node MIME", () => {
  it("builds a multipart message with a base64 PDF attachment", () => {
    const pdf = Buffer.from("%PDF-1.4 fake resume");
    const m = buildMime({ to: "founder@example.invalid", subject: "Internship at Example", body: "Hello, I built a backend.", attachment: { filename: "resume.pdf", data: pdf } });
    expect(m.raw).toContain("Content-Type: multipart/mixed");
    expect(m.raw).toContain("Content-Disposition: attachment; filename=\"resume.pdf\"");
    expect(m.raw).toContain(Buffer.from("Hello, I built a backend.").toString("base64"));
    expect(m.raw).toContain(pdf.toString("base64"));
    expect(Buffer.from(m.rawBase64Url, "base64url").toString("utf8")).toBe(m.raw);
    expect(m.messageId).toMatch(/^<.*@jev\.local>$/);
  });

  it("adds follow-up headers", () => {
    const m = buildMime({ to: "hr@example.invalid", subject: "Following up", body: "Checking in.", inReplyTo: "<old@example>", references: "<old@example>" });
    expect(m.raw).toContain("In-Reply-To: <old@example>");
    expect(m.raw).toContain("References: <old@example>");
  });

  it("rejects CRLF header injection", () => {
    expect(() => header("a\r\nBcc: victim@example.invalid")).toThrow(/line break/);
    expect(() => buildMime({ to: "a@example.invalid", subject: "hi\nBcc: x@y.z", body: "body" })).toThrow(/line break/);
  });
});
