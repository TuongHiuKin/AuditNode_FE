/**
 * The browser filters of the inventory tables. One pure function per row type, used by the table
 * to draw its rows and by "Export all matching rows" to keep the same rows from every loaded page.
 */

export const UNASSIGNED_DATACENTER_ID = "00000000-0000-0000-0000-000000000000";

export interface ServerTableFilters {
  searchQuery: string;
  envFilter: string;
  datacenterFilter: string;
  /** The picked search result: when set, only that record is listed. */
  filterId?: string;
}

export interface ApplicationTableFilters {
  searchQuery: string;
  riskFilter: string;
  /** The picked search result: when set, only that record is listed. */
  filterId?: string;
}

/** What the open table tells the export run: its type and its current browser filters. */
export type InventoryTableFilters =
  | { type: "servers"; filters: ServerTableFilters }
  | { type: "applications"; filters: ApplicationTableFilters };

export interface ServerFilterSubject {
  id?: string;
  hostname?: string;
  ipAddress?: string;
  osType?: string;
  environment?: string;
  datacenterId?: string;
}

export interface ApplicationFilterSubject {
  id?: string;
  appCode?: string;
  appName?: string;
  ownerTeam?: string;
  risk?: string;
}

export function filterServerRows<T extends ServerFilterSubject>(
  rows: readonly T[],
  filters: ServerTableFilters,
): T[] {
  if (filters.filterId) {
    return rows.filter((row) => row.id === filters.filterId);
  }
  const searchQuery = filters.searchQuery;
  const envFilter = filters.envFilter;
  const datacenterFilter = filters.datacenterFilter;
  return rows.filter((row) => {
    const matchesEnv = envFilter === "All" ||
      row.environment?.toLowerCase() === envFilter.toLowerCase();

    const matchesSearch = !searchQuery ||
      row.hostname?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      row.ipAddress?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      row.osType?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      row.environment?.toLowerCase().includes(searchQuery.toLowerCase());

    const matchesDatacenter = datacenterFilter === "ALL" || !datacenterFilter ||
      (datacenterFilter === UNASSIGNED_DATACENTER_ID && (!row.datacenterId || row.datacenterId === UNASSIGNED_DATACENTER_ID)) ||
      row.datacenterId === datacenterFilter;

    return matchesEnv && matchesDatacenter && matchesSearch;
  });
}

export function filterApplicationRows<T extends ApplicationFilterSubject>(
  rows: readonly T[],
  filters: ApplicationTableFilters,
): T[] {
  if (filters.filterId) {
    return rows.filter((row) => row.id === filters.filterId);
  }
  const searchQuery = filters.searchQuery;
  const riskFilter = filters.riskFilter;
  return rows.filter((row) => {
    const matchesRisk = riskFilter === "All" ||
      row.risk?.toLowerCase() === riskFilter.toLowerCase();

    const matchesSearch = !searchQuery ||
      row.appName?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      row.appCode?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      row.ownerTeam?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      row.risk?.toLowerCase().includes(searchQuery.toLowerCase());

    return matchesRisk && matchesSearch;
  });
}
