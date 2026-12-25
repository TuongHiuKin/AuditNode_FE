import { render, screen, waitFor, fireEvent, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { InventoryLayout } from "@/app/pages/InventoryLayout";
import { Inventory } from "@/app/pages/Inventory";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";
import apiClient from "@/shared/api/client";

vi.mock("@/app/hooks/useHeader", () => ({
  useHeader: () => ({ setHeader: vi.fn() }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/shared/api/client", () => ({
  default: {
    get: vi.fn(),
    put: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    interceptors: {
      request: { use: vi.fn(), eject: vi.fn() },
      response: { use: vi.fn(), eject: vi.fn() },
    },
  },
}));

/**
 * Moving several applications to another server from the Applications tab: the selection the
 * move runs in (its own bar, its own purpose, the rows the user may not edit), the dialog that
 * lists the deployments of the chosen applications and the target server, the preview that marks
 * conflicts in words, and the one move request.
 *
 * The API is mocked with a small server model that answers the preview and the move the way the
 * real endpoints do (a port held on the target server, a duplicate inside the request, a
 * deployment already on the target), so a conflict is created by a scenario and not canned.
 */

type Capabilities = {
  canRead: boolean;
  canEditProperties: boolean;
  canCreate: boolean;
  canDelete: boolean;
  canChangeLabels: boolean;
  canChangeOwner: boolean;
  canManageGrants: boolean;
};

const OWNER: Capabilities = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants: true,
};

const VIEWER: Capabilities = {
  ...OWNER,
  canEditProperties: false,
  canCreate: false,
  canDelete: false,
  canChangeLabels: false,
};

type ServerRow = {
  id: string;
  datacenterId: string;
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

type Deployment = {
  portMappingId: string;
  id: string;
  hostname: string;
  ipAddress: string;
  portNumber: number;
  protocol: string;
};

type AppRow = {
  id: string;
  appCode: string;
  appName: string;
  ownerTeam: string;
  risk: string;
  icon: string;
  techStack: string;
  servers: Deployment[];
  labels: { key: string; value: string }[];
  ownerUserId: string;
  effectivePermission: string;
  sharedLabelIds: string[];
  capabilities: Capabilities;
};

type AnyApp = AppRow & { hidden?: boolean };

type Model = {
  servers: ServerRow[];
  /** The catalog the Applications tab lists; `hidden` rows are readable by nobody here. */
  apps: AnyApp[];
};

type MoveItem = { portMappingId: string; portNumber?: number | string };
type MoveBody = { targetServerId: string; items: MoveItem[] };

const SETTLE = { timeout: 4000 };

function server(id: string, hostname: string, ipAddress: string, capabilities: Capabilities = OWNER): ServerRow {
  return {
    id,
    datacenterId: "dc-1",
    ipAddress,
    hostname,
    osType: "Ubuntu 24.04",
    environment: "Production",
    status: "Active",
    applications: [],
    labels: [],
    ownerUserId: "owner-1",
    effectivePermission: capabilities.canEditProperties ? "owner" : "viewer",
    sharedLabelIds: [],
    capabilities,
  };
}

function deployment(portMappingId: string, on: ServerRow, portNumber: number): Deployment {
  return {
    portMappingId,
    id: on.id,
    hostname: on.hostname,
    ipAddress: on.ipAddress,
    portNumber,
    protocol: "HTTP",
  };
}

function app(id: string, appCode: string, appName: string, capabilities: Capabilities, servers: Deployment[]): AnyApp {
  return {
    id,
    appCode,
    appName,
    ownerTeam: "Platform",
    risk: "Medium",
    icon: "box",
    techStack: "Node 22",
    servers,
    labels: [],
    ownerUserId: "owner-1",
    effectivePermission: capabilities.canEditProperties ? "owner" : "viewer",
    sharedLabelIds: [],
    capabilities,
  };
}

/**
 * Two servers the user may edit on the first page of the server list, one they may not edit on
 * that page, one editable and one not on its second page; a fourth editable server
 * (`frankfurt-01`) is the one a clean move goes to.
 */
function baseModel(): Model {
  const hanoi = server("srv-hanoi", "hanoi-web-01", "10.0.4.11");
  const saigon = server("srv-saigon", "saigon-db-01", "10.0.4.12");
  const readonly = server("srv-readonly", "readonly-01", "10.0.4.13", VIEWER);
  const frankfurt = server("srv-frankfurt", "frankfurt-01", "10.0.4.14");
  const partner = server("srv-partner", "partner-01", "10.0.4.15", VIEWER);

  const apps: AnyApp[] = [
    app("app-1", "APP-001", "Checkout web", OWNER, [deployment("dm-1", hanoi, 8080)]),
    app("app-2", "APP-002", "Reporting", OWNER, [deployment("dm-2", hanoi, 8081), deployment("dm-3", saigon, 5432)]),
    app("app-3", "APP-003", "Ledger batch", OWNER, []),
    app("app-4", "APP-004", "Shared audit", VIEWER, [deployment("dm-4", hanoi, 9000)]),
    app("app-5", "APP-005", "Payments gateway", OWNER, [deployment("dm-5", saigon, 8080)]),
    // Readable by nobody in this catalog: a port it holds comes back without an application name.
    { ...app("app-hidden", "APP-900", "Other tenant service", VIEWER, [deployment("dm-9", saigon, 8443)]), hidden: true },
  ];

  return { servers: [hanoi, saigon, readonly, frankfurt, partner], apps };
}

/** 201 applications, each with one deployment the dialog chooses by default. */
function crowdedModel(): Model {
  const base = baseModel();
  const hanoi = base.servers[0];
  const apps: AnyApp[] = Array.from({ length: 201 }, (_, index) => app(
    `app-bulk-${index + 1}`,
    `BULK-${String(index + 1).padStart(3, "0")}`,
    `Bulk app ${index + 1}`,
    OWNER,
    [deployment(`dm-bulk-${index + 1}`, hanoi, 2100 + index)],
  ));
  return { ...base, apps };
}

type Found = { app: AnyApp; dep: Deployment };

function findDeployment(model: Model, portMappingId: string): Found | null {
  for (const candidate of model.apps) {
    const dep = candidate.servers.find((item) => item.portMappingId === portMappingId);
    if (dep) return { app: candidate, dep };
  }
  return null;
}

function portOf(model: Model, item: MoveItem): number {
  if (item.portNumber !== undefined && item.portNumber !== null && item.portNumber !== "") {
    return Number(item.portNumber);
  }
  return findDeployment(model, item.portMappingId)?.dep.portNumber ?? 0;
}

function occupantOf(model: Model, serverId: string, portNumber: number): { taken: boolean; name: string | null } {
  for (const candidate of model.apps) {
    const held = candidate.servers.find((dep) => dep.id === serverId && dep.portNumber === portNumber);
    if (held) return { taken: true, name: candidate.hidden ? null : candidate.appName };
  }
  return { taken: false, name: null };
}

/** The item list the two move endpoints answer, computed from the model as it is now. */
function answerPreview(model: Model, body: MoveBody) {
  const ports = body.items.map((item) => portOf(model, item));
  const counts = new Map<number, number>();
  for (const port of ports) counts.set(port, (counts.get(port) ?? 0) + 1);

  return {
    items: body.items.map((item, index) => {
      const found = findDeployment(model, item.portMappingId);
      const targetPort = ports[index];
      let conflict: string | null = null;
      let conflictApplicationName: string | null = null;

      if (found?.dep.id === body.targetServerId) {
        conflict = "already_on_target";
      } else if ((counts.get(targetPort) ?? 0) > 1) {
        conflict = "duplicate_in_request";
      } else {
        const holder = occupantOf(model, body.targetServerId, targetPort);
        if (holder.taken) {
          conflict = "port_in_use";
          conflictApplicationName = holder.name;
        }
      }

      return {
        portMappingId: item.portMappingId,
        applicationId: found?.app.id ?? "",
        applicationName: found?.app.appName ?? "",
        currentServerId: found?.dep.id ?? "",
        currentServerHostname: found?.dep.hostname ?? "",
        currentPort: found?.dep.portNumber ?? 0,
        targetPort,
        conflict,
        conflictApplicationName,
      };
    }),
  };
}

function applyMove(model: Model, body: MoveBody): void {
  const target = model.servers.find((item) => item.id === body.targetServerId);
  if (!target) return;
  for (const item of body.items) {
    const found = findDeployment(model, item.portMappingId);
    if (!found) continue;
    found.dep.id = target.id;
    found.dep.hostname = target.hostname;
    found.dep.ipAddress = target.ipAddress;
    found.dep.portNumber = portOf(model, item);
  }
}

/** An answer the test composes itself, for a preview whose timing it controls. */
function previewAnswer(model: Model, request: MoveBody, conflict: string | null, name: string | null) {
  return {
    items: request.items.map((item) => {
      const found = findDeployment(model, item.portMappingId);
      return {
        portMappingId: item.portMappingId,
        applicationId: found?.app.id ?? "",
        applicationName: found?.app.appName ?? "",
        currentServerId: found?.dep.id ?? "",
        currentServerHostname: found?.dep.hostname ?? "",
        currentPort: found?.dep.portNumber ?? 0,
        targetPort: portOf(model, item),
        conflict,
        conflictApplicationName: conflict ? name : null,
      };
    }),
  };
}

function refusal(status: number, detail: string) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data: { title: "Request failed", status, detail } },
  });
}

type HeldPreview = { request: MoveBody; resolve: (value: { data: unknown }) => void };

describe("moving several applications to another server", () => {
  let model: Model;
  let applicationsListCalls: number;
  let previewRequests: MoveBody[];
  let moveRequests: MoveBody[];
  let heldPreviews: HeldPreview[];
  let holdPreviews: boolean;
  let moveFailure: unknown;

  beforeEach(() => {
    vi.clearAllMocks();
    model = baseModel();
    applicationsListCalls = 0;
    previewRequests = [];
    moveRequests = [];
    heldPreviews = [];
    holdPreviews = false;
    moveFailure = null;

    vi.mocked(apiClient.get).mockImplementation(async (url: string, config?: unknown) => {
      const params = ((config ?? {}) as { params?: Record<string, unknown> }).params ?? {};

      if (url === "/api/v1/applications") {
        applicationsListCalls += 1;
        const rows = model.apps.filter((item) => !item.hidden);
        return { data: { items: rows, nextCursor: null, hasNextPage: false } };
      }
      if (url === "/api/v1/labels") {
        return { data: { items: [], nextCursor: null, hasNextPage: false } };
      }
      if (url === "/api/v1/servers") {
        const second = params.cursor === "page-2";
        const rows = second ? model.servers.slice(3) : model.servers.slice(0, 3);
        return { data: { items: rows, nextCursor: second ? null : "page-2", hasNextPage: !second } };
      }
      const single = /^\/api\/v1\/applications\/([^/?]+)$/.exec(url);
      if (single) {
        const found = model.apps.find((item) => item.id === single[1] && !item.hidden);
        if (!found) throw refusal(404, "The application was not found.");
        return { data: found };
      }
      return { data: [] };
    });

    vi.mocked(apiClient.post).mockImplementation(async (url: string, body?: unknown) => {
      const request = body as MoveBody;
      if (url === "/api/v1/applications/deployments/move/preview") {
        previewRequests.push(request);
        if (holdPreviews) {
          return new Promise<{ data: unknown }>((resolve) => {
            heldPreviews.push({ request, resolve });
          });
        }
        return { data: answerPreview(model, request) };
      }
      if (url === "/api/v1/applications/deployments/move") {
        moveRequests.push(request);
        if (moveFailure) throw moveFailure;
        const answer = answerPreview(model, request);
        if (answer.items.some((item) => item.conflict !== null)) {
          throw Object.assign(new Error("Request failed with status code 409"), {
            isAxiosError: true,
            response: { status: 409, data: answer },
          });
        }
        applyMove(model, request);
        return { data: answer };
      }
      return { data: {} };
    });
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  // ── the page and its selection purpose ─────────────────────────────────────

  function renderInventory(tab: "applications" | "servers", view: "mine" | "shared" = "mine") {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/inventory/${tab}`]}>
          <CatalogAccessProvider principalId="principal-1" initialView={view}>
            <Routes>
              <Route element={<InventoryLayout />}>
                <Route path="/inventory/applications" element={<Inventory type="applications" />} />
                <Route path="/inventory/servers" element={<p>the servers table</p>} />
              </Route>
            </Routes>
          </CatalogAccessProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return queryClient;
  }

  async function openApplications(): Promise<void> {
    renderInventory("applications");
    await screen.findByText("Checkout web", {}, SETTLE);
  }

  function inventoryTable(): HTMLElement {
    const table = screen.getAllByText(/^(APP|BULK)-\d+$/)[0].closest("table");
    if (!table) throw new Error("the applications table is not on the page");
    return table;
  }

  function row(name: string): HTMLElement {
    const found = within(inventoryTable())
      .getAllByRole("row")
      .find((candidate) => (candidate.textContent ?? "").includes(name));
    if (!found) throw new Error(`no applications row for ${name}`);
    return found;
  }

  function selectRow(name: string): void {
    fireEvent.click(within(row(name)).getByText(name));
  }

  function selectAllBox(): HTMLElement {
    const header = inventoryTable().querySelector("thead th");
    if (!header) throw new Error("the selection column is not on the page");
    const box = header.querySelector<HTMLElement>('input, [role="checkbox"], button, div');
    return box ?? (header as HTMLElement);
  }

  function moveBar(): HTMLElement {
    const title = screen.getByText("Move Selection Mode");
    let element: HTMLElement | null = title.parentElement;
    while (element && !within(element).queryByRole("button", { name: /^cancel$/i })) {
      element = element.parentElement;
    }
    if (!element) throw new Error("the move selection bar has no Cancel button");
    return element;
  }

  async function enterMoveSelection(names: string[]): Promise<void> {
    fireEvent.click(screen.getByRole("button", { name: "Move to server" }));
    expect(screen.getByText("Move Selection Mode")).toBeTruthy();
    for (const name of names) selectRow(name);
  }

  async function openMoveDialog(): Promise<HTMLElement> {
    fireEvent.click(screen.getByRole("button", { name: "Move to server" }));
    const dialog = await screen.findByRole("dialog", {}, SETTLE);
    await within(dialog).findByRole("combobox", {}, SETTLE);
    return dialog;
  }

  function dialogRows(dialog: HTMLElement, appName: string): HTMLElement[] {
    return within(dialog)
      .getAllByRole("row")
      .filter((candidate) => (candidate.textContent ?? "").includes(appName));
  }

  function deploymentRow(dialog: HTMLElement, appName: string, presentPort: string): HTMLElement {
    const found = dialogRows(dialog, appName)
      .find((candidate) => (candidate.textContent ?? "").includes(presentPort));
    if (!found) throw new Error(`no dialog row for ${appName} on port ${presentPort}`);
    return found;
  }

  function portField(deploymentRowElement: HTMLElement): HTMLInputElement {
    const field = deploymentRowElement.querySelector<HTMLInputElement>('input[type="number"], input[type="text"]');
    if (!field) throw new Error("the deployment row has no target port field");
    return field;
  }

  function moveButton(dialog: HTMLElement): HTMLElement {
    return within(dialog).getByRole("button", { name: "Move" });
  }

  async function chooseServer(dialog: HTMLElement, hostname: string): Promise<void> {
    const field = within(dialog).getByRole("combobox");
    fireEvent.click(field);
    const option = await within(dialog).findByRole("option", { name: new RegExp(hostname) }, SETTLE);
    fireEvent.click(option);
    await waitFor(() => expect(field).toHaveValue(hostname), SETTLE);
  }

  async function typePort(user: ReturnType<typeof userEvent.setup>, rowElement: HTMLElement, port: string) {
    const field = portField(rowElement);
    await user.clear(field);
    await user.type(field, port);
  }

  /** The words a row says, whether as text or through the attributes of its controls. */
  function wordsOf(element: HTMLElement): string {
    const parts = [element.textContent ?? ""];
    element.querySelectorAll("[title], [aria-label], [aria-describedby]").forEach((node) => {
      parts.push(node.getAttribute("title") ?? "", node.getAttribute("aria-label") ?? "");
      (node.getAttribute("aria-describedby") ?? "")
        .split(/\s+/)
        .filter(Boolean)
        .forEach((id) => parts.push(document.getElementById(id)?.textContent ?? ""));
    });
    return parts.join(" ");
  }

  async function expectConflictInRow(dialog: HTMLElement, appName: string, presentPort: string, sentence: string) {
    const rowElement = deploymentRow(dialog, appName, presentPort);
    await waitFor(() => expect(rowElement).toHaveTextContent(sentence), SETTLE);
    const field = portField(rowElement);
    expect(field).toHaveAttribute("aria-invalid", "true");
    const ids = (field.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
    const description = ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    expect(description, "the sentence is the field's description").toContain(sentence);
    expect(moveButton(dialog)).toBeDisabled();
  }

  it("shows Move to server beside Export on the Applications tab", async () => {
    await openApplications();
    expect(screen.getByRole("button", { name: "Move to server" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^export$/i })).toBeTruthy();
  });

  it("has no Move to server button on the Servers tab", async () => {
    renderInventory("servers");
    expect(screen.getByRole("button", { name: /^export$/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /move to server/i })).toBeNull();
  });

  it("disables Move to server with the known sentence in a catalog the user may not edit", async () => {
    renderInventory("applications", "shared");
    const button = screen.getByRole("button", { name: "Move to server" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "You do not have permission to do this.");
  });

  it("runs a selection of its own: the bar names it and counts the selected applications", async () => {
    await openApplications();
    fireEvent.click(screen.getByRole("button", { name: "Move to server" }));
    const bar = moveBar();
    expect(bar).toHaveTextContent("Move Selection Mode");
    expect(bar).toHaveTextContent(/select/i);

    selectRow("Checkout web");
    await waitFor(() => expect(moveBar()).toHaveTextContent(/\b1\s+applications?\b/i));

    selectRow("Reporting");
    await waitFor(() => expect(moveBar()).toHaveTextContent(/\b2\s+applications?\b/i));
  });

  it("leaves the columns alone in the move purpose, as it does not for an export", async () => {
    await openApplications();
    await enterMoveSelection([]);

    const headerOf = () => {
      const header = within(inventoryTable())
        .getAllByRole("columnheader")
        .find((cell) => (cell.textContent ?? "").trim() === "Application Name");
      if (!header || !header.firstElementChild) throw new Error("no Application Name header");
      return header.firstElementChild as HTMLElement;
    };

    const before = headerOf().className;
    fireEvent.click(headerOf());
    expect(headerOf().className, "a column header click changes nothing in the move purpose").toBe(before);

    fireEvent.click(within(moveBar()).getByRole("button", { name: /^cancel$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^export$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Selective Excel Export/ }, SETTLE));
    expect(screen.getByText("Export Selection Mode")).toBeTruthy();

    const exportBefore = headerOf().className;
    fireEvent.click(headerOf());
    expect(headerOf().className, "the export purpose still chooses its columns").not.toBe(exportBefore);
  });

  it("keeps the move selection apart from the export selection", async () => {
    await openApplications();
    await enterMoveSelection(["Checkout web", "Reporting"]);
    expect(moveBar()).toHaveTextContent(/\b2\s+applications?\b/i);

    fireEvent.click(within(moveBar()).getByRole("button", { name: /^cancel$/i }));
    expect(screen.queryByText("Move Selection Mode")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^export$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Selective Excel Export/ }, SETTLE));
    expect(screen.getByText("Export Selection Mode")).toBeTruthy();
    expect(screen.queryByText("Move Selection Mode")).toBeNull();
    expect(screen.getByRole("button", { name: /export now/i })).toBeDisabled();
  });

  it("cannot select a row the user may not edit, says why, and Select all leaves it out", async () => {
    await openApplications();
    await enterMoveSelection([]);

    const protectedRow = row("Shared audit");
    const firstCell = protectedRow.querySelector("td");
    const box = firstCell?.querySelector<HTMLElement>('input[type="checkbox"], [role="checkbox"], button');
    expect(box, "the row has a select box").toBeTruthy();
    const disabled = box!.matches(":disabled") || box!.getAttribute("aria-disabled") === "true";
    expect(disabled, "the box of a row the user may not edit is disabled").toBe(true);
    expect(wordsOf(protectedRow)).toMatch(/permission|read[- ]only|may not|cannot|can not|not allowed/i);

    selectRow("Shared audit");
    expect(moveBar()).not.toHaveTextContent(/\b1\s+applications?\b/i);

    fireEvent.click(selectAllBox());
    await waitFor(() => expect(moveBar()).toHaveTextContent(/\b4\s+applications?\b/i));

    const dialog = await openMoveDialog();
    expect(within(dialog).queryByText("Shared audit")).toBeNull();
    expect(within(dialog).getByText("Checkout web")).toBeTruthy();
    expect(within(dialog).getByText("Payments gateway")).toBeTruthy();
  });

  // ── the dialog ─────────────────────────────────────────────────────────────

  it("lists the deployments of the selected applications: one deployment chosen by default, none with more than one, and nothing to move", async () => {
    await openApplications();
    await enterMoveSelection(["Checkout web", "Reporting", "Ledger batch"]);
    const dialog = await openMoveDialog();

    const single = deploymentRow(dialog, "Checkout web", "8080");
    expect(single.textContent).toContain("hanoi-web-01");
    expect(within(single).getByRole("checkbox")).toBeChecked();
    expect(portField(single).value).toBe("8080");

    const reporting = dialogRows(dialog, "Reporting");
    expect(reporting).toHaveLength(2);
    for (const candidate of reporting) {
      expect(within(candidate).getByRole("checkbox")).not.toBeChecked();
    }

    expect(within(dialog).getByText("Not deployed, nothing to move")).toBeTruthy();

    // A deployment the user picks by hand is chosen for the move.
    const hanoiRow = deploymentRow(dialog, "Reporting", "8081");
    fireEvent.click(within(hanoiRow).getByRole("checkbox"));
    expect(within(hanoiRow).getByRole("checkbox")).toBeChecked();
    expect(
      within(deploymentRow(dialog, "Reporting", "5432")).getByRole("checkbox"),
      "the other deployment stays unchosen",
    ).not.toBeChecked();
  });

  it("offers only the servers the user may edit and reaches every page of the server list", async () => {
    await openApplications();
    await enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();

    fireEvent.click(within(dialog).getByRole("combobox"));
    const listbox = await within(dialog).findByRole("listbox", {}, SETTLE);
    await waitFor(() => expect(within(listbox).getByRole("option", { name: /frankfurt-01/ })).toBeTruthy(), SETTLE);

    const options = within(listbox).getAllByRole("option").map((option) => option.textContent ?? "");
    expect(options.some((text) => text.includes("saigon-db-01"))).toBe(true);
    expect(options.some((text) => text.includes("frankfurt-01")), "the second page of the server list is offered").toBe(true);
    expect(options.some((text) => text.includes("readonly-01")), "a server the user may not edit is not offered").toBe(false);
    expect(options.some((text) => text.includes("partner-01")), "a server of the second page the user may not edit is not offered").toBe(false);

    const frankfurt = within(listbox).getAllByRole("option").find((option) => (option.textContent ?? "").includes("frankfurt-01"))!;
    expect(frankfurt.textContent, "the IP address is the row's description").toContain("10.0.4.14");
  });

  it("refuses a port outside 1 to 65535 in the row and sends nothing", async () => {
    const user = userEvent.setup();
    await openApplications();
    await enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "saigon-db-01");
    await waitFor(() => expect(previewRequests.length).toBeGreaterThan(0), SETTLE);
    const previewsBefore = previewRequests.length;

    for (const port of ["0", "70000"]) {
      await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), port);
      const field = portField(deploymentRow(dialog, "Checkout web", "8080"));
      await waitFor(() => expect(field).toHaveAttribute("aria-invalid", "true"), SETTLE);
      expect(within(deploymentRow(dialog, "Checkout web", "8080")).getByText(/65535/)).toBeTruthy();
      expect(moveButton(dialog)).toBeDisabled();
    }

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 900));
    });
    expect(previewRequests.length, "a port out of range sends no preview").toBe(previewsBefore);
  });

  it("says the port is used by a named application on the target server", async () => {
    await openApplications();
    await enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "saigon-db-01");
    await expectConflictInRow(dialog, "Checkout web", "8080", "Port 8080 is used by Payments gateway on this server");
  });

  it("says the port is used by an application the caller cannot read without naming it", async () => {
    const user = userEvent.setup();
    await openApplications();
    await enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "saigon-db-01");

    await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), "8443");
    await expectConflictInRow(
      dialog,
      "Checkout web",
      "8080",
      "Port 8443 is used by another application on this server",
    );
  });

  it("says another application in the same move asks for the same port", async () => {
    const user = userEvent.setup();
    await openApplications();
    await enterMoveSelection(["Checkout web", "Reporting"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "saigon-db-01");

    fireEvent.click(within(deploymentRow(dialog, "Reporting", "8081")).getByRole("checkbox"));
    await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), "9500");
    await typePort(user, deploymentRow(dialog, "Reporting", "8081"), "9500");

    await expectConflictInRow(
      dialog,
      "Checkout web",
      "8080",
      "Another application in this move uses the same port",
    );
    await expectConflictInRow(
      dialog,
      "Reporting",
      "8081",
      "Another application in this move uses the same port",
    );
  });

  it("says a deployment already listening on the target server is already there", async () => {
    await openApplications();
    await enterMoveSelection(["Reporting"]);
    const dialog = await openMoveDialog();

    fireEvent.click(within(deploymentRow(dialog, "Reporting", "5432")).getByRole("checkbox"));
    await chooseServer(dialog, "saigon-db-01");

    await expectConflictInRow(dialog, "Reporting", "5432", "Already on this server");
  });

  it("keeps the newer preview answer when an older one arrives later", async () => {
    holdPreviews = true;
    const user = userEvent.setup();
    const heldForPort = (port: number) =>
      heldPreviews.find((held) => held.request.items.every((item) => portOf(model, item) === port));

    await openApplications();
    await enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "saigon-db-01");

    await waitFor(() => expect(heldForPort(8080)).toBeTruthy(), SETTLE);
    const first = heldForPort(8080)!;
    await act(async () => {
      first.resolve({ data: previewAnswer(model, first.request, "port_in_use", "Payments gateway") });
    });
    await waitFor(
      () => expect(deploymentRow(dialog, "Checkout web", "8080")).toHaveTextContent(
        "Port 8080 is used by Payments gateway on this server",
      ),
      SETTLE,
    );

    await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), "7000");
    await waitFor(() => expect(heldForPort(7000)).toBeTruthy(), SETTLE);

    await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), "7001");
    await waitFor(() => expect(heldForPort(7001)).toBeTruthy(), SETTLE);

    // The port the user asks about last is free: the row clears and the move can go.
    const newest = heldForPort(7001)!;
    await act(async () => {
      newest.resolve({ data: previewAnswer(model, newest.request, null, null) });
    });
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);
    expect(dialog).not.toHaveTextContent("is used by");

    // The answer about the port the user already left arrives after the newer one.
    const stale = heldForPort(7000)!;
    await act(async () => {
      stale.resolve({ data: previewAnswer(model, stale.request, "port_in_use", "Nightly export") });
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(dialog).not.toHaveTextContent("is used by");
    expect(moveButton(dialog)).toBeEnabled();
  });

  it("sends one request on a double click, reports the count and the server, ends the selection and reloads the inventory", async () => {
    await openApplications();
    await enterMoveSelection(["Checkout web", "Reporting"]);
    const dialog = await openMoveDialog();

    // Reporting has two deployments: the one on hanoi-web-01 is picked by hand.
    fireEvent.click(within(deploymentRow(dialog, "Reporting", "8081")).getByRole("checkbox"));
    await chooseServer(dialog, "frankfurt-01");
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);

    const listCallsBefore = applicationsListCalls;
    const button = moveButton(dialog);
    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(moveRequests).toHaveLength(1), SETTLE);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), SETTLE);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(moveRequests, "a double click sends one move").toHaveLength(1);

    const payload = moveRequests[0];
    expect(payload.targetServerId).toBe("srv-frankfurt");
    const items = [...payload.items].sort((a, b) => a.portMappingId.localeCompare(b.portMappingId));
    expect(items).toEqual([
      expect.objectContaining({ portMappingId: "dm-1", portNumber: 8080 }),
      expect.objectContaining({ portMappingId: "dm-2", portNumber: 8081 }),
    ]);

    const message = vi.mocked(toast.success).mock.calls.map((call) => String(call[0])).join(" ");
    expect(message, "the message names the server").toContain("frankfurt-01");
    expect(message, "the message carries the number of moved deployments").toMatch(/\b2\b/);

    expect(screen.queryByText("Move Selection Mode"), "the selection mode ends").toBeNull();
    await waitFor(() => expect(applicationsListCalls).toBeGreaterThan(listCallsBefore), SETTLE);

    // The reloaded row shows the new server on its expanded deployment list.
    fireEvent.click(within(row("Checkout web")).getByText("Checkout web"));
    await waitFor(() => expect(screen.getByText("frankfurt-01")).toBeTruthy(), SETTLE);
  });

  it("keeps the dialog open on 409, says nothing was moved and shows the conflicts of the answer", async () => {
    const user = userEvent.setup();
    await openApplications();
    await enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "saigon-db-01");

    await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), "7000");
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);

    // Another deployment takes the port between the preview and the move.
    const saigon = model.servers.find((item) => item.id === "srv-saigon")!;
    model.apps.push(app("app-night", "APP-910", "Nightly export", OWNER, [deployment("dm-night", saigon, 7000)]));

    fireEvent.click(moveButton(dialog));

    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy(), SETTLE);
    await waitFor(() => expect(dialog).toHaveTextContent(/nothing (was|has been) moved|no deployments? (was|were) moved/i), SETTLE);
    await expectConflictInRow(dialog, "Checkout web", "8080", "Port 7000 is used by Nightly export on this server");
    expect(portField(deploymentRow(dialog, "Checkout web", "8080")).value, "the typed port stays").toBe("7000");
    expect(within(dialog).getByRole("combobox")).toHaveValue("saigon-db-01");
    expect(moveRequests).toHaveLength(1);
  });

  for (const answer of [
    { status: 400, detail: "The target server is required." },
    { status: 403, detail: "You may not move deployments into this server's catalog." },
    { status: 404, detail: "The deployment was not found." },
  ]) {
    it(`keeps the dialog open with everything typed when the server answers ${answer.status}`, async () => {
      const user = userEvent.setup();
      await openApplications();
      await enterMoveSelection(["Checkout web"]);
      const dialog = await openMoveDialog();
      await chooseServer(dialog, "saigon-db-01");

      await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), "7005");
      await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);

      moveFailure = refusal(answer.status, answer.detail);
      fireEvent.click(moveButton(dialog));

      await waitFor(() => expect(dialog).toHaveTextContent(answer.detail), SETTLE);
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(portField(deploymentRow(dialog, "Checkout web", "8080")).value).toBe("7005");
      expect(within(dialog).getByRole("combobox")).toHaveValue("saigon-db-01");
    });
  }

  it("keeps the dialog open with everything typed when the network fails", async () => {
    const user = userEvent.setup();
    await openApplications();
    await enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "saigon-db-01");

    await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), "7005");
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);

    moveFailure = Object.assign(new Error("Network Error"), { isAxiosError: true });
    fireEvent.click(moveButton(dialog));

    await waitFor(() => expect(dialog).toHaveTextContent(/Network Error/i), SETTLE);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(portField(deploymentRow(dialog, "Checkout web", "8080")).value).toBe("7005");
  });

  it("shows a hint above 200 chosen deployments and disables Move", async () => {
    model = crowdedModel();
    renderInventory("applications");
    await screen.findByText("Bulk app 1", {}, SETTLE);

    fireEvent.click(screen.getByRole("button", { name: "Move to server" }));
    fireEvent.click(selectAllBox());
    await waitFor(() => expect(moveBar()).toHaveTextContent(/\b201\s+applications?\b/i), SETTLE);

    const dialog = await openMoveDialog();
    await chooseServer(dialog, "frankfurt-01");
    await waitFor(() => expect(dialog).toHaveTextContent(/at most 200/i), SETTLE);
    expect(moveButton(dialog)).toBeDisabled();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 900));
    });
    expect(
      previewRequests.every((request) => request.items.length <= 200),
      "no preview is sent for more than 200 items",
    ).toBe(true);

    // One deployment fewer: the hint goes and the move can go.
    fireEvent.click(within(dialog).getAllByRole("checkbox")[0]);
    await waitFor(() => expect(dialog).not.toHaveTextContent(/at most 200/i), SETTLE);
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);
  }, 20_000);
});
