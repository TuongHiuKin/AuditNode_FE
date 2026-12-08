/**
 * Behaviour that differs in WebKit, recorded so the cross-browser job can skip it
 * with a reason instead of failing on the same known gap every night.
 *
 * FE#93 measured every entry on WebKit 26.5 against the full e2e stack. All of them have the
 * same confirmed cause, so the notes below repeat it rather than each inventing one:
 *
 *   The API issues the refresh cookie as `Secure; SameSite=None; Path=/api/v1/auth`. WebKit
 *   stores it but refuses to attach a Secure cookie to a plain-http request. The e2e stack
 *   serves http://127.0.0.1, so the cookie is never sent, `POST /api/v1/auth/refresh` answers
 *   401 "Refresh session is missing." on the first navigation after sign-in, and the app
 *   falls back to the sign-in screen. Chromium and Firefox do send it, which is why the same
 *   specs pass there.
 *
 * Evidence, not guesswork: the cookie is present in `context.cookies()` with `secure: true`
 * while `/api/v1/auth/refresh` returns 401; re-stamping the same cookie value with
 * `secure: false` makes each failing spec pass, including the palette drag and the iPhone 14
 * admin page, with no product change.
 *
 * This is a harness gap, not a product bug: on https the cookie is sent and the flows work.
 * The skips come out once the e2e stack is served over TLS (or the API stops marking the
 * cookie Secure on an http origin, which is a security decision and not part of FE#93).
 */
export const crossBrowserGaps = {
  /** FE#93: http-only e2e origin, so the Secure refresh cookie is dropped (see above). */
  adminUserHeading: "WebKit drops the Secure refresh cookie on the http e2e origin, so the page lands on sign-in.",
  /** FE#93: same cause; the heading is only the readiness signal the spec waits for. */
  externalServicesHeading: "WebKit drops the Secure refresh cookie on the http e2e origin, so the page lands on sign-in.",
  /** FE#93: same cause; the second tab has no session because the first navigation lost it. */
  concurrentSessionRestore: "WebKit drops the Secure refresh cookie on the http e2e origin, so a navigated tab is signed out.",
  /** FE#93: same cause, after FE#92 fixes the fixture's 400. */
  topologyExternalService: "WebKit drops the Secure refresh cookie on the http e2e origin, so the canvas is never reached.",
  /** FE#93: same cause; the drag itself works once the session survives. */
  externalServiceDrag: "WebKit drops the Secure refresh cookie on the http e2e origin, so the canvas is never reached.",
  /** FE#93: same cause on the iPhone 14 preset. */
  mobileAdminUsers: "WebKit drops the Secure refresh cookie on the http e2e origin, so /admin/users lands on sign-in.",
} as const;
