/**
 * Reads the `exp` claim of an access token so the live-status hub can ask for a refresh before
 * it opens a connection the server would close. Tokens without a readable `exp` are left to the
 * server: the hub reconnects with whatever the auth layer holds and the API decides.
 */

/** Renew this long before the real expiry, so a handshake does not race the clock. */
const EXPIRY_SKEW_SECONDS = 30;

export function isAccessTokenExpired(token: string | null, nowMs: number = Date.now()): boolean {
  const expirySeconds = readExpiry(token);
  if (expirySeconds === null) return false;
  return expirySeconds * 1000 <= nowMs + EXPIRY_SKEW_SECONDS * 1000;
}

function readExpiry(token: string | null): number | null {
  if (!token) return null;

  const parts = token.split(".");
  if (parts.length !== 3) return null;

  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padding = "=".repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(base64 + padding)) as { exp?: unknown };
    return typeof payload.exp === "number" ? payload.exp : null;
  } catch {
    return null;
  }
}
