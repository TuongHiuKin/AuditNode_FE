import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { actor } from "../fixtures/actors";

const apiServiceAddress = "10.213.77.12";
const container = "auditnode-simulated-api-1";

/** Only the simulated service is ever stopped; nothing else in the stack is touched. */
function docker(args: string[]) {
  execFileSync("docker", args, { stdio: "ignore" });
} 

test("a stopped service turns its port and server status down within two intervals", async ({ page }) => {
  const credentials = actor("owner");
  await page.goto("/login");
  await page.locator("#login-username").fill(credentials.username);
  await page.locator("#login-password").fill(credentials.password);
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15_000 });

  await page.goto("/topology");
  const serverNode = page.locator(".react-flow__node").filter({ hasText: apiServiceAddress }).first();
  await expect(serverNode).toBeVisible({ timeout: 30_000 });

  const serverStatus = serverNode.locator("[aria-label^=\"Server status\"]").first();
  await expect(serverStatus).toContainText("UP", { timeout: 30_000 });

  await serverNode.getByText(/^sim-api-/).first().click();
  const portDot = serverNode.getByRole("img", { name: /Port 8081 status/ }).first();
  await expect(portDot).toHaveAttribute("data-probe-status", "UP", { timeout: 30_000 });

  docker(["stop", container]);
  await expect(portDot).toHaveAttribute("data-probe-status", "DOWN", { timeout: 20_000 });
  await expect(serverStatus).not.toContainText("UP", { timeout: 20_000 });

  docker(["start", container]);
  await expect(portDot).toHaveAttribute("data-probe-status", "UP", { timeout: 20_000 });
  await expect(serverStatus).toContainText("UP", { timeout: 20_000 });
});
