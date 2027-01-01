// @vitest-environment node
/**
 * FE-253 - tests for the changes requested in the 2027-01-01 23:20 review.
 *
 * These live in a file of their own so the approved tests (`index.test.mjs`, `review.test.mjs`
 * and `review-pass2.test.mjs`) stay byte-identical. They cover the two message improvements:
 * a Docker Compose failure that names the missing file, the hint for any other failure, and
 * the hint when no running containers were found.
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

function tempDir(prefix = "project-scan-pass3-") {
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

function noContainersDocker() {
  const calls = [];
  const docker = (args) => {
    const argv = Array.isArray(args) ? args.map(String) : [String(args)];
    calls.push(argv);
    if (argv.includes("ps")) return { status: 0, stdout: "", stderr: "" };
    if (argv.includes("config")) return { status: 0, stdout: CONFIG_RECORDING, stderr: "" };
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

describe("review 3 point 1: Docker Compose names the file it needs", () => {
  const MISSING_FILE_CASES = [
    {
      label: "an env file on Windows",
      stderr:
        "env file C:\\Users\\me\\shop\\.env not found: GetFileAttributesEx C:\\Users\\me\\shop\\.env: The system cannot find the file specified.\r\n",
      name: ".env",
      hidden: ["C:\\Users\\me\\shop", "GetFileAttributesEx", "The system cannot find"],
    },
    {
      label: "an env file on Linux",
      stderr: "env file /home/me/shop/.env not found: stat /home/me/shop/.env: no such file or directory\n",
      name: ".env",
      hidden: ["/home/me/shop", "stat"],
    },
    {
      label: "a file opened by Compose",
      stderr: "open /srv/shop/certs/server.pem: no such file or directory\n",
      name: "server.pem",
      hidden: ["/srv/shop/certs", "no such file"],
    },
    {
      label: "a file checked with stat",
      stderr: "stat C:\\srv\\shop\\secrets\\key.txt: no such file or directory\n",
      name: "key.txt",
      hidden: ["C:\\srv\\shop\\secrets", "no such file"],
    },
    {
      label: "a file checked with GetFileAttributesEx",
      stderr: "GetFileAttributesEx C:\\srv\\shop\\conf\\app.conf: The system cannot find the file specified.\n",
      name: "app.conf",
      hidden: ["C:\\srv\\shop\\conf", "The system cannot find"],
    },
  ];

  it("answers with the file name only for each missing-file message", async () => {
    for (const item of MISSING_FILE_CASES) {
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

  it("never prints the full path or other Docker output next to the missing file name", async () => {
    const stderr =
      "env file C:\\Users\\me\\shop\\.env not found: GetFileAttributesEx C:\\Users\\me\\shop\\.env: The system cannot find the file specified.\r\nSECRET_COMPOSE_TOKEN_7f3a\r\n";
    const run = await runReview({ docker: failingDocker({ command: "ps", stderr }) });
    expect(run.code).not.toBe(0);
    expect(run.apiCalls).toHaveLength(0);
    expect(onlyErrorLine(run)).toBe(
      "Error: Docker Compose needs the file .env, which was not found in this project.",
    );
    expect(run.out).not.toContain("C:\\Users\\me\\shop");
    expect(run.out).not.toContain("SECRET_COMPOSE_TOKEN_7f3a");
  });

  it("keeps the missing Compose file message", async () => {
    const messages = [
      "no configuration file provided: not found\n",
      "open C:\\srv\\shop\\docker-compose.yml: The system cannot find the file specified.\r\n",
      "stat /srv/shop/compose.yaml: no such file or directory\n",
    ];
    for (const stderr of messages) {
      const run = await runReview({ docker: failingDocker({ command: "config", stderr }) });
      expect(run.code, stderr.trim()).not.toBe(0);
      expect(run.apiCalls, stderr.trim()).toHaveLength(0);
      const line = onlyErrorLine(run);
      expect(line, stderr.trim()).toContain("No Docker Compose project was found in");
      expect(line, stderr.trim()).toContain(run.cwd);
      expect(line, stderr.trim()).not.toContain("Docker Compose needs the file");
    }
  });

  it("keeps the Docker not running check on Windows when the pipe is missing", async () => {
    const messages = [
      'error during connect: this error may indicate that the docker daemon is not running: Get "http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.51/_ping": open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.\r\n',
      "open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.\r\n",
      "open \\\\.\\pipe\\docker_engine: The system cannot find the file specified.\r\n",
    ];
    for (const stderr of messages) {
      const run = await runReview({ docker: failingDocker({ command: "ps", stderr }) });
      expect(run.code, stderr.trim()).not.toBe(0);
      expect(run.apiCalls, stderr.trim()).toHaveLength(0);
      expect(onlyErrorLine(run), stderr.trim()).toBe(
        "Error: Docker is not running or cannot be reached. Start Docker and try again.",
      );
    }
  });

  it("keeps the failure message and adds the docker compose config hint for any other failure", async () => {
    const stderr = "services.api.build must be a string\nSECRET_BUILD_VALUE_9d1c\n";
    const run = await runReview({ docker: failingDocker({ command: "config", status: 1, stderr }) });
    expect(run.code).not.toBe(0);
    expect(run.apiCalls).toHaveLength(0);
    expect(onlyErrorLine(run)).toBe(
      "Error: docker compose failed (exit code 1). Run docker compose config --quiet in this folder to see the reason.",
    );
    expect(run.out).not.toContain("services.api.build");
    expect(run.out).not.toContain("SECRET_BUILD_VALUE_9d1c");
  });
});

describe("review 3 point 2: the message when no running containers were found", () => {
  it("keeps the message and names docker compose ls and --project", async () => {
    const run = await runReview({ docker: noContainersDocker() });
    expect(run.code).not.toBe(0);
    expect(run.apiCalls).toHaveLength(0);
    expect(onlyErrorLine(run)).toBe(
      "Error: no running containers were found for this Compose project. Start it with docker compose up -d and try again. If the project runs under another name, docker compose ls shows it; pass it with --project <name>.",
    );
  });
});
