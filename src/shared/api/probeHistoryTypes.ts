/**
 * The probe status history read model, derived from `components["schemas"]` in the generated
 * contract (`v1-contract.ts`).
 */

import type { components } from "./v1-contract";

type ProbeStatusChangeDto = components["schemas"]["ProbeStatusChangeDto"];

/** One transition the probe recorded for a port mapping, inside the server's retention window. */
export type ProbeStatusHistoryEntry = ProbeStatusChangeDto;
