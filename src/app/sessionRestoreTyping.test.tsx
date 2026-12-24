import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import apiClient from "@/shared/api/client";
import { AuthProvider } from "@/shared/auth/AuthContext";
import { beginAuthInitialization } from "@/shared/auth/authStore";
import { resetRefreshLockForTests } from "@/shared/auth/refreshLock";

vi.mock("@/shared/api/client", () => ({
  default: {
    post: vi.fn(),
    get: vi.fn(),
  },
}));

/**
 * A visitor opens the login page and starts typing while the session restore is still in
 * flight. However that answer turns out, the form they are looking at must be the same form:
 * the username they typed has to be there when the refresh answer arrives.
 */
describe("login page while the session is being restored", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    beginAuthInitialization();
    resetRefreshLockForTests();
  });

  it("keeps the username that was typed when the refresh answer arrives", async () => {
    window.history.replaceState(null, "", "/login");

    let answerRefresh: (value: { data: { accessToken: string; expiresIn: number } }) => void = () => undefined;
    vi.mocked(apiClient.post).mockImplementation((url: string) => {
      if (url === "/api/v1/auth/refresh") {
        return new Promise((resolve) => {
          answerRefresh = resolve;
        });
      }
      return Promise.reject(new Error(`unexpected POST ${url}`));
    });
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { id: "user-7", username: "ada", roles: [] },
    });

    // The router reads the address when the module is evaluated, so the app is imported after
    // the address is set.
    const { AuthenticatedApplication } = await import("@/app/App");
    render(
      <AuthProvider>
        <AuthenticatedApplication />
      </AuthProvider>,
    );

    const username = screen.getByLabelText("Username");
    await userEvent.type(username, "ada");
    expect(username).toHaveValue("ada");

    answerRefresh({ data: { accessToken: "memory-token", expiresIn: 300 } });
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith("/api/v1/auth/me"));

    expect(screen.getByLabelText("Username")).toHaveValue("ada");
  });
});
