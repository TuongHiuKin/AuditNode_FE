import { beforeEach, describe, expect, it, vi } from "vitest";
import apiClient from "@/shared/api/client";
import { ProbeStatusService, probeSettingsErrorMessage } from "@/services/probeStatusService";

vi.mock("@/shared/api/client", () => ({ default: { get: vi.fn(), put: vi.fn() } }));

const row = {
  portMappingId: "mapping-1",
  serverId: "server-1",
  applicationId: "app-1",
  portNumber: 8080,
  probeEnabled: false,
  probeKind: "TCP",
  probeHttpPath: null,
  status: "UNKNOWN",
  latencyMs: null,
  checkedAt: null,
  canEdit: true,
};

describe("ProbeStatusService", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads the bare list the probe status route returns", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: [row] });

    await expect(ProbeStatusService.getStatuses()).resolves.toEqual([row]);
    expect(apiClient.get).toHaveBeenCalledWith("/api/v1/probe-status", expect.anything());
  });

  it("sends enabled, kind and httpPath to the settings route", async () => {
    vi.mocked(apiClient.put).mockResolvedValue({
      data: { ...row, probeEnabled: true, probeKind: "HTTP", probeHttpPath: "/health" },
    });

    const saved = await ProbeStatusService.updateSettings("mapping-1", {
      enabled: true,
      kind: "HTTP",
      httpPath: "/health",
    });

    expect(apiClient.put).toHaveBeenCalledWith("/api/v1/probe-status/mapping-1/settings", {
      enabled: true,
      kind: "HTTP",
      httpPath: "/health",
    });
    expect(saved.probeHttpPath).toBe("/health");
  });

  it("refuses to build a request for an empty port mapping identifier", async () => {
    await expect(
      ProbeStatusService.updateSettings("", { enabled: true, kind: "TCP", httpPath: null }),
    ).rejects.toThrow(/port mapping/i);
    expect(apiClient.put).not.toHaveBeenCalled();
  });

  it("refuses an HTTP path that does not start with a slash before sending it", async () => {
    await expect(
      ProbeStatusService.updateSettings("mapping-1", { enabled: true, kind: "HTTP", httpPath: "health" }),
    ).rejects.toThrow(/path/i);
    expect(apiClient.put).not.toHaveBeenCalled();
  });

  it("names each refusal so the panel can explain it", () => {
    expect(probeSettingsErrorMessage(400)).toMatch(/not valid/i);
    expect(probeSettingsErrorMessage(403)).toMatch(/permission/i);
    expect(probeSettingsErrorMessage(404)).toMatch(/no longer/i);
    expect(probeSettingsErrorMessage(undefined)).toMatch(/could not be saved/i);
  });
});
