/**
 * Serialises work across browser tabs.
 *
 * A refresh token can be exchanged once. Two tabs reloading together would both POST
 * /auth/refresh with the same cookie, and the loser is treated as a replay: the whole session
 * is revoked and the user is signed out for doing nothing wrong. Queuing the calls through a
 * Web Lock makes them run one at a time, so the second tab sees the first tab's fresh cookie
 * instead of replaying a spent token.
 *
 * Web Locks exists in every current Chromium, Firefox, and Safari. The fallback below does not
 * try to emulate cross-tab locking — that is not possible without shared state — it only keeps
 * same-tab callers ordered, which is still better than nothing on an old browser.
 */

/** Lock name. One lock for the whole origin, because the cookie is origin-scoped. */
const REFRESH_LOCK = "auditnode.auth.refresh";

export async function withRefreshLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks?.request) {
    return locks.request(REFRESH_LOCK, task);
  }

  return withLocalQueue(task);
}

// Same-tab fallback: a promise chain guarantees ordering for callers inside this document.
let localQueue: Promise<unknown> = Promise.resolve();

function withLocalQueue<T>(task: () => Promise<T>): Promise<T> {
  const run = localQueue.then(task, task);
  // Swallow rejection on the queue itself so one failed refresh does not poison the chain.
  localQueue = run.catch(() => undefined);
  return run;
}

/** Test seam: clears the fallback queue so one test cannot inherit another's pending work. */
export function resetRefreshLockForTests() {
  localQueue = Promise.resolve();
}
