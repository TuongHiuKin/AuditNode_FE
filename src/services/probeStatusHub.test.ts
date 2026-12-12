import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("@/shared/api/client", () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn() },
  refreshAccessToken: vi.fn(),
  API_BASE_URL: "https://api.auditnode.test",
}));

vi.mock("@/services/probeStatusService", () => ({
  ProbeStatusService: { getStatuses: vi.fn(), updateSettings: vi.fn() },
}));

import { refreshAccessToken } from "@/shared/api/client";
import { setAccessToken } from "@/shared/auth/authStore";
import { ProbeStatusService } from "@/services/probeStatusService";
import {
  PROBE_STATUS_EVENT,
  accessTokenForHub,
  startProbeStatusHub,
  type ProbeStatusHubConnection,
} from "@/services/probeStatusHub";
import { getProbeStatusSnapshot, resetProbeStatuses } from "@/services/probeStatusStore";
import type { ProbeStatus, ProbeStatusChange } from "@/shared/api/probeStatusTypes";

function row(overrides: Partial<ProbeStatus> = {}): ProbeStatus {
  return {
    portMappingId: "mapping-1",
    serverId: "server-1",
    applicationId: "app-1",
    portNumber: 8080,
    protocol: "TCP",
    probeEnabled: true,
    probeKind: "TCP",
    probeHttpPath: null,
    status: "UP",
    latencyMs: 12,
    checkedAt: "2026-12-12T07:00:00Z",
    canEdit: true,
    ...overrides,
  };
}

interface FakeConnection extends ProbeStatusHubConnection {
  start: Mock<() => Promise<void>>;
  stop: Mock<() => Promise<void>>;
  on: Mock<(event: string, handler: (change: ProbeStatusChange) => void) => void>;
  onclose: Mock<(handler: () => void) => void>;
  emitChange: (change: ProbeStatusChange) => void;
  emitClose: () => void;
}

function fakeConnection(start: () => Promise<void> = async () => undefined): FakeConnection {
  const handlers = new Map<string, (change: ProbeStatusChange) => void>();
  let closeHandler: (() => void) | null = null;
  const connection: FakeConnection = {
    start: vi.fn(start),
    stop: vi.fn(async () => undefined),
    on: vi.fn((event: string, handler: (change: ProbeStatusChange) => void) => {
      handlers.set(event, handler);
    }),
    onclose: vi.fn((handler: () => void) => {
      closeHandler = handler;
    }),
    emitChange: (change) => handlers.get(PROBE_STATUS_EVENT)?.(change),
    emitClose: () => closeHandler?.(),
  };
  return connection;
}

function change(overrides: Partial<ProbeStatusChange> = {}): ProbeStatusChange {
  return {
    portMappingId: "mapping-1",
    oldStatus: "UP",
    newStatus: "DOWN",
    latencyMs: null,
    checkedAt: "2026-12-12T07:05:00Z",
    changedAt: "2026-12-12T07:05:00Z",
    ...overrides,
  };
}

function base64Url(input: string): string {
  return btoa(input).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function tokenWithExpiry(exp: number): string {
  return [
    base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    base64Url(JSON.stringify({ sub: "user-1", exp })),
    "signature",
  ].join(".");
}

describe("probe status hub", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetProbeStatuses();
    vi.useFakeTimers();
    vi.mocked(ProbeStatusService.getStatuses).mockResolvedValue([row()]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("subscribes to the change event and loads the REST snapshot on connect", async () => {
    const connection = fakeConnection();

    const session = await startProbeStatusHub({ connection, retryBaseMs: 1000 });

    expect(connection.start).toHaveBeenCalledTimes(1);
    expect(connection.on).toHaveBeenCalledWith(PROBE_STATUS_EVENT, expect.any(Function));
    expect(ProbeStatusService.getStatuses).toHaveBeenCalledTimes(1);
    expect(getProbeStatusSnapshot().rows).toHaveLength(1);

    connection.emitChange(change());
    expect(getProbeStatusSnapshot().rows[0].status).toBe("DOWN");

    await session.stop();
  });

  it("reloads the REST snapshot after every reconnect", async () => {
    const connection = fakeConnection();
    const session = await startProbeStatusHub({ connection, retryBaseMs: 1000 });
    expect(getProbeStatusSnapshot().rows[0].status).toBe("UP");

    vi.mocked(ProbeStatusService.getStatuses).mockResolvedValue([row({ status: "DOWN" })]);
    connection.emitClose();
    await vi.advanceTimersByTimeAsync(1000);

    expect(connection.start).toHaveBeenCalledTimes(2);
    expect(ProbeStatusService.getStatuses).toHaveBeenCalledTimes(2);
    expect(getProbeStatusSnapshot().rows[0].status).toBe("DOWN");

    await session.stop();
  });

  it("retries when the first handshake fails", async () => {
    let attempts = 0;
    const connection = fakeConnection(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("negotiate failed");
    });

    const session = await startProbeStatusHub({ connection, retryBaseMs: 1000 });
    expect(connection.start).toHaveBeenCalledTimes(1);
    expect(getProbeStatusSnapshot().rows).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1000);

    expect(connection.start).toHaveBeenCalledTimes(2);
    expect(getProbeStatusSnapshot().rows).toHaveLength(1);

    await session.stop();
  });

  it("stops reconnecting after stop", async () => {
    const connection = fakeConnection();
    const session = await startProbeStatusHub({ connection, retryBaseMs: 1000 });

    await session.stop();
    expect(connection.stop).toHaveBeenCalledTimes(1);

    connection.emitClose();
    await vi.advanceTimersByTimeAsync(5000);

    expect(connection.start).toHaveBeenCalledTimes(1);
  });
});

describe("accessTokenForHub", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the current token without asking for a refresh while it is valid", async () => {
    const valid = tokenWithExpiry(Math.floor(Date.now() / 1000) + 600);
    setAccessToken(valid);

    await expect(accessTokenForHub()).resolves.toBe(valid);
    expect(refreshAccessToken).not.toHaveBeenCalled();
  });

  it("asks the existing auth layer for a refresh when the token has expired", async () => {
    setAccessToken(tokenWithExpiry(Math.floor(Date.now() / 1000) - 5));
    vi.mocked(refreshAccessToken).mockResolvedValue("refreshed-token");

    await expect(accessTokenForHub()).resolves.toBe("refreshed-token");
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
  });
});
