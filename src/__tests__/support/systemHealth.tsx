import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from "react-router";
import { vi } from "vitest";
import type { ComponentType } from "react";
import apiClient from "@/shared/api/client";
import { router as appRouter } from "@/app/routes";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";
import type { CatalogView } from "@/shared/catalog/types";
import type { ProbeStatus } from "@/shared/api/probeStatusTypes";

/**
 * A small catalog and status list behind the Systems page: the catalog labels, the applications
 * with their `project` labels, the probe status rows, the dependency-map connections and the
 * status history, with every request recorded so a test can say which request the page sent and
 * how often. The dev server is never involved.
 */

/** The owner whose resources the Mine view holds; every other owner shows up in Shared with me. */
export const MINE_OWNER = "owner-1";

export type Capabilities = {
  canRead: boolean;
  canEditProperties: boolean;
  canCreate: boolean;
  canDelete: boolean;
  canChangeLabels: boolean;
  canChangeOwner: boolean;
  canManageGrants: boolean;
};

export const OWNER_CAPABILITIES: Capabilities = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants: true,
};

export type FakeLabel = {
  id: string;
  key: string;
  value: string;
  kind: "business" | "owner";
  isProtected: boolean;
  ownerUserId: string;
  effectivePermission: "owner" | "editor" | "viewer";
  sharedLabelIds: string[];
  capabilities: Capabilities;
};

/** One business label. `projectLabel` is the `project: <name>` label a scan writes. */
export function businessLabel(id: string, key: string, value: string, ownerUserId = MINE_OWNER): FakeLabel {
  return {
    id,
    key,
    value,
    kind: "business",
    isProtected: false,
    ownerUserId,
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: OWNER_CAPABILITIES,
  };
}

export function projectLabel(id: string, value: string, ownerUserId = MINE_OWNER): FakeLabel {
  return businessLabel(id, "project", value, ownerUserId);
}

export type FakeApplication = {
  id: string;
  appCode: string;
  appName: string;
  ownerTeam: string;
  risk: string;
  icon: string;
  techStack: string;
  servers: {
    portMappingId: string;
    id: string;
    hostname: string;
    ipAddress: string;
    portNumber: number;
    protocol: string;
  }[];
  labels: { key: string; value: string }[];
  ownerUserId: string;
  effectivePermission: "owner" | "editor" | "viewer";
  sharedLabelIds: string[];
  capabilities: Capabilities;
};

export function catalogApp(id: string, appName: string, overrides: Partial<FakeApplication> = {}): FakeApplication {
  return {
    id,
    appCode: `APP-${id.toUpperCase()}`,
    appName,
    ownerTeam: "Platform",
    risk: "Low",
    icon: "box",
    techStack: "Node 22",
    servers: [],
    labels: [],
    ownerUserId: MINE_OWNER,
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: OWNER_CAPABILITIES,
    ...overrides,
  };
}

/** The application with the ports its probe status rows describe, as the API returns it. */
export function serving(app: FakeApplication, rows: ProbeStatus[]): FakeApplication {
  return {
    ...app,
    servers: rows
      .filter((row) => row.applicationId === app.id)
      .map((row) => ({
        portMappingId: row.portMappingId,
        id: row.serverId,
        hostname: row.serverHostname ?? "",
        ipAddress: row.serverIpAddress ?? "",
        portNumber: row.portNumber,
        protocol: row.protocol,
      })),
  };
}

export type FakeConnection = {
  id: string;
  sourceAppId: string;
  targetAppId: string | null;
  destinationPortMappingId: string | null;
  destinationServerId: string | null;
  externalServiceId: string | null;
  connectionType: string;
  isRestricted: boolean;
  canEdit: boolean;
};

export function mapConnection(
  sourceAppId: string,
  destinationPortMappingId: string,
  overrides: Partial<FakeConnection> = {},
): FakeConnection {
  return {
    id: `conn-${sourceAppId}-${destinationPortMappingId}`,
    sourceAppId,
    targetAppId: null,
    destinationPortMappingId,
    destinationServerId: null,
    externalServiceId: null,
    connectionType: "Internal",
    isRestricted: false,
    canEdit: false,
    ...overrides,
  };
}

export type HistoryEntry = { oldStatus: string; newStatus: string; at: string };

/** A probe status row of one application. Times default to a check 15 s ago and no change time. */
export function probeFor(
  app: FakeApplication,
  overrides: Partial<ProbeStatus> & { portMappingId: string },
): ProbeStatus {
  return {
    serverId: `srv-${overrides.portMappingId}`,
    applicationId: app.id,
    appCode: app.appCode,
    appName: app.appName,
    portNumber: 8080,
    protocol: "TCP",
    probeEnabled: true,
    probeKind: "TCP",
    probeHttpPath: null,
    status: "UP",
    latencyMs: 12,
    checkedAt: new Date(Date.now() - 15_000).toISOString(),
    changedAt: null,
    serverHostname: "host-1",
    serverIpAddress: "10.0.0.1",
    canEdit: false,
    ...overrides,
  };
}

export function checkedAtAgo(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

export type Deferred = { promise: Promise<void>; resolve: () => void };

export function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

export type Call = { method: string; url: string; params: Record<string, unknown> };

export type FakeSystemsApi = {
  labels: FakeLabel[];
  applications: FakeApplication[];
  /** Rows one page of the applications route holds (the route pages it with `nextCursor`). */
  applicationPageSize: number;
  /** Rows one page of the labels route holds. */
  labelPageSize: number;
  probeStatuses: ProbeStatus[];
  connections: FakeConnection[];
  history: Record<string, HistoryEntry[]>;
  failCatalog: boolean;
  failStatus: boolean;
  failMap: boolean;
  holdCatalog: Deferred | null;
  holdStatus: Deferred | null;
  /** Every request the page sent, in order. */
  calls: Call[];
  /** The `view` each applications request asked for, in order. */
  applicationViews: string[];
};

export function systemsApi(overrides: Partial<FakeSystemsApi> = {}): FakeSystemsApi {
  return {
    labels: [],
    applications: [],
    applicationPageSize: 100,
    labelPageSize: 100,
    probeStatuses: [],
    connections: [],
    history: {},
    failCatalog: false,
    failStatus: false,
    failMap: false,
    holdCatalog: null,
    holdStatus: null,
    calls: [],
    applicationViews: [],
    ...overrides,
  };
}

/** How often the page asked `GET /api/v1/probe-status` (the status list reload). */
export function statusLoads(api: FakeSystemsApi): number {
  return api.calls.filter((call) => call.url === "/api/v1/probe-status").length;
}

function normaliseParams(raw: unknown): Record<string, unknown> {
  if (raw instanceof URLSearchParams) {
    const out: Record<string, unknown> = {};
    for (const key of Array.from(new Set(raw.keys()))) {
      const all = raw.getAll(key);
      out[key] = all.length > 1 ? all : all[0];
    }
    return out;
  }
  return (raw ?? {}) as Record<string, unknown>;
}

function pageOf<T>(rows: T[], params: Record<string, unknown>, size: number, prefix: string) {
  const rawCursor = params.cursor;
  const cursor = typeof rawCursor === "string" ? rawCursor : "";
  const start = cursor === "" ? 0 : Number(cursor.slice(prefix.length));
  const items = rows.slice(start, start + size);
  const next = start + size < rows.length ? `${prefix}${start + size}` : null;
  return { items, nextCursor: next, hasNextPage: next !== null };
}

function viewOf(params: Record<string, unknown>): string {
  return typeof params.view === "string" && params.view !== "" ? params.view : "mine";
}

/** Makes the mocked apiClient answer like the catalog, status and map routes of the API. */
export function installSystemsApi(api: FakeSystemsApi): void {
  vi.mocked(apiClient.get).mockImplementation(async (url: string, rawConfig?: unknown) => {
    const config = (rawConfig ?? {}) as { params?: unknown };
    const params = normaliseParams(config.params);
    api.calls.push({ method: "GET", url, params });

    if (url === "/api/v1/applications") {
      const view = viewOf(params);
      api.applicationViews.push(view);
      if (api.holdCatalog) await api.holdCatalog.promise;
      if (api.failCatalog) throw new Error("Request failed with status code 500");
      const rows = api.applications.filter((app) =>
        view === "shared" ? app.ownerUserId !== MINE_OWNER : app.ownerUserId === MINE_OWNER,
      );
      return { data: pageOf(rows, params, api.applicationPageSize, "apps-") };
    }

    if (url === "/api/v1/labels") {
      const view = viewOf(params);
      if (api.holdCatalog) await api.holdCatalog.promise;
      if (api.failCatalog) throw new Error("Request failed with status code 500");
      const rows = api.labels.filter((label) =>
        view === "shared" ? label.ownerUserId !== MINE_OWNER : label.ownerUserId === MINE_OWNER,
      );
      return { data: pageOf(rows, params, api.labelPageSize, "labels-") };
    }

    if (url === "/api/v1/probe-status") {
      if (api.holdStatus) await api.holdStatus.promise;
      if (api.failStatus) throw new Error("Request failed with status code 500");
      return { data: api.probeStatuses };
    }

    const history = /^\/api\/v1\/probe-status\/([^/]+)\/history$/.exec(url);
    if (history) {
      return { data: api.history[decodeURIComponent(history[1])] ?? [] };
    }

    if (url === "/api/v1/topology/map") {
      if (api.failMap) throw new Error("Request failed with status code 500");
      return { data: { servers: [], connections: api.connections } };
    }

    if (
      url === "/api/v1/servers"
      || url === "/api/v1/datacenters"
      || url === "/api/v1/external-services"
      || url === "/api/v1/search"
    ) {
      return { data: { items: [], nextCursor: null, hasNextPage: false } };
    }

    return { data: [] };
  });
}

function queryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** The Systems page on its own, inside the catalog access of one view. */
export function renderSystemsPage(Systems: ComponentType, options: { view?: CatalogView } = {}) {
  return render(
    <QueryClientProvider client={queryClient()}>
      <CatalogAccessProvider principalId="principal-1" initialView={options.view ?? "mine"}>
        <MemoryRouter initialEntries={["/systems"]}>
          <Routes>
            <Route path="/systems" element={<Systems />} />
          </Routes>
        </MemoryRouter>
      </CatalogAccessProvider>
    </QueryClientProvider>,
  );
}

/** The whole application router: the real layout, sidebar and pages. */
export function renderAppAt(path: string, options: { view?: CatalogView } = {}) {
  const memoryRouter = createMemoryRouter(appRouter.routes, { initialEntries: [path] });
  const rendered = render(
    <QueryClientProvider client={queryClient()}>
      <CatalogAccessProvider principalId="principal-1" initialView={options.view ?? "mine"}>
        <RouterProvider router={memoryRouter} />
      </CatalogAccessProvider>
    </QueryClientProvider>,
  );
  return { memoryRouter, ...rendered };
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The system rows of the page: the buttons that carry `aria-expanded` and name the system they
 * open, whether the name sits in the button text or in its accessible label.
 */
export function systemToggles(name: string | RegExp): HTMLElement[] {
  const pattern = typeof name === "string" ? new RegExp(escapeRegExp(name), "i") : name;
  return screen.getAllByRole("button").filter((button) =>
    button.hasAttribute("aria-expanded")
    && pattern.test(`${button.textContent ?? ""} ${button.getAttribute("aria-label") ?? ""}`),
  );
}

/** Flips the visibility the page reads from `document.hidden` and announces the change. */
export function setDocumentHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

export function restoreDocumentVisibility(): void {
  delete (document as unknown as { hidden?: boolean }).hidden;
}

/**
 * Lets queued promises settle inside `act`, and with fake timers also lets zero-delay timers
 * run (react-query notifies its subscribers through `setTimeout(callback, 0)`).
 */
export async function settleUi(rounds = 6): Promise<void> {
  for (let round = 0; round < rounds; round += 1) {
    await act(async () => {
      await Promise.resolve();
      if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    });
  }
}

/** Moves the fake clock forward and lets the work it started settle. */
export async function advanceTimers(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
  await settleUi();
}
