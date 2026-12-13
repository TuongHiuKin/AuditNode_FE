import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProbeStatus } from "@/shared/api/probeStatusTypes";
import { ProbeStatusDot } from "./ProbeStatusDot";

function row(overrides: Partial<ProbeStatus> = {}): ProbeStatus {
  return {
    portMappingId: "port-1",
    serverId: "server-1",
    applicationId: "app-1",
    portNumber: 8080,
    protocol: "TCP",
    probeEnabled: true,
    probeKind: "TCP",
    probeHttpPath: null,
    status: "UP",
    latencyMs: 12,
    checkedAt: "2026-12-13T12:00:00.000Z",
    canEdit: true,
    ...overrides,
  };
}

describe("ProbeStatusDot", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T12:00:12.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("names the state, the latency and the age instead of relying on colour", () => {
    render(<ProbeStatusDot row={row()} />);
    expect(screen.getByRole("img", { name: "Port 8080 status UP, 12 ms, checked 12 s ago" })).toBeInTheDocument();
  });

  it("shows the down state for a port that stopped answering", () => {
    render(<ProbeStatusDot row={row({ status: "DOWN", latencyMs: null, checkedAt: "2026-12-13T12:00:02.000Z" })} />);
    const dot = screen.getByRole("img", { name: /Port 8080 status DOWN/ });
    expect(dot).toHaveAttribute("data-probe-status", "DOWN");
  });

  it("renders nothing for a port whose probing is off", () => {
    const { container } = render(<ProbeStatusDot row={row({ probeEnabled: false })} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("opens the tooltip on hover and keeps the age moving while it stays open", () => {
    render(<ProbeStatusDot row={row()} />);
    const dot = screen.getByRole("img", { name: /Port 8080 status UP/ });

    act(() => { dot.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(screen.getByRole("tooltip")).toHaveTextContent("UP · 12 ms · checked 12 s ago");

    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.getByRole("tooltip")).toHaveTextContent("checked 15 s ago");

    act(() => { dot.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});
