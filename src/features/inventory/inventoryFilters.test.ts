import { describe, expect, it } from "vitest";
import {
  filterApplicationRows,
  type ApplicationFilterSubject,
} from "@/features/inventory/inventoryFilters";

/**
 * The applications table filters its rows with `filterApplicationRows` as the search box is typed
 * into. A search text that appears in no application name, code or risk still finds the row
 * through its owner team, and the match ignores case on both sides.
 */
describe("filterApplicationRows", () => {
  const rows: ApplicationFilterSubject[] = [
    { id: "app-1", appCode: "APP-001", appName: "Checkout web", ownerTeam: "Payments", risk: "High" },
    { id: "app-2", appCode: "APP-002", appName: "Reporting", ownerTeam: "Insights", risk: "Low" },
    { id: "app-3", appCode: "APP-003", appName: "Ledger sync", ownerTeam: "Platform", risk: "Medium" },
  ];

  it("keeps the row whose owner team holds the search text and drops the other rows", () => {
    const visible = filterApplicationRows(rows, { searchQuery: "Insights", riskFilter: "All" });

    expect(visible.map((row) => row.id)).toEqual(["app-2"]);
  });

  it("matches the owner team without regard to case", () => {
    const lower = filterApplicationRows(rows, { searchQuery: "payments", riskFilter: "All" });
    const mixed = filterApplicationRows(rows, { searchQuery: "pLaTfOrM", riskFilter: "All" });

    expect(lower.map((row) => row.id)).toEqual(["app-1"]);
    expect(mixed.map((row) => row.id)).toEqual(["app-3"]);
  });
});
