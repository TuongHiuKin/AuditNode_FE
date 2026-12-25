import { render, screen, waitFor, fireEvent, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { InventoryLayout } from "@/app/pages/InventoryLayout";
import { Inventory } from "@/app/pages/Inventory";
import { CatalogAccessProvider, useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import { Combobox } from "@/shared/ui/Combobox";
import { ROW_SWITCH_NOTICE } from "@/shared/hooks/useRowEdit";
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
 * Repairs from the review of the move dialog: the move selection ends when the Applications tab
 * or the user's own catalog is left, a refusal clears when the request changes, the target server
 * is locked while a move runs, a failed preview and a failed second server page can be tried
 * again, the dialog reports its state in words, the deployment boxes and row guards hold, the
 * dialog only loads server pages when it opens, and the inventory rows span every table column.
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

type Model = { servers: ServerRow[]; apps: AppRow[] };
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

function app(id: string, appCode: string, appName: string, capabilities: Capabilities, servers: Deployment[]): AppRow {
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

function baseModel(): Model {
  const hanoi = server("srv-hanoi", "hanoi-web-01", "10.0.4.11");
  const saigon = server("srv-saigon", "saigon-db-01", "10.0.4.12");
  const readonly = server("srv-readonly", "readonly-01", "10.0.4.13", VIEWER);
  const frankfurt = server("srv-frankfurt", "frankfurt-01", "10.0.4.14");
  const partner = server("srv-partner", "partner-01", "10.0.4.15", VIEWER);

  const apps: AppRow[] = [
    app("app-1", "APP-001", "Checkout web", OWNER, [deployment("dm-1", hanoi, 8080)]),
    app("app-2", "APP-002", "Reporting", OWNER, [deployment("dm-2", hanoi, 8081), deployment("dm-3", saigon, 5432)]),
    app("app-3", "APP-003", "Ledger batch", OWNER, []),
    app("app-4", "APP-004", "Shared audit", VIEWER, [deployment("dm-4", hanoi, 9000)]),
    app("app-5", "APP-005", "Payments gateway", OWNER, [deployment("dm-5", saigon, 8080)]),
  ];

  return { servers: [hanoi, saigon, readonly, frankfurt, partner], apps };
}

function findDeployment(model: Model, portMappingId: string) {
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
        const holder = model.apps.find((candidate) => candidate.servers.some(
          (dep) => dep.id === body.targetServerId && dep.portNumber === targetPort,
        ));
        if (holder) {
          conflict = "port_in_use";
          conflictApplicationName = holder.appName;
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

function reservationAnswer(_model: Model, request: MoveBody) {
  return {
    items: request.items.map((item) => ({
      portMappingId: item.portMappingId,
      applicationId: "",
      applicationName: "",
      currentServerId: "",
      currentServerHostname: "",
      currentPort: 0,
      targetPort: portOf(_model, item),
      conflict: null,
      conflictApplicationName: null,
    })),
  };
}

function refusal(status: number, detail: string) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data: { title: "Request failed", status, detail } },
  });
}

type HeldPreview = { request: MoveBody; resolve: (value: { data: unknown }) => void };
type HeldMove = { request: MoveBody; resolve: (value: { data: unknown }) => void };

function ViewSwitch() {
  const { view, selectView } = useCatalogAccess();
  return (
    <button type="button" onClick={() => selectView(view === "mine" ? "shared" : "mine")}>
      Switch view
    </button>
  );
}

describe("moving applications to another server: review repairs", () => {
  let model: Model;
  let applicationsListCalls: number;
  let serverListCalls: (string | null)[];
  let previewRequests: MoveBody[];
  let moveRequests: MoveBody[];
  let heldPreviews: HeldPreview[];
  let heldMoves: HeldMove[];
  let holdPreviews: boolean;
  let holdMoves: boolean;
  let failPreviewsRemaining: number;
  let serverPage2Failures: number;
  let failNextApplicationsList: boolean;
  let moveFailure: unknown;

  beforeEach(() => {
    vi.clearAllMocks();
    model = baseModel();
    applicationsListCalls = 0;
    serverListCalls = [];
    previewRequests = [];
    moveRequests = [];
    heldPreviews = [];
    heldMoves = [];
    holdPreviews = false;
    holdMoves = false;
    failPreviewsRemaining = 0;
    serverPage2Failures = 0;
    failNextApplicationsList = false;
    moveFailure = null;

    vi.mocked(apiClient.get).mockImplementation(async (url: string, config?: unknown) => {
      const params = ((config ?? {}) as { params?: Record<string, unknown> }).params ?? {};

      if (url === "/api/v1/applications") {
        applicationsListCalls += 1;
        if (failNextApplicationsList) {
          failNextApplicationsList = false;
          throw refusal(500, "The list could not be loaded.");
        }
        return { data: { items: model.apps, nextCursor: null, hasNextPage: false } };
      }
      if (url === "/api/v1/labels") {
        return { data: { items: [], nextCursor: null, hasNextPage: false } };
      }
      if (url === "/api/v1/servers") {
        const cursor = (params.cursor as string | undefined) ?? null;
        serverListCalls.push(cursor);
        if (cursor === "page-2") {
          if (serverPage2Failures > 0) {
            serverPage2Failures -= 1;
            throw refusal(500, "The second page failed.");
          }
          return { data: { items: model.servers.slice(3), nextCursor: null, hasNextPage: false } };
        }
        return { data: { items: model.servers.slice(0, 3), nextCursor: "page-2", hasNextPage: true } };
      }
      return { data: [] };
    });

    vi.mocked(apiClient.post).mockImplementation(async (url: string, body?: unknown) => {
      const request = body as MoveBody;
      if (url === "/api/v1/applications/deployments/move/preview") {
        previewRequests.push(request);
        if (failPreviewsRemaining > 0) {
          failPreviewsRemaining -= 1;
          throw refusal(500, "The port check failed.");
        }
        if (holdPreviews) {
          return new Promise<{ data: unknown }>((resolve) => {
            heldPreviews.push({ request, resolve });
          });
        }
        return { data: answerPreview(model, request) };
      }
      if (url === "/api/v1/applications/deployments/move") {
        moveRequests.push(request);
        if (holdMoves) {
          return new Promise<{ data: unknown }>((resolve) => {
            heldMoves.push({ request, resolve });
          });
        }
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

  function renderInventory(tab: "applications" | "servers" = "applications", view: "mine" | "shared" = "mine") {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/inventory/${tab}`]}>
          <CatalogAccessProvider principalId="principal-1" initialView={view}>
            <ViewSwitch />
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

  async function openApplications() {
    const queryClient = renderInventory("applications");
    await screen.findByText("Checkout web", {}, SETTLE);
    return queryClient;
  }

  function inventoryTable(): HTMLElement {
    const table = screen.queryAllByText(/^(APP|BULK)-\d+$/)[0]?.closest("table") ?? screen.getByRole("table");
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

  function selectRow(name: string) {
    fireEvent.click(within(row(name)).getByText(name));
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

  function enterMoveSelection(names: string[]) {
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

  function deploymentRow(dialog: HTMLElement, appName: string, presentPort: string): HTMLElement {
    const found = within(dialog)
      .getAllByRole("row")
      .filter((candidate) => (candidate.textContent ?? "").includes(appName))
      .find((candidate) => (candidate.textContent ?? "").includes(presentPort));
    if (!found) throw new Error(`no dialog row for ${appName} on port ${presentPort}`);
    return found;
  }

  function portField(rowElement: HTMLElement): HTMLInputElement {
    const field = rowElement.querySelector<HTMLInputElement>('input[type="number"], input[type="text"]');
    if (!field) throw new Error("the deployment row has no target port field");
    return field;
  }

  function moveButton(dialog: HTMLElement): HTMLElement {
    return within(dialog).getByRole("button", { name: "Move" });
  }

  async function chooseServer(dialog: HTMLElement, hostname: string, clearFirst = false) {
    const field = within(dialog).getByRole("combobox");
    if (clearFirst) fireEvent.change(field, { target: { value: "" } });
    else fireEvent.click(field);
    const option = await within(dialog).findByRole("option", { name: new RegExp(hostname) }, SETTLE);
    fireEvent.click(option);
    await waitFor(() => expect(field).toHaveValue(hostname), SETTLE);
  }

  async function typePort(user: ReturnType<typeof userEvent.setup>, rowElement: HTMLElement, port: string) {
    const field = portField(rowElement);
    await user.clear(field);
    await user.type(field, port);
  }

  // ── B1: the move selection belongs to the Applications tab of the own catalog ──

  it("ends the move selection and closes the dialog when the Applications tab is left", async () => {
    await openApplications();
    enterMoveSelection(["Checkout web", "Reporting"]);
    const dialog = await openMoveDialog();
    expect(dialog).toBeTruthy();

    fireEvent.click(screen.getByRole("link", { name: "Servers" }));

    await waitFor(() => expect(screen.queryByText("Move Selection Mode")).toBeNull(), SETTLE);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Move to server" })).toBeNull();
  });

  it("leaves the export selection as it is when the tab changes", async () => {
    await openApplications();
    fireEvent.click(screen.getByRole("button", { name: /^export$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Selective Excel Export/ }, SETTLE));
    expect(screen.getByText("Export Selection Mode")).toBeTruthy();

    fireEvent.click(screen.getByRole("link", { name: "Servers" }));

    await waitFor(() => expect(screen.getByText("Export Selection Mode")).toBeTruthy(), SETTLE);
    expect(screen.getByText("the servers table")).toBeTruthy();
  });

  it("ends the move selection and closes the dialog when the user switches to Shared with me", async () => {
    await openApplications();
    enterMoveSelection(["Checkout web"]);
    await openMoveDialog();

    fireEvent.click(screen.getByRole("button", { name: "Switch view" }));

    await waitFor(() => expect(screen.queryByText("Move Selection Mode")).toBeNull(), SETTLE);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // ── B2: a refusal belongs to the request that was refused ──

  it("clears the server's refusal when the port changes, and enables Move again after the preview", async () => {
    const user = userEvent.setup();
    await openApplications();
    enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "saigon-db-01");
    await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), "7005");
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);

    moveFailure = refusal(400, "The target server is required.");
    fireEvent.click(moveButton(dialog));
    await waitFor(() => expect(dialog).toHaveTextContent("The target server is required."), SETTLE);
    moveFailure = null;

    await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), "7010");
    await waitFor(() => expect(dialog).not.toHaveTextContent("The target server is required."), SETTLE);
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);
  });

  it("clears a 409 refusal and its conflicts when the target server changes", async () => {
    const user = userEvent.setup();
    await openApplications();
    enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "saigon-db-01");
    await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), "7000");
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);

    const saigon = model.servers.find((item) => item.id === "srv-saigon")!;
    model.apps.push(app("app-night", "APP-910", "Nightly export", OWNER, [deployment("dm-night", saigon, 7000)]));

    fireEvent.click(moveButton(dialog));
    await waitFor(() => expect(dialog).toHaveTextContent(/nothing (was|has been) moved/i), SETTLE);
    expect(deploymentRow(dialog, "Checkout web", "8080")).toHaveTextContent(
      "Port 7000 is used by Nightly export on this server",
    );

    await chooseServer(dialog, "frankfurt-01", true);
    await waitFor(() => expect(dialog).not.toHaveTextContent(/nothing (was|has been) moved/i), SETTLE);
    expect(deploymentRow(dialog, "Checkout web", "8080")).not.toHaveTextContent("Nightly export");
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);
  });

  // ── B3: the target server is locked while the move runs ──

  it("locks the target server, the ports and the boxes while the move runs", async () => {
    holdMoves = true;
    await openApplications();
    enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "frankfurt-01");
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);

    fireEvent.click(moveButton(dialog));
    await waitFor(() => expect(heldMoves).toHaveLength(1), SETTLE);

    expect(within(dialog).getByRole("combobox")).toBeDisabled();
    expect(portField(deploymentRow(dialog, "Checkout web", "8080"))).toBeDisabled();
    for (const box of within(dialog).getAllByRole("checkbox")) expect(box).toBeDisabled();
    expect(moveButton(dialog)).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();

    await act(async () => {
      heldMoves[0].resolve({ data: reservationAnswer(model, heldMoves[0].request) });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), SETTLE);
  });

  // ── D2: a failed preview keeps Move disabled and can be tried again ──

  it("keeps Move disabled after a failed preview and sends a new preview on Try again", async () => {
    failPreviewsRemaining = 1;
    await openApplications();
    enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "frankfurt-01");

    await waitFor(() => expect(dialog).toHaveTextContent("The port check failed."), SETTLE);
    expect(moveButton(dialog)).toBeDisabled();
    expect(previewRequests).toHaveLength(1);

    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(previewRequests).toHaveLength(2), SETTLE);
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);
    expect(dialog).not.toHaveTextContent("The port check failed.");
  });

  // ── D6: server pages load on open, and a failed second page can be tried again ──

  it("loads the server pages only when the dialog opens, and retries a failed second page", async () => {
    serverPage2Failures = 1;
    await openApplications();

    expect(serverListCalls, "the Applications page loads no server page for the dialog").toEqual([]);
    enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();

    await waitFor(() => expect(dialog).toHaveTextContent("The second page failed."), SETTLE);
    expect(serverListCalls).toContain("page-2");

    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));

    fireEvent.click(within(dialog).getByRole("combobox"));
    const listbox = await within(dialog).findByRole("listbox", {}, SETTLE);
    await waitFor(
      () => expect(within(listbox).getByRole("option", { name: /frankfurt-01/ })).toBeTruthy(),
      SETTLE,
    );
    expect(dialog).not.toHaveTextContent("The second page failed.");
  });

  // ── D7: the dialog says Checking ports in a polite live region ──

  it("says Checking ports in a polite live region while a preview is outstanding", async () => {
    holdPreviews = true;
    const user = userEvent.setup();
    await openApplications();
    enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), "7000");
    await chooseServer(dialog, "saigon-db-01");

    await waitFor(() => expect(heldPreviews).toHaveLength(1), SETTLE);
    const status = within(dialog).getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent(/Checking ports/i);
    expect(moveButton(dialog)).toBeDisabled();

    await act(async () => {
      heldPreviews[0].resolve({ data: answerPreview(model, heldPreviews[0].request) });
    });
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);
  });

  // ── D5: a deployment that is not chosen sends nothing and its port field is disabled ──

  it("leaves an unchosen deployment out of both requests and keeps its port field disabled", async () => {
    const user = userEvent.setup();
    await openApplications();
    enterMoveSelection(["Checkout web", "Reporting"]);
    const dialog = await openMoveDialog();
    await typePort(user, deploymentRow(dialog, "Checkout web", "8080"), "8090");
    await chooseServer(dialog, "saigon-db-01");

    const unchosen = deploymentRow(dialog, "Reporting", "5432");
    expect(portField(unchosen)).toBeDisabled();
    expect(unchosen).not.toHaveTextContent("Already on this server");
    expect(portField(unchosen)).not.toHaveAttribute("aria-invalid", "true");

    const picked = deploymentRow(dialog, "Reporting", "8081");
    expect(portField(picked)).toBeDisabled();
    fireEvent.click(within(picked).getByRole("checkbox"));
    await waitFor(() => expect(portField(picked)).toBeEnabled(), SETTLE);

    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);
    for (const request of previewRequests) {
      expect(request.items.map((item) => item.portMappingId).sort()).toEqual(["dm-1", "dm-2"]);
    }

    fireEvent.click(moveButton(dialog));
    await waitFor(() => expect(moveRequests).toHaveLength(1), SETTLE);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), SETTLE);
    expect(moveRequests[0].items.map((item) => item.portMappingId).sort()).toEqual(["dm-1", "dm-2"]);
  });

  // ── D3: a good move loads the map and the graph again, and a failed reload is no refusal ──

  it("invalidates the catalog and the graph after a move, and a failed reload shows no refusal", async () => {
    const queryClient = await openApplications();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "frankfurt-01");
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);

    failNextApplicationsList = true;
    const listCallsBefore = applicationsListCalls;
    fireEvent.click(moveButton(dialog));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), SETTLE);
    await waitFor(() => expect(applicationsListCalls).toBeGreaterThan(listCallsBefore), SETTLE);
    await waitFor(() => expect(vi.mocked(toast.success)).toHaveBeenCalled(), SETTLE);

    const invalidated = invalidate.mock.calls.map((call) => JSON.stringify(
      (call[0] as { queryKey?: unknown } | undefined)?.queryKey,
    ));
    expect(invalidated).toContain(JSON.stringify(["catalog"]));
    expect(invalidated).toContain(JSON.stringify(["catalog-graph"]));
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    expect(screen.queryByText(/nothing (was|has been) moved/i)).toBeNull();
  });

  // ── D1: an open changed row holds back both selections with the notice ──

  it("holds back the move and the export selection while a changed row is open", async () => {
    await openApplications();
    fireEvent.click(within(row("Checkout web")).getByRole("button", { name: "Edit" }));
    const nameField = document.getElementById("row-app-1-appName") as HTMLInputElement;
    expect(nameField).toBeTruthy();
    fireEvent.change(nameField, { target: { value: "Checkout web 2" } });

    fireEvent.click(screen.getByRole("button", { name: "Move to server" }));
    expect(screen.getByText(ROW_SWITCH_NOTICE)).toBeTruthy();
    expect(screen.queryByText("Move Selection Mode")).toBeNull();

    fireEvent.click(within(row("Checkout web")).getByRole("button", { name: "Cancel" }));

    fireEvent.click(within(row("Checkout web")).getByRole("button", { name: "Edit" }));
    const again = document.getElementById("row-app-1-appName") as HTMLInputElement;
    fireEvent.change(again, { target: { value: "Checkout web 3" } });

    fireEvent.click(screen.getByRole("button", { name: /^export$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Selective Excel Export/ }, SETTLE));
    expect(screen.getByText(ROW_SWITCH_NOTICE)).toBeTruthy();
    expect(screen.queryByText("Export Selection Mode")).toBeNull();
  });

  // ── D4: Escape, Cancel and the focus; Escape in the server list ──

  it("closes the dialog on Escape and Cancel, keeps the selection and returns the focus to the button", async () => {
    const user = userEvent.setup();
    await openApplications();
    enterMoveSelection(["Checkout web"]);
    const openButton = within(moveBar()).getByRole("button", { name: "Move to server" });

    await user.click(openButton);
    let dialog = await screen.findByRole("dialog", {}, SETTLE);
    await within(dialog).findByRole("combobox", {}, SETTLE);

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), SETTLE);
    expect(screen.getByText("Move Selection Mode")).toBeTruthy();
    expect(moveBar()).toHaveTextContent(/\b1\s+applications?\b/i);
    expect(document.activeElement).toBe(openButton);

    await user.click(openButton);
    dialog = await screen.findByRole("dialog", {}, SETTLE);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), SETTLE);
    expect(screen.getByText("Move Selection Mode")).toBeTruthy();
    expect(moveBar()).toHaveTextContent(/\b1\s+applications?\b/i);
    expect(document.activeElement).toBe(openButton);
  });

  it("keeps the dialog open on Escape and Cancel while a move runs", async () => {
    holdMoves = true;
    await openApplications();
    enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    await chooseServer(dialog, "frankfurt-01");
    await waitFor(() => expect(moveButton(dialog)).toBeEnabled(), SETTLE);
    fireEvent.click(moveButton(dialog));
    await waitFor(() => expect(heldMoves).toHaveLength(1), SETTLE);

    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog")).toBeTruthy();

    await act(async () => {
      heldMoves[0].resolve({ data: reservationAnswer(model, heldMoves[0].request) });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), SETTLE);
  });

  it("closes only the server list on Escape across the open combobox", async () => {
    await openApplications();
    enterMoveSelection(["Checkout web"]);
    const dialog = await openMoveDialog();
    const combo = within(dialog).getByRole("combobox");
    fireEvent.click(combo);
    await within(dialog).findByRole("listbox", {}, SETTLE);

    fireEvent.keyDown(combo, { key: "Escape" });

    await waitFor(() => expect(within(dialog).queryByRole("listbox")).toBeNull(), SETTLE);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(within(dialog).getByRole("combobox")).toBeTruthy();
  });

  // ── C: the inventory rows span every column of the table ──

  it("spans the expanded row and the empty row over exactly the table's columns", async () => {
    await openApplications();
    const headers = inventoryTable().querySelectorAll("thead th").length;
    expect(headers).toBe(6);

    fireEvent.click(within(row("Checkout web")).getByText("Checkout web"));
    const expandedCell = screen.getByText("DEPLOYED SERVERS").closest("td");
    expect(expandedCell).toBeTruthy();
    expect(Number(expandedCell!.getAttribute("colspan")), "the expanded row spans every column").toBe(headers);

    const search = screen.getByPlaceholderText("Filter results...");
    fireEvent.change(search, { target: { value: "no-such-application" } });
    const emptyCell = screen.getByText("No applications match the current filters.").closest("td");
    expect(Number(emptyCell!.getAttribute("colspan")), "the empty row spans every column").toBe(headers);

    fireEvent.click(screen.getByRole("button", { name: "Move to server" }));
    await waitFor(() => expect(inventoryTable().querySelectorAll("thead th").length).toBe(7), SETTLE);
    const selectionHeaders = inventoryTable().querySelectorAll("thead th").length;
    expect(selectionHeaders).toBe(7);
    const emptySelectionCell = screen.getByText("No applications match the current filters.").closest("td");
    expect(
      Number(emptySelectionCell!.getAttribute("colspan")),
      "the empty row spans every column in a selection",
    ).toBe(selectionHeaders);
  });
});

describe("Combobox disabled", () => {
  it("stays enabled without the property and disables the field when asked", () => {
    const { rerender } = render(
      <Combobox value="" onChange={() => {}} options={[{ value: "a", label: "Alpha" }]} />,
    );
    expect(screen.getByRole("combobox")).toBeEnabled();

    rerender(
      <Combobox value="" onChange={() => {}} options={[{ value: "a", label: "Alpha" }]} disabled />,
    );
    expect(screen.getByRole("combobox")).toBeDisabled();
  });
});
