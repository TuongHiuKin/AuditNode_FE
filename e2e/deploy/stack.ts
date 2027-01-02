import { spawnSync } from "node:child_process";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { actor } from "../fixtures/actors";

/**
 * The `deploy` Playwright project runs against the production Compose stack that
 * `npm run e2e:deploy` starts. `e2e/deploy/run.mjs` knows the Compose project name, the Compose
 * files and the env file it started the stack with, and exports them as `E2E_DEPLOY_PROJECT`,
 * `E2E_DEPLOY_COMPOSE_FILES` (`path.delimiter`-separated) and `E2E_DEPLOY_ENV_FILE`. Compose names
 * each container `<project>-<service>-1`. The bootstrap administrator's credentials arrive the way
 * the other specs read an actor: `E2E_SYSTEM_ADMIN_USERNAME` and `E2E_SYSTEM_ADMIN_PASSWORD`.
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

/** The Compose command line the stack was started with, read from what run.mjs exports. */
export function composeCommand(): string[] {
  const files = (process.env.E2E_DEPLOY_COMPOSE_FILES ?? "")
    .split(path.delimiter)
    .map((file) => file.trim())
    .filter(Boolean);
  const envFile = process.env.E2E_DEPLOY_ENV_FILE ?? "";
  if (!files.length || !envFile) {
    throw new Error("e2e/deploy/run.mjs must export E2E_DEPLOY_COMPOSE_FILES and E2E_DEPLOY_ENV_FILE");
  }
  return [
    "compose",
    "-p",
    deployProject,
    ...files.flatMap((file) => ["-f", file]),
    "--env-file",
    envFile,
  ];
}

/**
 * Removes a service's container and creates a new one from the Compose files: the container's
 * own file system starts empty, the named volumes stay. This is the same container replacement an
 * image update performs.
 */
export function recreateService(service: string): void {
  dockerOrThrow([...composeCommand(), "rm", "--force", "--stop", service]);
  dockerOrThrow([...composeCommand(), "up", "-d", "--no-deps", service]);
}

/** The proxy container's log: access lines on stdout, errors on stderr. */
export function proxyLog(): string {
  return dockerOrThrow(["logs", deployContainer("proxy")]);
}

/** Every network a container is attached to, with the address it holds there. */
export function containerNetworks(service: string): Array<{ network: string; address: string }> {
  const output = dockerOrThrow([
    "inspect",
    deployContainer(service),
    "--format",
    "{{range $name, $network := .NetworkSettings.Networks}}{{$name}}={{$network.IPAddress}}{{println}}{{end}}",
  ]);
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const separator = line.indexOf("=");
      return { network: line.slice(0, separator), address: line.slice(separator + 1) };
    })
    .filter((entry) => entry.network.length > 0 && entry.address.length > 0);
}

/** The container port a service publishes on `hostPort` (e.g. "8443" -> "443"), when it does. */
export function containerPortFor(service: string, hostPort: string): string | null {
  const output = dockerOrThrow([
    "inspect",
    deployContainer(service),
    "--format",
    "{{range $port, $bindings := .NetworkSettings.Ports}}{{range $bindings}}{{$port}} {{.HostPort}}{{println}}{{end}}{{end}}",
  ]);
  for (const line of output.split(/\r?\n/)) {
    const [containerPort, mappedHostPort] = line.trim().split(/\s+/);
    if (mappedHostPort !== hostPort) continue;
    const number = containerPort.split("/")[0];
    if (/^\d+$/.test(number)) return number;
  }
  return null;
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

/** Waits until the database accepts connections again after the container was recreated. */
export async function waitForPostgres(): Promise<void> {
  await expect.poll(
    () => docker(["exec", deployContainer("postgres"), "pg_isready"]).status,
    { timeout: 90_000, message: "postgres accepts connections again" },
  ).toBe(0);
}
