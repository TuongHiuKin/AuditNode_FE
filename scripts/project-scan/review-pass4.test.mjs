// @vitest-environment node
/**
 * FE-253 - tests for the changes requested in the 2027-01-01 23:43 review.
 *
 * These live in a file of their own so the approved tests (`index.test.mjs`, `review.test.mjs`,
 * `review-pass2.test.mjs` and `review-pass3.test.mjs`) stay byte-identical. They cover two
 * message points: a missing file name keeps its own upper/lower case, and the missing Compose
 * file message explains `--project` when that flag was passed.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(here, "index.mjs");
const fixturesDir = path.join(here, "__fixtures__");
const PS_RECORDING = readFileSync(path.join(fixturesDir, "docker-compose-ps.jsonl"), "utf8");
const CONFIG_RECORDING = readFileSync(path.join(fixturesDir, "docker-compose-config.json"), "utf8");

const SCAN_URL = "http://scan.test";
const DEFAULT_ARGS = ["--url", SCAN_URL, "--project", "shop", "--host-ip", "10.0.0.5"];
const DEFAULT_ENV = { AUDITNODE_TOKEN: "scan-test-token", PATH: process.env.PATH ?? "" };

const tempDirs = [];
let cli = {};

beforeAll(async () => {
  cli = await import(/* @vite-ignore */ pathToFileURL(cliPath).href).catch(() => ({}));
});

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = "project-scan-pass4-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function projectDir(scanConfig) {
  const dir = tempDir();
  if (scanConfig !== undefined) {
    writeFileSync(path.join(dir, "auditnode.scan.json"), JSON.stringify(scanConfig, null, 2), "utf8");
  }
  return dir;
}

function collector() {
  const chunks = [];
  return {
    write(text) {
      chunks.push(String(text));
      return true;
    },
    get text() {
      return chunks.join("");
    },
  };
}

/** Fakes Docker so one compose step fails and the other answers the recorded output. */
function failingDocker({ command = "config", stdout = "", stderr = "", status = 1 } = {}) {
  const calls = [];
  const docker = (args) => {
    const argv = Array.isArray(args) ? args.map(String) : [String(args)];
    calls.push(argv);
    const which = argv.includes("config") ? "config" : argv.includes("ps") ? "ps" : "";
    if (which === command) return { status, stdout, stderr };
    if (which === "ps") return { status: 0, stdout: PS_RECORDING, stderr: "" };
    if (which === "config") return { status: 0, stdout: CONFIG_RECORDING, stderr: "" };
    return { status: 1, stdout: "", stderr: "unexpected docker invocation" };
  };
  return { docker, calls };
}

function createFakeApi(handlers = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const pathname = url.pathname.replace(/\/{2,}/g, "/");
    const method = String(init.method ?? "GET").toUpperCase();
    const call = { url: url.href, pathname, method, init };
    calls.push(call);
    const handler = handlers[`${method} ${pathname}`];
    if (!handler) {
      return new Response(JSON.stringify({ title: "unexpected API call" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }
    const result = await handler(call);
    return new Response(result.body === undefined ? null : JSON.stringify(result.body), {
      status: result.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch: fetchImpl, calls };
}

async function runReview(options = {}) {
  expect(typeof cli.main, "scripts/project-scan/index.mjs must export main(argv, deps)").toBe("function");
  const stdout = collector();
  const stderr = collector();
  const dockerFake = options.docker ?? failingDocker();
  const apiFake = options.api ?? createFakeApi();
  const cwd = options.cwd ?? projectDir(options.scanConfig);
  const stdin = options.stdin ?? Readable.from((options.stdinLines ?? ["n"]).map((line) => `${line}\n`));
  const code = await cli.main(options.args ?? DEFAULT_ARGS, {
    cwd,
    env: options.env ?? DEFAULT_ENV,
    docker: dockerFake.docker,
    fetch: apiFake.fetch,
    stdin,
    stdout,
    stderr,
  });
  return {
    code,
    cwd,
    stdout: stdout.text,
    stderr: stderr.text,
    out: `${stdout.text}${stderr.text}`,
    dockerCalls: dockerFake.calls,
    apiCalls: apiFake.calls ?? [],
  };
}

function errorLines(run) {
  return run.stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function onlyErrorLine(run) {
  const lines = errorLines(run).filter((line) => line.startsWith("Error:"));
  expect(lines, `expected exactly one error line, got: ${run.stderr}`).toHaveLength(1);
  return lines[0];
}

describe("review 4 point 1: a missing file name keeps its own case", () => {
  const MIXED_CASE_CASES = [
    {
      label: "an env file with upper-case letters on Windows",
      stderr:
        "env file C:\\Users\\me\\shop\\App.Env not found: GetFileAttributesEx C:\\Users\\me\\shop\\App.Env: The system cannot find the file specified.\r\n",
      name: "App.Env",
      hidden: ["C:\\Users\\me\\shop", "GetFileAttributesEx", "app.env"],
    },
    {
      label: "an env file with upper-case letters on Linux",
      stderr: "env file /home/me/shop/Config.Env not found: stat /home/me/shop/Config.Env: no such file or directory\n",
      name: "Config.Env",
      hidden: ["/home/me/shop", "config.env"],
    },
    {
      label: "an opened file with upper-case letters",
      stderr: "open /srv/shop/Secrets/KeyStore.pem: no such file or directory\n",
      name: "KeyStore.pem",
      hidden: ["/srv/shop/Secrets", "keystore.pem"],
    },
    {
      label: "a stat-checked file with upper-case letters",
      stderr: "stat C:\\srv\\shop\\Certs\\Server.Cert: no such file or directory\n",
      name: "Server.Cert",
      hidden: ["C:\\srv\\shop\\Certs", "server.cert"],
    },
  ];

  it("answers with the file name in its own case for each missing-file message", async () => {
    for (const item of MIXED_CASE_CASES) {
      const docker = failingDocker({ command: "config", stderr: item.stderr });
      const run = await runReview({ docker });
      expect(run.code, item.label).not.toBe(0);
      expect(run.apiCalls, item.label).toHaveLength(0);
      const line = onlyErrorLine(run);
      expect(line, item.label).toBe(
        `Error: Docker Compose needs the file ${item.name}, which was not found in this project.`,
      );
      for (const hidden of item.hidden) {
        expect(run.out, `${item.label} must not print ${JSON.stringify(hidden)}`).not.toContain(hidden);
      }
    }
  });
});

describe("review 4 point 2: the missing Compose file message with --project", () => {
  it("adds the --project note when --project was given", async () => {
    const messages = [
      "no configuration file provided: not found\n",
      "open C:\\srv\\shop\\docker-compose.yml: The system cannot find the file specified.\r\n",
      "stat /srv/shop/compose.yaml: no such file or directory\n",
    ];
    for (const stderr of messages) {
      const run = await runReview({ docker: failingDocker({ command: "config", stderr }) });
      expect(run.code, stderr.trim()).not.toBe(0);
      expect(run.apiCalls, stderr.trim()).toHaveLength(0);
      expect(onlyErrorLine(run), stderr.trim()).toBe(
        `Error: No Docker Compose project was found in ${run.cwd}. Run the command in the folder that holds the Compose file. ` +
          "--project only picks the project name; the Compose file must still be in this folder.",
      );
    }
  });

  it("keeps the plain message when --project was not given", async () => {
    const args = ["--url", SCAN_URL, "--host-ip", "10.0.0.5"];
    const stderr = "no configuration file provided: not found\n";
    const run = await runReview({ docker: failingDocker({ command: "config", stderr }), args });
    expect(run.code).not.toBe(0);
    expect(run.apiCalls).toHaveLength(0);
    expect(onlyErrorLine(run)).toBe(
      `Error: No Docker Compose project was found in ${run.cwd}. Run the command in the folder that holds the Compose file.`,
    );
  });
});
