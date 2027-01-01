import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import { router as appRouter } from "@/app/routes";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";
import type { CatalogView } from "@/shared/catalog/types";
import apiClient from "@/shared/api/client";
import type { ExternalService, ExternalServiceInput } from "@/features/external-services/api/externalServicesApi";

/**
 * A small catalog behind the real application router: one external-service list, one page of
 * servers and one page of applications, with their list, export and write routes recorded so a
 * test can say which request the UI sent. The dev server is never involved.
 */

export const STRIPE: ExternalService = {
  id: "svc-stripe",
  name: "Stripe payments",
  kind: "SaaS",
  endpoint: "https://api.stripe.com",
  provider: "Stripe, Inc.",
  protocol: "HTTPS",
  port: 443,
  environment: "Production",
  notes: "Renewal handled by finance",
  ownerUserId: "owner-1",
  dependentApplicationCount: 2,
};

export const MAIL_RELAY: ExternalService = {
  id: "svc-relay",
  name: "Legacy mail relay",
  kind: "SMTP",
  endpoint: "smtp.internal.example.test",
  provider: null,
  protocol: "SMTP",
  port: 587,
  environment: "UAT",
  notes: null,
  ownerUserId: "owner-1",
  dependentApplicationCount: 0,
};

export type Capabilities = {
  canRead: boolean;
  canEditProperties: boolean;
  canCreate: boolean;
  canDelete: boolean;
  canChangeLabels: boolean;
  canChangeOwner: boolean;
  canManageGrants: boolean;
};

export const OWNER: Capabilities = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants: true,
};

export type ServerRow = {
  id: string;
  datacenterId: string;
  datacenterName: string;
  ipAddress: string;
  hostname: string;
  osType: string;
  environment: string;
  status: string;
  applications: unknown[];
  labels: { key: string; value: string }[];
  ownerUserId: string;
  effectivePermission: string;
  sharedLabelIds: string[];
  capabilities: Capabilities;
};

export type AppRow = {
  id: string;
  appCode: string;
  appName: string;
  ownerTeam: string;
  risk: string;
  icon: string;
  techStack: string;
  servers: unknown[];
  labels: { key: string; value: string }[];
  ownerUserId: string;
  effectivePermission: string;
  sharedLabelIds: string[];
  capabilities: Capabilities;
};

export function serverRow(id: string, hostname: string, ipAddress: string, environment = "Production"): ServerRow {
  return {
    id,
    datacenterId: "dc-1",
    datacenterName: "Mock Region 1",
    ipAddress,
    hostname,
    osType: "Ubuntu 24.04",
    environment,
    status: "Active",
    applications: [],
    labels: [],
    ownerUserId: "owner-1",
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: OWNER,
  };
}

export function appRow(id: string, appCode: string, appName: string, risk = "High"): AppRow {
  return {
    id,
    appCode,
    appName,
    ownerTeam: "Platform",
    risk,
    icon: "box",
    techStack: "Node 22",
    servers: [],
    labels: [],
    ownerUserId: "owner-1",
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: OWNER,
  };
}

export type Gate = { promise: Promise<void>; resolve: () => void };

export function deferred(): Gate {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

export type Call = {
  method: string;
  url: string;
  params?: Record<string, unknown>;
  body?: unknown;
};

export type FakeApi = {
  services: ExternalService[];
  servers: ServerRow[];
  applications: AppRow[];
  /** Every request the app sent, in order. */
  calls: Call[];
  /** The export routes that were called, with their params. */
  exportCalls: { url: string; params?: Record<string, unknown> }[];
  /** Cursors asked of the server list route, in order. */
  serverCursors: string[];
  /** A server list request with this cursor waits for the gate before it answers. */
  holdServerPage: { cursor: string; gate: Gate } | null;
};

export function createFakeApi(overrides: Partial<FakeApi> = {}): FakeApi {
  return {
    services: [{ ...STRIPE }, { ...MAIL_RELAY }],
    servers: [
      serverRow("srv-web-01", "web-01", "10.10.0.1"),
      serverRow("srv-db-01", "db-01", "10.10.0.2", "Staging"),
      serverRow("srv-queue-01", "queue-01", "10.10.0.3"),
    ],
    applications: [appRow("app-1", "APP-001", "Checkout web"), appRow("app-2", "APP-002", "Reporting")],
    calls: [],
    exportCalls: [],
    serverCursors: [],
    holdServerPage: null,
    ...overrides,
  };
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

export function externalServiceCalls(api: FakeApi): Call[] {
  return api.calls.filter(
    (call) => call.url === "/api/v1/external-services" || call.url.startsWith("/api/v1/external-services/"),
  );
}

function paramOf(params: Record<string, unknown> | undefined, name: string): unknown {
  return params?.[name];
}

function idsOf(params: Record<string, unknown> | undefined): string[] {
  const value = paramOf(params, "ids");
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.map(String);
  return [String(value)];
}

/** Makes the mocked apiClient answer like the catalog routes of the API. */
export function installFakeApi(api: FakeApi): void {
  vi.mocked(apiClient.get).mockImplementation(async (url: string, rawConfig?: unknown) => {
    const config = (rawConfig ?? {}) as { params?: unknown };
    const params = normaliseParams(config.params);
    api.calls.push({ method: "GET", url, params });

    if (url === "/api/v1/search") return { data: { items: [] } };
    if (url === "/api/v1/labels") return { data: { items: [], nextCursor: null, hasNextPage: false } };
    if (url === "/api/v1/datacenters") return { data: { items: [], nextCursor: null, hasNextPage: false } };

    if (url === "/api/v1/servers" || url === "/api/v1/applications") {
      const rows: { id: string }[] = url === "/api/v1/servers" ? api.servers : api.applications;
      const cursor = params.cursor === undefined || params.cursor === null ? "" : String(params.cursor);
      if (url === "/api/v1/servers") {
        api.serverCursors.push(cursor);
        if (api.holdServerPage?.cursor === cursor) await api.holdServerPage.gate.promise;
      }
      const start = cursor === "" ? 0 : Number(cursor.replace(/^page-/, ""));
      const slice = rows.slice(start, start + 2);
      const nextCursor = start + 2 < rows.length ? `page-${start + 2}` : null;
      return { data: { items: slice, nextCursor, hasNextPage: nextCursor !== null } };
    }

    if (url === "/api/v1/servers/export" || url === "/api/v1/applications/export") {
      api.exportCalls.push({ url, params });
      const ids = idsOf(params);
      const rows: { id: string }[] = url === "/api/v1/servers/export" ? api.servers : api.applications;
      return { data: rows.filter((row) => ids.includes(row.id)) };
    }

    if (url === "/api/v1/external-services") {
      const search = typeof params.search === "string" ? params.search.toLowerCase() : "";
      const rows = search
        ? api.services.filter((service) =>
            [service.name, service.kind, service.provider ?? ""].some((text) =>
              text.toLowerCase().includes(search),
            ),
          )
        : api.services;
      return { data: rows };
    }

    return { data: [] };
  });

  vi.mocked(apiClient.post).mockImplementation(async (url: string, body?: unknown) => {
    api.calls.push({ method: "POST", url, body });
    if (url === "/api/v1/external-services") {
      const input = body as ExternalServiceInput;
      const created: ExternalService = {
        id: `svc-recorded-${api.services.length}`,
        name: input.name,
        kind: input.kind,
        environment: input.environment,
        endpoint: input.endpoint ?? null,
        provider: input.provider ?? null,
        protocol: input.protocol ?? null,
        port: input.port ?? null,
        notes: input.notes ?? null,
        ownerUserId: "owner-1",
        dependentApplicationCount: 0,
      };
      api.services = [...api.services, created];
      return { data: created };
    }
    return { data: {} };
  });

  vi.mocked(apiClient.put).mockImplementation(async (url: string, body?: unknown) => {
    api.calls.push({ method: "PUT", url, body });
    const id = url.split("/").pop();
    api.services = api.services.map((service) =>
      service.id === id ? { ...service, ...(body as Partial<ExternalService>) } : service,
    );
    return { data: undefined };
  });

  vi.mocked(apiClient.delete).mockImplementation(async (url: string) => {
    api.calls.push({ method: "DELETE", url });
    const id = url.split("/").pop();
    api.services = api.services.filter((service) => service.id !== id);
    return { data: undefined };
  });
}

/** The application as a user opens it: the real router, the real layout, the real pages. */
export function renderApp(path: string, options: { view?: CatalogView } = {}) {
  const memoryRouter = createMemoryRouter(appRouter.routes, { initialEntries: [path] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <CatalogAccessProvider principalId="principal-1" initialView={options.view ?? "mine"}>
        <RouterProvider router={memoryRouter} />
      </CatalogAccessProvider>
    </QueryClientProvider>,
  );
  return { memoryRouter, ...result };
}

export function pathOf(rendered: ReturnType<typeof renderApp>): string {
  return rendered.memoryRouter.state.location.pathname;
}

/** The closest ancestor of a node (inclusive) that holds the other node as well. */
export function commonAncestor(a: HTMLElement, b: HTMLElement): HTMLElement | null {
  for (let element: HTMLElement | null = a; element; element = element.parentElement) {
    if (element.contains(b)) return element;
  }
  return null;
}

/** The direct child of `ancestor` that holds `node`. */
export function childOf(ancestor: HTMLElement, node: HTMLElement): HTMLElement {
  let element: HTMLElement = node;
  while (element.parentElement && element.parentElement !== ancestor) {
    element = element.parentElement;
  }
  return element;
}
