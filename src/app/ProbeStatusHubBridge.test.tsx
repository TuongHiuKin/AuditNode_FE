import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { authState, stop } = vi.hoisted(() => ({
  authState: { status: "authenticated" as string },
  stop: vi.fn(async () => undefined),
}));

vi.mock("@/shared/auth/AuthContext", () => ({
  useAuth: () => authState,
}));

vi.mock("@/services/probeStatusHub", () => ({
  startProbeStatusHub: vi.fn(async () => ({ stop })),
}));

import { ProbeStatusHubBridge } from "@/app/ProbeStatusHubBridge";
import { startProbeStatusHub } from "@/services/probeStatusHub";
import { getProbeStatusSnapshot, replaceProbeStatuses } from "@/services/probeStatusStore";

const row = {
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
};

describe("ProbeStatusHubBridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.status = "authenticated";
  });

  afterEach(() => {
    authState.status = "authenticated";
  });

  it("opens the connection only while the session is signed in", async () => {
    const { rerender } = render(<ProbeStatusHubBridge />);
    await waitFor(() => expect(startProbeStatusHub).toHaveBeenCalledTimes(1));

    authState.status = "anonymous";
    rerender(<ProbeStatusHubBridge />);

    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
  });

  it("clears the shared status list when the session ends", async () => {
    replaceProbeStatuses([row]);
    const { unmount } = render(<ProbeStatusHubBridge />);
    await waitFor(() => expect(startProbeStatusHub).toHaveBeenCalledTimes(1));

    unmount();

    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(getProbeStatusSnapshot().rows).toHaveLength(0);
  });

  it("does nothing for a visitor who is not signed in", () => {
    authState.status = "anonymous";
    render(<ProbeStatusHubBridge />);

    expect(startProbeStatusHub).not.toHaveBeenCalled();
  });
});
