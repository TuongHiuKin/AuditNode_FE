import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { AdminUsers } from "@/app/pages/AdminUsers";
const mutateAsync = vi.fn().mockResolvedValue(undefined);
vi.mock("@/features/admin-users/api/useAdminUsers", () => ({ useAdminUsers: () => ({ users: { data: [{ id: "u1", username: "alice", email: "a@x.test", enabled: true, isSystemAdmin: true }], isPending: false, isError: false }, status: { isPending: false, mutate: vi.fn() }, create: { isPending: false, mutateAsync: vi.fn() }, role: { isPending: false, mutateAsync }, remove: { isPending: false, mutateAsync: vi.fn() }, size: 25 }) }));
describe("AdminUsers system role controls", () => { it("shows current role and confirms revoke", async () => { vi.spyOn(window, "confirm").mockReturnValue(true); render(<MemoryRouter><AdminUsers /></MemoryRouter>); fireEvent.click(screen.getByRole("button", { name: "Revoke SystemAdmin" })); await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ id: "u1", systemAdmin: false })); }); });
