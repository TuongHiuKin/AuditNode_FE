import { spawnSync } from "node:child_process";
import { expect, type Page } from "@playwright/test";
import { actor } from "../fixtures/actors";

/**
 * The `deploy` Playwright project runs against the production Compose stack that
 * `npm run e2e:deploy` starts. `e2e/deploy/run.mjs` knows the Compose project name and exports
 * it as `E2E_DEPLOY_PROJECT`; Compose names each container `<project>-<service>-1`. The bootstrap
 * administrator's credentials arrive the way the other specs read an actor: `run.mjs` exports
 * `E2E_SYSTEM_ADMIN_USERNAME` and `E2E_SYSTEM_ADMIN_PASSWORD` for the stack it started.
 */
export const deployProject = process.env.E2E_DEPLOY_PROJECT ?? "auditnode-deploy";

export function deployContainer(service: string): string {
  return `${deployProject}-${service}-1`;
}

function docker(args: string[]): { status: number; output: string } {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.error) throw result.error;
  return { status: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

export function dockerOrThrow(args: string[]): string {
  const { status, output } = docker(args);
  if (status !== 0) throw new Error(`docker ${args.join(" ")} exited with ${status}: ${output.trim()}`);
  return output;
}

/** Restarts one service of the running stack; Compose keeps the container and its volumes. */
export function restartService(service: string): void {
  dockerOrThrow(["restart", deployContainer(service)]);
}

/** The proxy container's log: access lines on stdout, errors on stderr. */
export function proxyLog(): string {
  return dockerOrThrow(["logs", deployContainer("proxy")]);
}

/** Signs in through the HTTPS origin as the bootstrap administrator. */
export async function signIn(page: Page): Promise<void> {
  const credentials = actor("systemAdmin");
  await page.goto("/login");
  await page.locator("#login-username").fill(credentials.username);
  await page.locator("#login-password").fill(credentials.password);
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /^users$/i })).toBeVisible({ timeout: 15_000 });
}

/** Waits until the database accepts connections again after a restart. */
export async function waitForPostgres(): Promise<void> {
  await expect.poll(
    () => docker(["exec", deployContainer("postgres"), "pg_isready"]).status,
    { timeout: 90_000, message: "postgres accepts connections again" },
  ).toBe(0);
}
