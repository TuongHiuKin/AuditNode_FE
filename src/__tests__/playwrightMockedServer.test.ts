import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The mocked Playwright project used to run against `http://localhost:5173` and reuse whatever
 * server was already listening there, so a run could serve another card's worktree - or die with
 * `ERR_CONNECTION_REFUSED` when that other server stopped. Each task folder gets a port of its
 * own, and a server is never reused.
 *
 * `e2e/mockedServerPort.ts` is the contract: `mockedServerPort(worktreePath)` answers the port the
 * mocked project uses for that worktree, and `playwright.config.ts` wires it to the dev server.
 */
type PortModule = {
  mockedServerPort?: (worktreePath: string) => number;
  mockedServerSettings?: (
    worktreePath: string,
    env: Record<string, string | undefined>,
  ) => { baseURL: string; reuseExistingServer?: boolean };
};

async function loadPortModule(): Promise<PortModule> {
  // A plain specifier would stop the whole file from loading while the module is missing, and
  // every test here then fails on the import instead of on the behaviour it describes.
  const specifier = "../../e2e/mockedServerPort";
  const module = await import(/* @vite-ignore */ specifier).catch(() => ({}));
  return module as PortModule;
}

const TASK_A = "D:/TuongHiuKin/Project/AuditNode-tasks/AuditNode-041/AuditNode.Frontend";
const TASK_B = "D:/TuongHiuKin/Project/AuditNode-tasks/AuditNode-042/AuditNode.Frontend";
const PLAIN_CHECKOUT = "D:/work/AuditNode.Frontend";

/**
 * Reads what Playwright reads: the config is a TypeScript module whose own `import.meta.url` is
 * only a file URL under plain node, so it is evaluated in a node process started from this
 * worktree. The child runs without the settings that point a run at a stack and without a slot
 * file, so the answer is about this contract and not about a stack that happens to be up.
 */
function loadPlaywrightConfig(): { baseURL: string; reuseExistingServer?: boolean } {
  const configUrl = pathToFileURL(path.resolve(process.cwd(), "playwright.config.ts")).href;
  const script = [
    `const config = (await import(${JSON.stringify(configUrl)})).default;`,
    "const server = Array.isArray(config.webServer) ? config.webServer[0] : config.webServer;",
    "process.stdout.write(JSON.stringify({",
    "  baseURL: String(config.use?.baseURL ?? ''),",
    "  reuseExistingServer: server?.reuseExistingServer,",
    "}));",
  ].join("\n");

  const env: Record<string, string | undefined> = { ...process.env, E2E_IGNORE_SLOT: "1" };
  for (const name of ["E2E_FRONTEND_URL", "E2E_EXTERNAL_STACK", "E2E_SKIP_WEBSERVER"]) delete env[name];

  const printed = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: process.cwd(),
    encoding: "utf8",
    env,
  });
  return JSON.parse(printed) as { baseURL: string; reuseExistingServer?: boolean };
}

describe("mocked Playwright project: its own server per task folder", () => {
  it("derives a port from the task folder", async () => {
    const { mockedServerPort } = await loadPortModule();

    expect(typeof mockedServerPort, "e2e/mockedServerPort.ts exports mockedServerPort(worktreePath)").toBe("function");
    expect(mockedServerPort?.(TASK_A)).toBeTypeOf("number");
  });

  it("never hands out 5173 inside a task folder and gives two folders different ports", async () => {
    const { mockedServerPort } = await loadPortModule();
    if (typeof mockedServerPort !== "function") {
      throw new Error("mockedServerPort is not exported yet");
    }

    const portA = mockedServerPort(TASK_A);
    const portB = mockedServerPort(TASK_B);

    expect(portA, "task folder A").toBeGreaterThanOrEqual(1024);
    expect(portA, "task folder A").toBeLessThanOrEqual(65535);
    expect(portA, "task folder A must not take the shared 5173").not.toBe(5173);
    expect(portB, "task folder B must not take the shared 5173").not.toBe(5173);
    expect(portB, "two task folders must not share a port").not.toBe(portA);
    expect(mockedServerPort(TASK_A), "the same folder answers the same port").toBe(portA);
  });

  it("keeps the default port for a checkout that is not a task folder", async () => {
    const { mockedServerPort } = await loadPortModule();
    if (typeof mockedServerPort !== "function") {
      throw new Error("mockedServerPort is not exported yet");
    }

    expect(mockedServerPort(PLAIN_CHECKOUT)).toBe(5173);
    expect(mockedServerPort("C:\\work\\AuditNode.Frontend")).toBe(5173);
  });

  it("wires the dev server of playwright.config.ts to that port without reusing a server", async () => {
    const { mockedServerPort } = await loadPortModule();
    if (typeof mockedServerPort !== "function") {
      throw new Error("mockedServerPort is not exported yet");
    }

    const expected = mockedServerPort(process.cwd());
    const loaded = loadPlaywrightConfig();
    expect(new URL(loaded.baseURL).port, `baseURL ${loaded.baseURL}`).toBe(String(expected));
    expect(loaded.reuseExistingServer, "reuseExistingServer").toBe(false);
  });

  it("gives a task folder its own base URL and never reuses a running server", async () => {
    const { mockedServerPort, mockedServerSettings } = await loadPortModule();
    if (typeof mockedServerPort !== "function" || typeof mockedServerSettings !== "function") {
      throw new Error("mockedServerSettings(worktreePath, env) is not exported yet");
    }

    const port = mockedServerPort(TASK_A);
    expect(port, "a task folder's port").not.toBe(5173);

    const settings = mockedServerSettings(TASK_A, {});
    expect(new URL(settings.baseURL).port, `baseURL ${settings.baseURL}`).toBe(String(port));
    expect(settings.reuseExistingServer, "reuseExistingServer").toBe(false);
  });
});
