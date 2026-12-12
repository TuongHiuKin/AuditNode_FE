// Global test setup — imported by vitest before every test file.
// Extends vitest's `expect` with @testing-library/jest-dom matchers.
// (e.g. toBeInTheDocument, toHaveTextContent, toBeVisible, etc.)
// The `/vitest` entry augments vitest's own matcher types; Vitest 5 no longer reads `jest.Matchers`.
import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

// Polyfill ResizeObserver for ReactFlow tests
class ResizeObserverMock {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

global.ResizeObserver = ResizeObserverMock;

// Polyfill scrollIntoView for JSDOM
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = vi.fn();
}

setAuthenticatedSession("test-memory-token", {
  id: "test-user-id",
  username: "Test User",
  roles: ["Admin"],
});

