// @vitest-environment node
/**
 * FE-253 - tests for the project scan command `scripts/project-scan/index.mjs`.
 *
 * Contract pinned by this file (the implementation must satisfy it):
 *
 * - Command: `node scripts/project-scan/index.mjs [--url <base>] [--project <name>] [--host-ip <ip>] [--dry-run]`
 * - The module exports `main(argv, deps)` which resolves to the process exit code (0 on success,
 *   non-zero on failure) and never throws for an expected failure.
 *   `argv` is the argument list without `node` and the script path.
 *   `deps` (all optional, production defaults in brackets):
 *     cwd     project folder [process.cwd()]
 *     env     environment map [process.env]; `AUDITNODE_TOKEN` supplies a bearer token
 *     docker  (args) => { status, stdout, stderr } | Promise of it [spawns `docker`]
 *     fetch   fetch implementation [globalThis.fetch]
 *     stdin   readable stream with the interactive answers [process.stdin]
 *     stdout  { write(text) } sink [process.stdout]
 *     stderr  { write(text) } sink [process.stderr]
 * - Docker is read with `docker compose [-p <project>] ps --format json` and
 *   `docker compose [-p <project>] config --format json`. Recorded outputs are in ./__fixtures__/.
 * - API (JSON over HTTP, bearer token in `Authorization`):
 *     POST <url>/api/v1/auth/login { username, password } -> { accessToken, expiresIn }
 *     POST <url>/api/v1/inventory/scan/preview -> scan answer
 *     POST <url>/api/v1/inventory/scan -> scan answer (409 conflict carries the answer under `scan`)
 * - `auditnode.scan.json` in the project folder:
 *     { "services": [{ "name", "ports": [{ "number", "protocol" }], "dependsOn": [{ "service", "port" }] }],
 *       "dependencies": [{ "from", "to", "port" }] }
 *   `services` adds parts that do not run in Docker; `dependencies`, when present, replaces the
 *   dependency list detected from Compose `depends_on`.
 * - Table columns: Part, Address, Port, State, Monitored (yes/no); states new/unchanged/conflict/missing.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const PREVIEW_PATH = "/api/v1/inventory/scan/preview";
const SCAN_PATH = "/api/v1/inventory/scan";
const LOGIN_PATH = "/api/v1/auth/login";

const tempDirs = [];
let cli = {};

beforeAll(async () => {
  // A missing module must not abort this file: every test fails on its own "exports main" line.
  cli = await import(/* @vite-ignore */ pathToFileURL(cliPath).href).catch(() => ({}));
});

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = "project-scan-") {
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

function recordedDocker(options = {}) {
  const calls = [];
  const docker = (args) => {
    const argv = Array.isArray(args) ? args.map(String) : [String(args)];
    calls.push(argv);
    if (options.override) {
      const answer = options.override(argv);
      if (answer) return answer;
    }
    const command = argv.includes("ps") ? "ps" : argv.includes("config") ? "config" : "";
    if (command === "ps") return { status: 0, stdout: options.ps ?? PS_RECORDING, stderr: "" };
    if (command === "config") return { status: 0, stdout: options.config ?? CONFIG_RECORDING, stderr: "" };
    return { status: 1, stdout: "", stderr: `unexpected docker invocation: ${argv.join(" ")}` };
  };
  return { docker, calls };
}

function jsonResponse(status, body) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function readBody(init) {
  const { body } = init;
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return body ? JSON.parse(body) : undefined;
  if (body instanceof Uint8Array) return JSON.parse(Buffer.from(body).toString("utf8"));
  return body;
}

function createFakeApi(handlers = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const isRequest = typeof Request !== "undefined" && input instanceof Request;
    const url = new URL(isRequest ? input.url : String(input));
    const pathname = url.pathname.replace(/\/{2,}/g, "/");
    const method = String(isRequest ? input.method : init.method ?? "GET").toUpperCase();
    const headers = new Headers(isRequest ? input.headers : init.headers ?? {});
    let body;
    if (isRequest) {
      const text = await input.clone().text();
      body = text ? JSON.parse(text) : undefined;
    } else {
      body = readBody(init);
    }
    const call = { url: url.href, pathname, method, headers, body };
    calls.push(call);
    const handler = handlers[`${method} ${pathname}`];
    if (!handler) {
      return jsonResponse(404, { title: `no fake handler for ${method} ${pathname}` });
    }
    const result = await handler(call);
    if (result instanceof Response) return result;
    return jsonResponse(result.status ?? 200, result.body);
  };
  return { fetch: fetchImpl, calls };
}

function forbiddenApi() {
  const calls = [];
  return {
    calls,
    fetch: async (input) => {
      calls.push(String(input));
      throw new Error("the API must not be called");
    },
  };
}

function previewAnswer(overrides = {}) {
  return {
    canApply: true,
    servers: [{ hostname: "dev-machine", ipAddress: "10.0.0.5", state: "new" }],
    applications: [
      { appCode: "SHOP-WEB", appName: "web", state: "new" },
      { appCode: "SHOP-API", appName: "api", state: "unchanged" },
      { appCode: "SHOP-METRICS", appName: "metrics", state: "new" },
    ],
    ports: [
      {
        portMappingId: null,
        appCode: "SHOP-WEB",
        ipAddress: "10.0.0.5",
        number: 18080,
        protocol: "tcp",
        state: "new",
        probeEnabled: true,
        probeAllowed: true,
      },
      {
        portMappingId: "11111111-1111-1111-1111-111111111111",
        appCode: "SHOP-WEB",
        ipAddress: "10.0.0.5",
        number: 18443,
        protocol: "tcp",
        state: "unchanged",
        probeEnabled: false,
        probeAllowed: true,
      },
      {
        portMappingId: null,
        appCode: "SHOP-API",
        ipAddress: "10.0.0.5",
        number: 19000,
        protocol: "tcp",
        state: "new",
        probeEnabled: true,
        probeAllowed: true,
      },
      {
        portMappingId: null,
        appCode: "SHOP-METRICS",
        ipAddress: "10.0.0.5",
        number: 19093,
        protocol: "tcp",
        state: "new",
        probeEnabled: true,
        probeAllowed: true,
      },
    ],
    dependencies: [{ sourceAppCode: "SHOP-WEB", destAppCode: "SHOP-API", port: 19000, state: "new" }],
    missing: [{ appCode: "SHOP-OLD", ipAddress: "10.0.0.5", number: 8081 }],
    ...overrides,
  };
}

function defaultHandlers(overrides = {}) {
  return {
    [`POST ${LOGIN_PATH}`]: () => ({ status: 200, body: { accessToken: "login-token-1", expiresIn: 900 } }),
    [`POST ${PREVIEW_PATH}`]: () => ({ status: 200, body: previewAnswer() }),
    [`POST ${SCAN_PATH}`]: () => ({ status: 200, body: previewAnswer() }),
    ...overrides,
  };
}

const DEFAULT_ENV = { AUDITNODE_TOKEN: "scan-test-token", PATH: process.env.PATH ?? "" };

async function runScan(options = {}) {
  expect(typeof cli.main, "scripts/project-scan/index.mjs must export main(argv, deps)").toBe("function");
  const stdout = collector();
  const stderr = collector();
  const dockerFake = options.docker ?? recordedDocker();
  const apiFake = options.api ?? createFakeApi(options.handlers ?? defaultHandlers());
  const cwd = options.cwd ?? projectDir(options.scanConfig);
  const stdinLines = options.stdinLines ?? [];
  const stdin = options.stdin ?? Readable.from(stdinLines.map((line) => `${line}\n`));
  const args = options.args ?? ["--url", SCAN_URL, "--project", "shop", "--host-ip", "10.0.0.5"];
  const code = await cli.main(args, {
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
    docker: dockerFake,
    api: apiFake,
    dockerCalls: dockerFake.calls,
    apiCalls: apiFake.calls,
  };
}

describe("project scan command", () => {
  it("lists each Docker service with its published ports and marks a service without published ports as internal", async () => {
    const run = await runScan({
      args: ["--url", SCAN_URL, "--project", "shop", "--host-ip", "10.0.0.5", "--dry-run"],
      env: { PATH: process.env.PATH ?? "" },
      api: forbiddenApi(),
    });

    expect(run.code).toBe(0);
    expect(run.apiCalls).toHaveLength(0);

    const lines = run.out.split(/\r?\n/);
    const header = lines.find(
      (line) => /part/i.test(line) && /address/i.test(line) && /port/i.test(line) && /monitored/i.test(line),
    );
    expect(header, "a table header with part, address, port and monitored columns").toBeTruthy();
    expect(run.out).toContain("10.0.0.5");

    for (const expected of ["web", "18080", "18443", "api", "19000", "metrics", "19093", "db"]) {
      expect(run.out, `output lists ${expected}`).toContain(expected);
    }

    const dbLine = lines.find((line) => /\bdb\b/.test(line));
    expect(dbLine, "a row for the service without a published port").toBeTruthy();
    expect(dbLine).toMatch(/internal/i);

    expect(run.out, "container ports are not used").not.toMatch(/\b8080\b/);
    expect(run.out, "container ports are not used").not.toMatch(/\b8443\b/);
    expect(run.out, "container ports are not used").not.toMatch(/\b9090\b/);
  });

  it("prints the preview state and whether each port is monitored", async () => {
    const run = await runScan({ stdinLines: ["n"] });
    expect(run.code).toBe(0);

    const lines = run.out.split(/\r?\n/);
    const rowFor = (number) => lines.find((line) => new RegExp(`\\b${number}\\b`).test(line));

    const newRow = rowFor(18080);
    expect(newRow, "a row for port 18080").toBeTruthy();
    expect(newRow).toMatch(/\bnew\b/i);
    expect(newRow).toMatch(/\byes\b/i);

    const unchangedRow = rowFor(18443);
    expect(unchangedRow, "a row for port 18443").toBeTruthy();
    expect(unchangedRow).toMatch(/\bunchanged\b/i);
    expect(unchangedRow).toMatch(/\bno\b/i);

    const missingRow = rowFor(8081);
    expect(missingRow, "a row for missing port 8081").toBeTruthy();
    expect(missingRow).toMatch(/\bmissing\b/i);
    expect(missingRow).toContain("SHOP-OLD");
  });

  it("sends published ports, server address and dependencies to the preview route", async () => {
    const run = await runScan({ stdinLines: ["n"] });
    expect(run.code).toBe(0);

    const preview = run.apiCalls.find((call) => call.pathname === PREVIEW_PATH);
    expect(preview, "a preview request").toBeTruthy();
    expect(preview.method).toBe("POST");
    expect(preview.headers.get("authorization")).toBe("Bearer scan-test-token");
    expect(preview.body.project).toBe("shop");
    expect(preview.body.server?.ipAddress).toBe("10.0.0.5");

    const services = Object.fromEntries(preview.body.services.map((service) => [service.name, service]));
    expect(Object.keys(services).sort()).toEqual(["api", "metrics", "web"]);

    const pairs = (service) =>
      service.ports
        .map((port) => [port.number, port.protocol])
        .sort((a, b) => a[0] - b[0]);
    expect(pairs(services.web)).toEqual([
      [18080, "tcp"],
      [18443, "tcp"],
    ]);
    expect(pairs(services.api)).toEqual([[19000, "tcp"]]);
    expect(pairs(services.metrics)).toEqual([[19093, "tcp"]]);

    const allNumbers = preview.body.services.flatMap((service) => service.ports.map((port) => port.number));
    expect(allNumbers, "IPv4 and IPv6 entries of one published port are one port").toHaveLength(4);
    expect(allNumbers).not.toContain(8080);
    expect(allNumbers).not.toContain(8443);
    expect(allNumbers).not.toContain(9090);

    const dependsOn = (service) =>
      (service.dependsOn ?? []).map((entry) => ({ service: entry.service, port: entry.port }));
    expect(dependsOn(services.web)).toEqual([{ service: "api", port: 19000 }]);
    expect(dependsOn(services.api)).toEqual([]);
    expect(dependsOn(services.metrics)).toEqual([]);

    expect(run.apiCalls.some((call) => call.pathname === SCAN_PATH)).toBe(false);
  });

  it("adds parts from auditnode.scan.json and applies its dependency corrections", async () => {
    const scanConfig = {
      services: [
        {
          name: "worker",
          ports: [{ number: 5050, protocol: "tcp" }],
          dependsOn: [{ service: "api", port: 19000 }],
        },
      ],
      dependencies: [{ from: "web", to: "api", port: 19001 }],
    };
    const answer = previewAnswer({
      applications: [...previewAnswer().applications, { appCode: "SHOP-WORKER", appName: "worker", state: "new" }],
      ports: [
        ...previewAnswer().ports,
        {
          portMappingId: null,
          appCode: "SHOP-WORKER",
          ipAddress: "10.0.0.5",
          number: 5050,
          protocol: "tcp",
          state: "new",
          probeEnabled: true,
          probeAllowed: true,
        },
      ],
    });

    const run = await runScan({
      scanConfig,
      stdinLines: ["n"],
      handlers: defaultHandlers({ [`POST ${PREVIEW_PATH}`]: () => ({ status: 200, body: answer }) }),
    });
    expect(run.code).toBe(0);

    const preview = run.apiCalls.find((call) => call.pathname === PREVIEW_PATH);
    expect(preview).toBeTruthy();
    const services = Object.fromEntries(preview.body.services.map((service) => [service.name, service]));
    expect(Object.keys(services).sort()).toEqual(["api", "metrics", "web", "worker"]);

    expect((services.worker.ports ?? []).map((port) => ({ number: port.number, protocol: port.protocol }))).toEqual([
      { number: 5050, protocol: "tcp" },
    ]);
    expect((services.worker.dependsOn ?? []).map((d) => ({ service: d.service, port: d.port }))).toEqual([
      { service: "api", port: 19000 },
    ]);
    expect((services.web.dependsOn ?? []).map((d) => ({ service: d.service, port: d.port }))).toEqual([
      { service: "api", port: 19001 },
    ]);
    expect(run.out).toContain("5050");
  });

  it("runs --dry-run without credentials and calls no API", async () => {
    const run = await runScan({
      args: ["--url", SCAN_URL, "--project", "shop", "--host-ip", "10.0.0.5", "--dry-run"],
      env: { PATH: process.env.PATH ?? "" },
      api: forbiddenApi(),
    });

    expect(run.code).toBe(0);
    expect(run.apiCalls).toHaveLength(0);
    expect(run.out).not.toMatch(/\busername\b/i);
    expect(run.out).not.toMatch(/\bpassword\b/i);
    expect(run.out).toContain("18080");
    expect(run.out).toMatch(/internal/i);
  });

  it("sends no apply request when the user answers n", async () => {
    const run = await runScan({ stdinLines: ["n"] });
    expect(run.code).toBe(0);
    expect(run.apiCalls.map((call) => `${call.method} ${call.pathname}`)).toEqual([`POST ${PREVIEW_PATH}`]);
    expect(run.out).toMatch(/not\s+saved|not\s+been\s+saved|nothing\s+(was\s+)?saved|cancel|abort/i);
  });

  it("applies the previewed scan only after the user answers y", async () => {
    const run = await runScan({ stdinLines: ["y"] });
    expect(run.code).toBe(0);
    expect(run.apiCalls.map((call) => `${call.method} ${call.pathname}`)).toEqual([
      `POST ${PREVIEW_PATH}`,
      `POST ${SCAN_PATH}`,
    ]);
    const [preview, apply] = run.apiCalls;
    expect(apply.body).toEqual(preview.body);
    expect(apply.headers.get("authorization")).toBe("Bearer scan-test-token");
    expect(run.out).toMatch(/applied|saved|added/i);
  });

  it("exits with an error and saves nothing when the preview reports a conflict", async () => {
    const conflictMessage = "Port 18080 is already mapped to BILLING-WEB on 10.0.0.5";
    const answer = previewAnswer({
      canApply: false,
      ports: previewAnswer().ports.map((port) =>
        port.number === 18080 ? { ...port, state: "conflict", message: conflictMessage } : port,
      ),
    });

    const run = await runScan({
      stdinLines: ["y"],
      handlers: defaultHandlers({ [`POST ${PREVIEW_PATH}`]: () => ({ status: 200, body: answer }) }),
    });

    expect(run.code).not.toBe(0);
    expect(run.apiCalls.some((call) => call.pathname === SCAN_PATH)).toBe(false);
    expect(run.out).toMatch(/conflict/i);
    expect(run.out).toContain("BILLING-WEB");
  });

  it("reports a conflict returned by the apply route and exits non-zero", async () => {
    const conflictMessage = "Port 19000 is already mapped to BILLING-API on 10.0.0.5";
    const conflictAnswer = previewAnswer({
      canApply: false,
      ports: previewAnswer().ports.map((port) =>
        port.number === 19000 ? { ...port, state: "conflict", message: conflictMessage } : port,
      ),
    });

    const run = await runScan({
      stdinLines: ["y"],
      handlers: defaultHandlers({
        [`POST ${SCAN_PATH}`]: () => ({
          status: 409,
          body: { title: "Scan conflict", status: 409, scan: conflictAnswer },
        }),
      }),
    });

    expect(run.code).not.toBe(0);
    expect(run.out).toMatch(/conflict/i);
    expect(run.out).toContain("BILLING-API");
  });

  it("never prints compose secrets, tokens or raw Docker output", async () => {
    const secrets = ["S3cretComposeValue9f2a", "tok_compose_secret_4b7c1d", "DbComposeSecret77ab", "scan-test-token"];
    const run = await runScan({ stdinLines: ["y"] });

    expect(run.code).toBe(0);
    for (const secret of secrets) {
      expect(run.out, `output must not contain ${secret}`).not.toContain(secret);
    }
    const requestBodies = JSON.stringify(run.apiCalls.map((call) => call.body ?? null));
    for (const secret of secrets.slice(0, 3)) {
      expect(requestBodies, `request bodies must not contain ${secret}`).not.toContain(secret);
    }
    expect(run.out).not.toContain("docker-entrypoint.s");
    expect(run.out).not.toContain("com.docker.compose");
    expect(run.out).not.toContain("CreatedAt");
  });

  it("reports Docker not running clearly and never echoes the raw output", async () => {
    const secret = "S3cretComposeValue9f2a";
    const docker = recordedDocker({
      override: () => ({
        status: 1,
        stdout: "",
        stderr: `Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\nDATABASE_PASSWORD=${secret}\n`,
      }),
    });

    const run = await runScan({ docker, api: forbiddenApi() });

    expect(run.code).not.toBe(0);
    expect(run.apiCalls).toHaveLength(0);
    expect(run.out).toMatch(/docker/i);
    expect(run.out).toMatch(/daemon|not running|cannot connect/i);
    expect(run.out).not.toContain(secret);
  });

  it("fails clearly when the folder has no Compose project", async () => {
    const docker = recordedDocker({
      override: () => ({ status: 1, stdout: "", stderr: "no configuration file provided: not found\n" }),
    });

    const run = await runScan({ docker, api: forbiddenApi(), cwd: tempDir() });

    expect(run.code).not.toBe(0);
    expect(run.apiCalls).toHaveLength(0);
    expect(run.out).toMatch(/compose|configuration file/i);
  });

  it("fails clearly when the password is wrong and never calls the preview", async () => {
    const run = await runScan({
      env: { PATH: process.env.PATH ?? "" },
      stdinLines: ["alice", "wrong-password-1"],
      handlers: defaultHandlers({
        [`POST ${LOGIN_PATH}`]: () => ({ status: 401, body: { title: "Invalid username or password.", status: 401 } }),
      }),
    });

    expect(run.code).not.toBe(0);
    expect(run.apiCalls.map((call) => `${call.method} ${call.pathname}`)).toEqual([`POST ${LOGIN_PATH}`]);
    expect(run.apiCalls[0].body).toEqual({ username: "alice", password: "wrong-password-1" });
    expect(run.out).toMatch(/sign in|login|username|password|credentials/i);
    expect(run.out).not.toContain("wrong-password-1");
  });

  it("prompts for username and password, signs in and stores nothing", async () => {
    const project = projectDir();
    const home = tempDir("project-scan-home-");
    const run = await runScan({
      cwd: project,
      env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? "" },
      stdinLines: ["alice", "S3cret-Pass-1", "y"],
    });

    expect(run.code).toBe(0);
    const login = run.apiCalls.find((call) => call.pathname === LOGIN_PATH);
    expect(login, "a login request").toBeTruthy();
    expect(login.method).toBe("POST");
    expect(login.body).toEqual({ username: "alice", password: "S3cret-Pass-1" });
    expect(run.out).toMatch(/username/i);
    expect(run.out).toMatch(/password/i);
    expect(run.out).not.toContain("S3cret-Pass-1");

    const preview = run.apiCalls.find((call) => call.pathname === PREVIEW_PATH);
    expect(preview.headers.get("authorization")).toBe("Bearer login-token-1");
    expect(run.apiCalls.some((call) => call.pathname === SCAN_PATH)).toBe(true);
    expect(readdirSync(project)).toEqual([]);
    expect(readdirSync(home)).toEqual([]);
  });

  it("uses AUDITNODE_TOKEN without asking for credentials", async () => {
    const run = await runScan({ stdinLines: ["n"] });

    expect(run.code).toBe(0);
    expect(run.apiCalls.some((call) => call.pathname === LOGIN_PATH)).toBe(false);
    const preview = run.apiCalls.find((call) => call.pathname === PREVIEW_PATH);
    expect(preview.headers.get("authorization")).toBe("Bearer scan-test-token");
    expect(run.out).not.toMatch(/\busername\b/i);
    expect(run.out).not.toMatch(/\bpassword\b/i);
  });

  it("warns when a port is published on 127.0.0.1 only", async () => {
    const run = await runScan({ stdinLines: ["n"] });
    expect(run.code).toBe(0);
    const warning = run.out
      .split(/\r?\n/)
      .find((line) => /127\.0\.0\.1/.test(line) && /live status/i.test(line));
    expect(warning, "a warning naming 127.0.0.1 and live status").toBeTruthy();
    expect(warning).toMatch(/metrics|19093/);
  });

  it("warns when the API reports a port address outside the allowed ranges", async () => {
    const answer = previewAnswer({
      ports: previewAnswer().ports.map((port) =>
        port.number === 19000 ? { ...port, probeAllowed: false } : port,
      ),
    });
    const run = await runScan({
      stdinLines: ["n"],
      handlers: defaultHandlers({ [`POST ${PREVIEW_PATH}`]: () => ({ status: 200, body: answer }) }),
    });

    expect(run.code).toBe(0);
    const warning = run.out
      .split(/\r?\n/)
      .find(
        (line) =>
          /19000|SHOP-API/.test(line) && /allowed[\w\s]*ranges?/i.test(line) && /live status/i.test(line),
      );
    expect(warning, "a warning naming port 19000 and the allowed ranges").toBeTruthy();
  });

  it("runs as a Node command and exits non-zero outside a Compose project", () => {
    const dir = tempDir();
    const result = spawnSync(process.execPath, [cliPath, "--dry-run"], {
      cwd: dir,
      env: { ...process.env, AUDITNODE_TOKEN: "" },
      encoding: "utf8",
      timeout: 30_000,
    });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toMatch(/compose|docker/i);
    // The child starts Node and the real Docker CLI, which can take seconds on a cold runner.
  }, 40_000);
});
