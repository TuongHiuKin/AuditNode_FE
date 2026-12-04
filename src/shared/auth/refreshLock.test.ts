import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { resetRefreshLockForTests, withRefreshLock } from "@/shared/auth/refreshLock";

describe("withRefreshLock", () => {
  beforeEach(() => {
    resetRefreshLockForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the Web Locks API when the browser provides one", async () => {
    const request = vi.fn(async (_name: string, task: () => Promise<unknown>) => task());
    vi.stubGlobal("navigator", { locks: { request } });

    const result = await withRefreshLock(async () => "token");

    expect(result).toBe("token");
    expect(request).toHaveBeenCalledWith("auditnode.auth.refresh", expect.any(Function));
  });

  it("queues same-tab callers when Web Locks is unavailable", async () => {
    vi.stubGlobal("navigator", {});

    const order: string[] = [];
    const slow = withRefreshLock(async () => {
      order.push("first-start");
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push("first-end");
      return "first";
    });
    const fast = withRefreshLock(async () => {
      order.push("second-start");
      return "second";
    });

    await expect(slow).resolves.toBe("first");
    await expect(fast).resolves.toBe("second");

    // Without the queue the second task would start before the first finished.
    expect(order).toEqual(["first-start", "first-end", "second-start"]);
  });

  it("keeps the queue usable after a task rejects", async () => {
    vi.stubGlobal("navigator", {});

    await expect(withRefreshLock(async () => {
      throw new Error("refresh failed");
    })).rejects.toThrow("refresh failed");

    // A rejected refresh must not poison the chain, or every later request would hang.
    await expect(withRefreshLock(async () => "recovered")).resolves.toBe("recovered");
  });

  it("passes the task's own rejection through untouched", async () => {
    vi.stubGlobal("navigator", {});

    await expect(withRefreshLock(async () => {
      throw new Error("original");
    })).rejects.toThrow("original");
  });
});
