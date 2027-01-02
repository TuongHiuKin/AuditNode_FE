// @vitest-environment node
/**
 * FE-253 - tests for the changes requested in the 2027-01-01 21:24 review.
 *
 * These live in a file of their own so the approved baseline (`index.test.mjs`) and the
 * previous review file (`review.test.mjs`) stay byte-identical. They cover the HTTP time
 * limit while the body is read, the entry point through a link, dependency corrections
 * in `auditnode.scan.json` and the certificate error message.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(here, "index.mjs");
const readmePath = path.join(here, "..", "..", "README.md");
const fixturesDir = path.join(here, "__fixtures__");
const PS_RECORDING = readFileSync(path.join(fixturesDir, "docker-compose-ps.jsonl"), "utf8");
const CONFIG_RECORDING = readFileSync(path.join(fixturesDir, "docker-compose-config.json"), "utf8");

const SCAN_URL = "http://scan.test";
const HTTPS_URL = "https://scan.test";
const PREVIEW_PATH = "/api/v1/inventory/scan/preview";
const SCAN_PATH = "/api/v1/inventory/scan";
const LOGIN_PATH = "/api/v1/auth/login";
const DEFAULT_ARGS = ["--url", SCAN_URL, "--project", "shop", "--host-ip", "10.0.0.5"];
const HTTPS_ARGS = ["--url", HTTPS_URL, "--project", "shop", "--host-ip", "10.0.0.5"];
const DEFAULT_ENV = { AUDITNODE_TOKEN: "scan-test-token", PATH: process.env.PATH ?? "" };

const CONTROL = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(8)}${String.fromCharCode(11)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`,
);

const tempDirs = [];
let cli = {};

beforeAll(async () => {
  cli = await import(/* @vite-ignore */ pathToFileURL(cliPath).href).catch(() => ({}));
});

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = "project-scan-pass2-") {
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

function createFakeApi(handlers = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const pathname = url.pathname.replace(/\/{2,}/g, "/");
    const method = String(init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers ?? {});
    let body;
    if (typeof init.body === "string" && init.body.length > 0) body = JSON.parse(init.body);
    const call = { url: url.href, pathname, method, headers, body, init };
    calls.push(call);
    const handler = handlers[`${method} ${pathname}`];
    if (!handler) return jsonResponse(404, { title: `no fake handler for ${method} ${pathname}` });
    const result = await handler(call);
    return jsonResponse(result.status ?? 200, result.body);
  };
  return { fetch: fetchImpl, calls };
}

function previewAnswer(overrides = {}) {
  return {
    canApply: true,
    servers: [{ hostname: "dev-machine", ipAddress: "10.0.0.5", state: "new" }],
    applications: [],
    ports: [],
    dependencies: [],
    missing: [],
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

async function runReview(options = {}) {
  expect(typeof cli.main, "scripts/project-scan/index.mjs must export main(argv, deps)").toBe("function");
  const stdout = collector();
  const stderr = collector();
  const dockerFake = options.docker ?? recordedDocker({ ps: options.ps, config: options.config });
  const apiFake = options.api ?? createFakeApi(options.handlers ?? defaultHandlers());
  const cwd = options.cwd ?? projectDir(options.scanConfig);
  const stdin = options.stdin ?? Readable.from((options.stdinLines ?? []).map((line) => `${line}\n`));
  const code = await cli.main(options.args ?? DEFAULT_ARGS, {
    cwd,
    env: options.env ?? DEFAULT_ENV,
    docker: dockerFake.docker,
    fetch: apiFake.fetch,
    stdin,
    stdout,
    stderr,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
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
  expect(run.stderr).not.toMatch(CONTROL);
  return lines[0];
}

function previewOf(run) {
  return run.apiCalls.find((call) => call.pathname === PREVIEW_PATH);
}

function parsesConfig() {
  return JSON.parse(CONFIG_RECORDING);
}

async function withDeadline(promise, ms, label) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the command did not return within ${ms} ms: ${label}`)), ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

describe("review 2 point 1: the time limit covers the answer body", () => {
  function stalledBodyApi() {
    const calls = [];
    const fetchImpl = async (input, init = {}) => {
      const url = new URL(String(input));
      const call = { url: url.href, pathname: url.pathname, init };
      calls.push(call);
      return {
        status: 200,
        text: () =>
          new Promise((resolve, reject) => {
            const signal = init.signal;
            if (!signal) {
              reject(new Error("no signal was passed"));
              return;
            }
            const abort = () => reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }));
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort);
          }),
      };
    };
    return { fetch: fetchImpl, calls };
  }

  it("times out and reports the time-out line when headers arrive but the body stops", async () => {
    const run = await withDeadline(
      runReview({ args: HTTPS_ARGS, stdinLines: ["n"], timeoutMs: 60, api: stalledBodyApi() }),
      1500,
      "a request whose answer body never arrives",
    );
    expect(run.code).not.toBe(0);
    const line = onlyErrorLine(run);
    expect(line).toMatch(/timed out/i);
    expect(line).toContain(HTTPS_URL);
    expect(run.apiCalls.map((call) => call.pathname)).toEqual([PREVIEW_PATH]);
  });
});

describe("review 2 point 2: the entry point through a link", () => {
  it("runs when started through a directory link (symbolic link or Windows junction)", () => {
    const dir = tempDir("project-scan-link-");
    const linkDir = path.join(dir, "linked-scan");
    symlinkSync(here, linkDir, process.platform === "win32" ? "junction" : "dir");
    let result;
    try {
      const linkEntry = path.join(linkDir, "index.mjs");
      result = spawnSync(process.execPath, [linkEntry, "--help"], { encoding: "utf8", timeout: 30_000 });
    } finally {
      try {
        if (process.platform === "win32") rmdirSync(linkDir);
        else unlinkSync(linkDir);
      } catch {
        /* the temp folder is removed in afterAll */
      }
    }
    expect(result.error).toBeUndefined();
    expect(result.status, `stderr: ${result.stderr}`).toBe(0);
    expect(result.stdout).toContain("Usage:");
  }, 40_000);
});

describe("review 2 point 3: dependency corrections in auditnode.scan.json", () => {
  it("applies dependencies to a part added in services", async () => {
    const scanConfig = {
      services: [{ name: "worker", ports: [{ number: 5050, protocol: "tcp" }] }],
      dependencies: [{ from: "worker", to: "api", port: 19000 }],
    };
    const run = await runReview({ stdinLines: ["n"], scanConfig });
    expect(run.code).toBe(0);
    const preview = previewOf(run);
    expect(preview, "a preview request").toBeTruthy();
    const services = Object.fromEntries(preview.body.services.map((service) => [service.name, service]));
    expect(services.worker.dependsOn).toEqual([{ service: "api", port: 19000 }]);
    expect(services.web.dependsOn).toEqual([]);
  });

  it("matches from and to names without regard to case and sends the part name from the scan", async () => {
    const scanConfig = {
      services: [{ name: "worker", ports: [{ number: 5050, protocol: "tcp" }] }],
      dependencies: [
        { from: "WORKER", to: "API", port: 19000 },
        { from: "Web", to: "Api", port: 19001 },
      ],
    };
    const run = await runReview({ stdinLines: ["n"], scanConfig });
    expect(run.code).toBe(0);
    const preview = previewOf(run);
    expect(preview, "a preview request").toBeTruthy();
    const services = Object.fromEntries(preview.body.services.map((service) => [service.name, service]));
    expect(services.worker.dependsOn).toEqual([{ service: "api", port: 19000 }]);
    expect(services.web.dependsOn).toEqual([{ service: "api", port: 19001 }]);
  });

  it("stops with the field name before any API call when a dependency names an unknown part", async () => {
    const fromRun = await runReview({
      stdinLines: ["n"],
      scanConfig: {
        dependencies: [
          { from: "web", to: "api", port: 19001 },
          { from: "ghost", to: "api", port: 19000 },
        ],
      },
    });
    expect(fromRun.code).not.toBe(0);
    expect(fromRun.apiCalls).toHaveLength(0);
    expect(onlyErrorLine(fromRun)).toContain("dependencies[1].from");

    const toRun = await runReview({
      stdinLines: ["n"],
      scanConfig: {
        dependencies: [
          { from: "web", to: "api", port: 19001 },
          { from: "web", to: "nowhere", port: 19000 },
        ],
      },
    });
    expect(toRun.code).not.toBe(0);
    expect(toRun.apiCalls).toHaveLength(0);
    expect(onlyErrorLine(toRun)).toContain("dependencies[1].to");
  });

  it("says in a line when a part without a published port has dependencies that are not sent", async () => {
    const config = parsesConfig();
    config.services.db.depends_on = { api: { condition: "service_started", required: true } };
    const composeRun = await runReview({ stdinLines: ["n"], config: JSON.stringify(config) });
    expect(composeRun.code).toBe(0);
    const composeNote = composeRun.out
      .split(/\r?\n/)
      .find((line) => /\bdb\b/.test(line) && /not sent/i.test(line) && /published port/i.test(line));
    expect(composeNote, `a line about db's dependencies, got:\n${composeRun.stderr}`).toBeTruthy();

    const configRun = await runReview({
      stdinLines: ["n"],
      scanConfig: { dependencies: [{ from: "db", to: "api", port: 19000 }] },
    });
    expect(configRun.code).toBe(0);
    const configNote = configRun.out
      .split(/\r?\n/)
      .find((line) => /\bdb\b/.test(line) && /not sent/i.test(line) && /published port/i.test(line));
    expect(configNote, `a line about db's dependencies, got:\n${configRun.stderr}`).toBeTruthy();
  });
});

describe("review 2 point 4: a certificate Node does not trust", () => {
  const CERT_CODES = [
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  ];

  it("names a certificate problem and the way out instead of 'Cannot reach'", async () => {
    for (const code of CERT_CODES) {
      const api = {
        calls: [],
        fetch: async () => {
          throw Object.assign(new TypeError("fetch failed"), {
            cause: Object.assign(new Error("certificate problem"), { code }),
          });
        },
      };
      const run = await runReview({ args: HTTPS_ARGS, stdinLines: ["n"], api });
      expect(run.code, code).not.toBe(0);
      const line = onlyErrorLine(run);
      expect(line, code).toMatch(/certificate/i);
      expect(line, code).toContain(code);
      expect(line, code).toMatch(/NODE_EXTRA_CA_CERTS|--use-system-ca/);
      expect(line, code).toContain(HTTPS_URL);
      expect(line, code).not.toMatch(/cannot reach/i);
      expect(run.apiCalls, code).toHaveLength(0);
    }
  });

  it("documents the certificate workaround in the README", () => {
    const readme = readFileSync(readmePath, "utf8");
    expect(readme).toContain("NODE_EXTRA_CA_CERTS");
    expect(readme).toMatch(/--use-system-ca/);
  });
});
