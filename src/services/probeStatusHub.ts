import { HubConnectionBuilder, LogLevel } from "@microsoft/signalr";
import { API_BASE, refreshAccessToken } from "@/shared/api/client";
import { API_ENDPOINTS } from "@/config/endpoints";
import { getAccessToken } from "@/shared/auth/authStore";
import { isAccessTokenExpired } from "@/shared/auth/tokenExpiry";
import type { ProbeStatusChange } from "@/shared/api/probeStatusTypes";
import { applyProbeStatusChange, loadProbeStatuses } from "@/services/probeStatusStore";

/** The event the API pushes every status transition on. */
export const PROBE_STATUS_EVENT = "probeStatusChanged";

/** First wait before a reconnect; it doubles up to this ceiling. */
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 60_000;

/** The slice of the SignalR client this module drives, so a test can supply its own. */
export interface ProbeStatusHubConnection {
  on(event: string, handler: (change: ProbeStatusChange) => void): void;
  onclose(handler: () => void): void;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface ProbeStatusHubSession {
  stop(): Promise<void>;
}

export interface ProbeStatusHubOptions {
  connection?: ProbeStatusHubConnection;
  /** Overridden by tests; production reads the REST route into the shared store. */
  loadSnapshot?: () => Promise<void>;
  retryBaseMs?: number;
}

/**
 * Opens the live status channel: subscribes to pushed transitions, and after every (re)connect
 * reloads the REST snapshot so a change that happened while the channel was down is not missed.
 */
export async function startProbeStatusHub(
  options: ProbeStatusHubOptions = {},
): Promise<ProbeStatusHubSession> {
  const connection = options.connection ?? createProbeStatusConnection();
  const loadSnapshot = options.loadSnapshot ?? (() => loadProbeStatuses());
  const retryBaseMs = options.retryBaseMs ?? RETRY_BASE_MS;

  let stopped = false;
  let connecting = false;
  let retries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  connection.on(PROBE_STATUS_EVENT, applyProbeStatusChange);
  connection.onclose(() => scheduleRetry());

  async function reloadSnapshot() {
    try {
      await loadSnapshot();
    } catch {
      // The store keeps its previous snapshot and marks itself stale; the hub stays connected.
    }
  }

  async function connect() {
    if (stopped || connecting) return;
    connecting = true;
    try {
      await connection.start();
      if (stopped) {
        await stopConnection();
        return;
      }
      retries = 0;
      await reloadSnapshot();
    } catch {
      // The channel is not up; the REST snapshot still tells the view where things stand.
      await reloadSnapshot();
      scheduleRetry();
    } finally {
      connecting = false;
    }
  }

  function scheduleRetry() {
    if (stopped || retryTimer) return;
    const delay = Math.min(retryBaseMs * 2 ** retries, RETRY_MAX_MS);
    retries += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, delay);
  }

  async function stopConnection() {
    try {
      await connection.stop();
    } catch {
      // Already closed; there is nothing left to release.
    }
  }

  await connect();

  return {
    async stop() {
      if (stopped) return;
      stopped = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      await stopConnection();
    },
  };
}

/** A fresh token per handshake: the server closes the channel when the token it holds expires. */
export async function accessTokenForHub(): Promise<string> {
  const token = getAccessToken();
  if (token && !isAccessTokenExpired(token)) return token;

  // Goes through the same single-flight refresh the REST interceptor uses, so a reconnect and a
  // 401 retry never present the same refresh token twice.
  return refreshAccessToken();
}

function createProbeStatusConnection(): ProbeStatusHubConnection {
  const url = `${API_BASE.replace(/\/$/, "")}${API_ENDPOINTS.PROBE_STATUS.HUB}`;

  return new HubConnectionBuilder()
    .withUrl(url, { accessTokenFactory: accessTokenForHub })
    .configureLogging(LogLevel.Warning)
    .build();
}
