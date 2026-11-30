/** OAuth consent URL generation: account hint and raw URL for the correct Chrome profile. */
import { describe, expect, it } from "vitest";
import { buildConsentUrl } from "../src/mail/gmail.js";

describe("Gmail consent URL", () => {
  it("includes login_hint and the verified OAuth parameters", () => {
    const url = buildConsentUrl({
      clientId: "public-client-id", redirect: "http://127.0.0.1:1234", scope: "read-only-scope",
      challenge: "challenge", state: "state", loginHint: "dharmilgajjar0@gmail.com",
    });
    expect(url).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
    const parsed = new URL(url);
    expect(parsed.searchParams.get("login_hint")).toBe("dharmilgajjar0@gmail.com");
    expect(parsed.searchParams.get("access_type")).toBe("offline");
    expect(parsed.searchParams.get("prompt")).toBe("consent");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("omits login_hint when no account was supplied", () => {
    const url = buildConsentUrl({ clientId: "c", redirect: "http://127.0.0.1:1", scope: "s", challenge: "x", state: "y" });
    expect(new URL(url).searchParams.has("login_hint")).toBe(false);
  });
});
