import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const { getHistory } = vi.hoisted(() => ({ getHistory: vi.fn() }));

vi.mock("@/services/probeStatusService", async () => {
  const actual = await vi.importActual<typeof import("@/services/probeStatusService")>(
    "@/services/probeStatusService",
  );
  return { ...actual, ProbeStatusService: { ...actual.ProbeStatusService, getHistory } };
});

type HistoryComponent = (props: { portMappingId: string }) => ReactNode;

/**
 * Resolved at run time, not at transform time: the component does not exist yet, and a static
 * import would stop this file from loading at all, so the run would name no behaviour. Each test
 * then fails on its own subject, and the file needs no edit when the component appears.
 */
const componentPath = "./ProbeStatusHistory.tsx";
const loaded = (await import(/* @vite-ignore */ componentPath).catch(() => ({}))) as unknown as {
  ProbeStatusHistory?: HistoryComponent;
};

function notImplemented(): never {
  throw new Error("src/shared/ui/ProbeStatusHistory.tsx does not export ProbeStatusHistory yet");
}

const ProbeStatusHistory: HistoryComponent = loaded.ProbeStatusHistory ?? notImplemented;

const portMappingId = "mapping-1";

function change(oldStatus: string, newStatus: string, at: string) {
  return { oldStatus, newStatus, at };
}

function renderHistory() {
  return render(<ProbeStatusHistory portMappingId={portMappingId} />);
}

async function openHistory() {
  await userEvent.click(screen.getByRole("button", { name: /status history/i }));
}

describe("ProbeStatusHistory", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks for nothing until the reader opens the history", async () => {
    renderHistory();

    expect(screen.getByRole("button", { name: /status history/i })).toBeInTheDocument();
    expect(getHistory).not.toHaveBeenCalled();
  });

  it("says it is loading while the request is still open", async () => {
    getHistory.mockReturnValue(new Promise(() => {}));

    renderHistory();
    await openHistory();

    expect(await screen.findByText(/loading/i)).toBeInTheDocument();
  });

  it("requests the history of the port mapping it was given", async () => {
    getHistory.mockResolvedValue([]);

    renderHistory();
    await openHistory();

    expect(getHistory).toHaveBeenCalledWith(portMappingId, expect.any(AbortSignal));
  });

  it("lists the changes newest first, each with both statuses and its local time", async () => {
    const newest = change("UP", "DOWN", "2026-12-13T09:15:00.000Z");
    const oldest = change("DOWN", "UNKNOWN", "2026-12-13T08:00:00.000Z");
    getHistory.mockResolvedValue([oldest, newest]);

    renderHistory();
    await openHistory();

    const items = await screen.findAllByRole("listitem");
    expect(items).toHaveLength(2);

    expect(items[0]).toHaveTextContent(/UP[\s\S]*DOWN/);
    expect(items[1]).toHaveTextContent(/DOWN[\s\S]*UNKNOWN/);

    const newestTime = items[0].querySelector("time");
    expect(newestTime).toHaveAttribute("dateTime", new Date(newest.at).toISOString());
    expect(items[0]).toHaveTextContent(new Date(newest.at).toLocaleString());
    expect(items[1]).toHaveTextContent(new Date(oldest.at).toLocaleString());
  });

  it("explains an empty retention window without naming a fixed window length", async () => {
    getHistory.mockResolvedValue([]);

    renderHistory();
    await openHistory();

    expect(await screen.findByText("No status changes in the retention window.")).toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toMatch(/\b24\s*h/i);
  });

  it("reports a failed read instead of staying on the loading text", async () => {
    getHistory.mockRejectedValue(new Error("Network Error"));

    renderHistory();
    await openHistory();

    expect(await screen.findByRole("alert")).toHaveTextContent(/could not/i);
  });

  it("says the port mapping is gone when the API answers 404", async () => {
    getHistory.mockRejectedValue(
      Object.assign(new Error("Request failed with status code 404"), { response: { status: 404 } }),
    );

    renderHistory();
    await openHistory();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This port mapping is no longer available.",
    );
  });

  it("cancels the request when the reader closes the history", async () => {
    getHistory.mockReturnValue(new Promise(() => {}));

    const view = renderHistory();
    await openHistory();

    const [, signal] = getHistory.mock.calls[0] as [string, AbortSignal];
    expect(signal.aborted).toBe(false);

    view.unmount();

    expect(signal.aborted).toBe(true);
  });
});
