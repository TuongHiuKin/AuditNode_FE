import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProbeSettingsPanel } from "@/features/inventory/components/ProbeSettingsPanel";
import { ProbeStatusService, probeSettingsErrorMessage } from "@/services/probeStatusService";
import type { ProbeStatus } from "@/shared/api/probeStatusTypes";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/services/probeStatusService", async () => {
  const actual = await vi.importActual<typeof import("@/services/probeStatusService")>(
    "@/services/probeStatusService",
  );
  return {
    ...actual,
    ProbeStatusService: { getStatuses: vi.fn(), updateSettings: vi.fn() },
  };
});

const mapping: ProbeStatus = {
  portMappingId: "mapping-1",
  serverId: "server-1",
  applicationId: "app-1",
  portNumber: 8080,
  protocol: "TCP",
  probeEnabled: true,
  probeKind: "HTTP",
  probeHttpPath: "/health",
  status: "UP",
  latencyMs: 12,
  checkedAt: "2026-12-12T07:00:00Z",
  canEdit: true,
};

function httpError(status: number) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status },
  });
}

describe("ProbeSettingsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ProbeStatusService.getStatuses).mockResolvedValue([mapping]);
  });

  it("shows the stored settings of an editable port mapping", async () => {
    render(<ProbeSettingsPanel portMappingId="mapping-1" />);

    expect(await screen.findByLabelText(/enable probing/i)).toBeChecked();
    expect(screen.getByLabelText(/protocol/i)).toHaveValue("HTTP");
    expect(screen.getByLabelText(/http path/i)).toHaveValue("/health");
  });

  it("shows only the stored state when the caller cannot edit", async () => {
    vi.mocked(ProbeStatusService.getStatuses).mockResolvedValue([{ ...mapping, canEdit: false }]);

    render(<ProbeSettingsPanel portMappingId="mapping-1" />);

    expect(await screen.findByText(/only the owner or an editor can change/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/enable probing/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /save/i })).not.toBeInTheDocument();
  });

  it("saves enabled, kind and path for the selected port mapping", async () => {
    vi.mocked(ProbeStatusService.getStatuses).mockResolvedValue([{ ...mapping, probeEnabled: false }]);
    vi.mocked(ProbeStatusService.updateSettings).mockResolvedValue({
      ...mapping,
      probeEnabled: true,
      probeKind: "TCP",
      probeHttpPath: null,
    });

    render(<ProbeSettingsPanel portMappingId="mapping-1" />);
    const toggle = await screen.findByLabelText(/enable probing/i);
    await userEvent.click(toggle);
    await userEvent.selectOptions(screen.getByLabelText(/protocol/i), "TCP");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() =>
      expect(ProbeStatusService.updateSettings).toHaveBeenCalledWith("mapping-1", {
        enabled: true,
        kind: "TCP",
        httpPath: null,
      }),
    );
  });

  it("explains a refused change instead of leaving the form unchanged", async () => {
    vi.mocked(ProbeStatusService.updateSettings).mockRejectedValue(httpError(403));

    render(<ProbeSettingsPanel portMappingId="mapping-1" />);
    await screen.findByLabelText(/enable probing/i);
    await userEvent.click(screen.getByRole("button", { name: /save/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      new RegExp(probeSettingsErrorMessage(403), "i"),
    );
  });

  it("does not send an HTTP path that is not absolute", async () => {
    render(<ProbeSettingsPanel portMappingId="mapping-1" />);
    const path = await screen.findByLabelText(/http path/i);
    await userEvent.clear(path);
    await userEvent.type(path, "health");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/start with a slash/i);
    expect(ProbeStatusService.updateSettings).not.toHaveBeenCalled();
  });

  it("hints that an enabled port which was never checked may be outside the allowed ranges", async () => {
    vi.mocked(ProbeStatusService.getStatuses).mockResolvedValue([
      { ...mapping, status: "UNKNOWN", latencyMs: null, checkedAt: null },
    ]);

    render(<ProbeSettingsPanel portMappingId="mapping-1" />);

    expect(await screen.findByText(/outside the probe address ranges/i)).toBeInTheDocument();
  });

  it("offers the status history of a port whose probing is on", async () => {
    render(<ProbeSettingsPanel portMappingId="mapping-1" />);

    await screen.findByLabelText(/enable probing/i);

    expect(screen.getByRole("button", { name: /status history/i })).toBeInTheDocument();
  });

  it("leaves the status history out when probing is off for that port", async () => {
    vi.mocked(ProbeStatusService.getStatuses).mockResolvedValue([
      { ...mapping, probeEnabled: false },
    ]);

    render(<ProbeSettingsPanel portMappingId="mapping-1" />);

    await screen.findByLabelText(/enable probing/i);

    expect(screen.queryByRole("button", { name: /status history/i })).not.toBeInTheDocument();
  });
});
