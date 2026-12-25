import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationService } from "@/services/applicationService";

vi.mock("@/shared/api/client", () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}));

describe("ApplicationService Phase 6 contract", () => {
  beforeEach(() => vi.clearAllMocks());

  it("no longer exposes its own list method, so catalogs read through the shared paged path", () => {
    expect("getApplications" in ApplicationService).toBe(false);
  });
});
