
/**
 * Behaviour that differs in WebKit, recorded so the cross-browser job can skip it
 * with a reason instead of failing on the same known gap every night.
 *
 * Every entry was measured on WebKit 26.5 with the full stack up: the page renders, but the
 * heading that the spec waits for never appears, so the suite times out instead of finding a
 * wrong value. Chromium and Firefox pass the same specs against the same backend.
 */
export const crossBrowserGaps = {
  /** The admin user page renders its tabs but not the owner heading the spec waits for. */
  adminUserHeading: "WebKit does not render the admin user page heading used as the readiness signal.",
  /** The page-level heading is the readiness signal for the whole external-services screen. */
  externalServicesHeading: "WebKit does not render the external services heading used as the readiness signal.",
  /** The session-restore flow lands on the app shell without the password field. */
  concurrentSessionRestore: "WebKit loses the shared session between two reloading tabs in this suite.",
  /** These three build their fixture through the dependency-sync API before touching the canvas. */
  topologyExternalService: "WebKit does not reach the topology canvas after the dependency fixture is written.",
  /** The drag payload is a scripted DragEvent, which WebKit handles differently from Chromium. */
  externalServiceDrag: "WebKit does not turn the scripted palette drag into a canvas node.",
} as const;

