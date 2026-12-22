/**
 * The probe status history read model. These types mirror the history route in the API's
 * `docs/API.md`; the generated contract is pinned to an older backend commit, so the shape lives
 * here until the contract is regenerated.
 */

/** One transition the probe recorded for a port mapping, inside the server's retention window. */
export interface ProbeStatusHistoryEntry {
  /** The status the mapping had before the check. */
  oldStatus: string;
  /** The status the check produced. */
  newStatus: string;
  /** When the transition was recorded (ISO 8601, UTC). */
  at: string;
}
