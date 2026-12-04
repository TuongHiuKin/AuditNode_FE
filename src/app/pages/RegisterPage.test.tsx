import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError, type AxiosResponse } from "axios";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RegisterPage } from "./RegisterPage";

const register = vi.fn();

vi.mock("@/shared/auth/AuthContext", () => ({
  useAuth: () => ({ register }),
}));

vi.mock("react-router", async () => {
  const actual = await vi.importActual<typeof import("react-router")>("react-router");
  return { ...actual, useNavigate: () => vi.fn() };
});

/** Builds the error axios throws when the API answers with a problem payload. */
function problemError(status: number, errors?: Record<string, string[]>): AxiosError {
  return new AxiosError("Request failed", undefined, undefined, undefined, {
    status,
    statusText: "",
    headers: {},
    config: {},
    data: errors ? { errors } : {},
  } as AxiosResponse);
}

async function fillAndSubmit(password = "LongEnough!Pass1") {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/username/i), "newuser");
  await user.type(screen.getByLabelText(/email address/i), "new@auditnode.test");
  await user.type(screen.getByLabelText(/^password$/i), password);
  await user.type(screen.getByLabelText(/confirm password/i), password);
  await user.click(screen.getByRole("button", { name: /create account/i }));
}

describe("RegisterPage", () => {
  beforeEach(() => {
    register.mockReset();
  });

  /**
   * A 400 means the API refused a specific value. Showing one generic banner throws that away and
   * leaves the user re-typing every field to find the problem.
   */
  it("shows the field-level message returned with a 400", async () => {
    register.mockRejectedValue(problemError(400, {
      password: ["Passwords must be at least 8 characters."],
    }));

    render(<MemoryRouter><RegisterPage /></MemoryRouter>);
    await fillAndSubmit();

    expect(await screen.findByText(/at least 8 characters/i)).toBeInTheDocument();
  });

  it("accepts the field name in any casing", async () => {
    register.mockRejectedValue(problemError(400, {
      Password: ["Passwords must have at least one digit."],
    }));

    render(<MemoryRouter><RegisterPage /></MemoryRouter>);
    await fillAndSubmit();

    expect(await screen.findByText(/at least one digit/i)).toBeInTheDocument();
  });

  it("falls back to a readable message when a 400 carries no field map", async () => {
    register.mockRejectedValue(problemError(400));

    render(<MemoryRouter><RegisterPage /></MemoryRouter>);
    await fillAndSubmit();

    expect(await screen.findByText(/details were refused/i)).toBeInTheDocument();
  });

  it("still reports a duplicate account as a conflict", async () => {
    register.mockRejectedValue(problemError(409));

    render(<MemoryRouter><RegisterPage /></MemoryRouter>);
    await fillAndSubmit();

    expect(await screen.findByText(/already exists/i)).toBeInTheDocument();
  });

  it("clears a previous field error when the form is resubmitted", async () => {
    register.mockRejectedValueOnce(problemError(400, {
      password: ["Passwords must be at least 8 characters."],
    }));

    render(<MemoryRouter><RegisterPage /></MemoryRouter>);
    await fillAndSubmit();
    await screen.findByText(/at least 8 characters/i);

    register.mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => {
      expect(screen.queryByText(/at least 8 characters/i)).not.toBeInTheDocument();
    });
  });
});
