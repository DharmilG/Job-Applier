/** Recipient hygiene: service inboxes blocked, humans and hiring mailboxes allowed. */
import { describe, expect, it } from "vitest";
import { classifyRecipientEmail, getBadInboxRejections, isHardBlocked, resetBadInboxRejections } from "../src/outreach/recipientGuard.js";

describe("recipient guard", () => {
  it("blocks ticketing, service and bot inboxes", () => {
    for (const email of ["jira@odoo.com", "support@acme.invalid", "sales@acme.invalid", "security@acme.invalid", "noreply@acme.invalid", "github@acme.invalid", "press@acme.invalid"]) {
      expect(classifyRecipientEmail(email, "acme.invalid")).toBe("blocked");
      expect(isHardBlocked(email, "acme.invalid")).toBe(true);
    }
  });

  it("holds catch-alls for manual drafting only", () => {
    for (const email of ["info@acme.invalid", "contact@acme.invalid", "hello@acme.invalid"]) {
      expect(classifyRecipientEmail(email, "acme.invalid")).toBe("manual_only");
    }
  });

  it("allows hiring mailboxes and verified named humans for automation", () => {
    for (const email of ["careers@acme.invalid", "jobs@acme.invalid", "hr@acme.invalid"]) {
      expect(classifyRecipientEmail(email, "acme.invalid")).toBe("auto_ok");
    }
    expect(classifyRecipientEmail("aarav@acme.invalid", "acme.invalid")).toBe("auto_ok");
    expect(classifyRecipientEmail("hapt-odoo@acme.invalid", "acme.invalid")).toBe("manual_only");
  });

  it("counts bad-inbox rejections for the email eval", () => {
    resetBadInboxRejections();
    isHardBlocked("jira@odoo.com", "odoo.com");
    expect(getBadInboxRejections()).toBe(1);
  });
});
