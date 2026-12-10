/**
 * Behaviour that differs in WebKit, recorded so a spec can skip or expect-fail it with a reason
 * instead of failing on the same known gap every night.
 *
 * FE#93 found that the API issues the refresh cookie as `Secure; SameSite=None; Path=/api/v1/auth`
 * and WebKit refuses to attach a Secure cookie to a plain-http request, even to 127.0.0.1. On the
 * old http e2e origin every reload or token refresh signed a WebKit user out.
 *
 * The cross-browser job now serves the suite over https (`--profile tls`, e2e/stack/nginx-tls.conf),
 * so the cookie is sent and the desktop WebKit specs run without skips. The one entry left is for
 * the `mobile-iphone` project, which still runs against the plain-http origin.
 */
export const crossBrowserGaps = {
  /** FE#93: same cause on the iPhone 14 preset, which is not served over https. */
  mobileAdminUsers: "WebKit drops the Secure refresh cookie on the http e2e origin, so /admin/users lands on sign-in.",
} as const;
