import { describe, expect, it } from "vitest";
import { isAccessTokenExpired } from "@/shared/auth/tokenExpiry";

function base64Url(input: string): string {
  return btoa(input).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function tokenWithExpiry(exp: number): string {
  return [
    base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    base64Url(JSON.stringify({ sub: "user-1", exp })),
    "signature",
  ].join(".");
}

const NOW = Date.parse("2026-12-12T08:00:00Z");

describe("isAccessTokenExpired", () => {
  it("treats a token whose expiry has passed as expired", () => {
    const exp = Math.floor(NOW / 1000) - 5;
    expect(isAccessTokenExpired(tokenWithExpiry(exp), NOW)).toBe(true);
  });

  it("treats a token expiring beyond the refresh skew as current", () => {
    const exp = Math.floor(NOW / 1000) + 300;
    expect(isAccessTokenExpired(tokenWithExpiry(exp), NOW)).toBe(false);
  });

  it("refreshes a token that expires inside the skew window", () => {
    const exp = Math.floor(NOW / 1000) + 5;
    expect(isAccessTokenExpired(tokenWithExpiry(exp), NOW)).toBe(true);
  });

  it("does not claim an undecodable token is expired", () => {
    expect(isAccessTokenExpired("test-memory-token", NOW)).toBe(false);
  });
});
