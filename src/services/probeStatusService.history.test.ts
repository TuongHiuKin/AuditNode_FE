import { beforeEach, describe, expect, it, vi } from "vitest";
import apiClient from "@/shared/api/client";
import { ProbeStatusService } from "@/services/probeStatusService";

vi.mock("@/shared/api/client", () => ({ default: { get: vi.fn(), put: vi.fn() } }));

/** One transition as `GET /api/v1/probe-status/{id}/history` returns it. */
const change = {
  oldStatus: "UP",
  newStatus: "DOWN",
  at: "2026-12-13T09:15:00.000Z",
};

describe("ProbeStatusService.getHistory", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads the history route of the port mapping it was given", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: [change] });

    await ProbeStatusService.getHistory("mapping-1");

    const [url] = vi.mocked(apiClient.get).mock.calls[0];
    expect(url).toBe("/api/v1/probe-status/mapping-1/history");
  });

  it("returns the changes the route sent, in the order the server chose", async () => {
    const older = { ...change, oldStatus: "DOWN", newStatus: "UP", at: "2026-12-13T08:00:00.000Z" };
    vi.mocked(apiClient.get).mockResolvedValue({ data: [change, older] });

    const history = await ProbeStatusService.getHistory("mapping-1");

    expect(history.map((entry) => entry.at)).toEqual([
      "2026-12-13T09:15:00.000Z",
      "2026-12-13T08:00:00.000Z",
    ]);
    expect(history[0].oldStatus).toBe("UP");
    expect(history[0].newStatus).toBe("DOWN");
  });

  it("hands the caller's abort signal to the request so a closed panel cancels it", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: [] });
    const controller = new AbortController();

    await ProbeStatusService.getHistory("mapping-1", controller.signal);

    const [, options] = vi.mocked(apiClient.get).mock.calls[0];
    expect((options as { signal?: AbortSignal }).signal).toBe(controller.signal);
    expect((options as { signal?: AbortSignal }).signal?.aborted).toBe(false);

    controller.abort();
    expect((options as { signal?: AbortSignal }).signal?.aborted).toBe(true);
  });

  it("refuses to build a request for an empty port mapping identifier", async () => {
    await expect(ProbeStatusService.getHistory("")).rejects.toThrow(/port mapping/i);
    expect(apiClient.get).not.toHaveBeenCalled();
  });
});
