// @vitest-environment node
/**
 * FE-253 - extra tests for the review points of the approved FE-253 review (2027-01-01 16:00).
 *
 * These live in a file of their own so the approved baseline (`index.test.mjs`) stays
 * byte-identical. They cover the request fields, host address discovery, the probe rule,
 * dependency notes, `auditnode.scan.json` errors, the real-terminal password prompt, API
 * failures, the plain-http warning and the Docker argument list.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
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
const HTTPS_URL = "https://scan.test";
const PREVIEW_PATH = "/api/v1/inventory/scan/preview";
const SCAN_PATH = "/api/v1/inventory/scan";
const LOGIN_PATH = "/api/v1/auth/login";
const DEFAULT_ARGS = ["--url", SCAN_URL, "--project", "shop", "--host-ip", "10.0.0.5"];
const HTTPS_ARGS = ["--url", HTTPS_URL, "--project", "shop", "--host-ip", "10.0.0.5"];
const DEFAULT_ENV = { AUDITNODE_TOKEN: "scan-test-token", PATH: process.env.PATH ?? "" };
const NO_TOKEN_ENV = { PATH: process.env.PATH ?? "" };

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

function tempDir(prefix = "project-scan-review-") {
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

function psLine(service, publishers) {
  return JSON.stringify({
    Command: '"docker-entrypoint.s…"',
    CreatedAt: "2027-01-01 15:37:40 +0700 +07",
    ID: "abc123def456",
    Image: "node:24-alpine",
    Labels: `com.docker.compose.project=shop,com.docker.compose.service=${service}`,
    Name: `shop-${service}-1`,
    Networks: "bridge",
    Ports: "",
    Project: "shop",
    Publishers: publishers,
    State: "running",
    Status: "Up 1 second",
    Service: service,
  });
}

function publisher(url, published, protocol = "tcp") {
  return { URL: url, TargetPort: 8080, PublishedPort: published, Protocol: protocol };
}

function composeConfig(services) {
  return JSON.stringify({ name: "shop", services });
}

function parseConfig() {
  return JSON.parse(CONFIG_RECORDING);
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

async function runReview(options = {}) {
  expect(typeof cli.main, "scripts/project-scan/index.mjs must export main(argv, deps)").toBe("function");
  const stdout = collector();
  const stderr = collector();
  const dockerFake = options.docker ?? recordedDocker({ ps: options.ps, config: options.config, override: options.dockerOverride });
  const apiFake = options.api ?? createFakeApi(options.handlers ?? defaultHandlers());
  const cwd = options.cwd ?? projectDir(options.scanConfig);
  const stdin = options.stdin ?? Readable.from((options.stdinLines ?? []).map((line) => `${line}\n`));
  const args = options.args ?? DEFAULT_ARGS;
  const code = await cli.main(args, {
    cwd,
    env: options.env ?? DEFAULT_ENV,
    docker: dockerFake.docker,
    fetch: apiFake.fetch,
    stdin,
    stdout,
    stderr,
    ...(options.networkInterfaces === undefined ? {} : { networkInterfaces: () => options.networkInterfaces }),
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

function interfaceEntry(address, family = "IPv4", internal = false) {
  return { address, family, internal, netmask: "255.255.255.0", mac: "00:00:00:00:00:00", cidr: `${address}/24` };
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

async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

class FakeTerminal extends EventEmitter {
  constructor() {
    super();
    this.isTTY = true;
    this.modes = [];
  }

  setRawMode(value) {
    this.modes.push(value);
    return this;
  }

  setEncoding() {
    return this;
  }

  resume() {
    return this;
  }

  pause() {
    return this;
  }

  type(text) {
    this.emit("data", text);
  }
}

function previewOf(run) {
  return run.apiCalls.find((call) => call.pathname === PREVIEW_PATH);
}

function portsOf(service) {
  return (service.ports ?? []).map((port) => ({ number: port.number, protocol: port.protocol, probe: port.probe }));
}

describe("review point 1: required request fields and printed settings", () => {
  it("sends this machine's hostname with the default environment and owner team, printed before the question", async () => {
    const run = await runReview({ stdinLines: ["n"] });
    expect(run.code).toBe(0);
    const preview = previewOf(run);
    expect(preview.body.server.hostname).toBe(os.hostname());
    expect(preview.body.environment).toBe("Development");
    expect(preview.body.ownerTeam).toBe("Unassigned");

    const questionAt = run.out.search(/Apply this scan/i);
    expect(questionAt, "a confirmation question is printed").toBeGreaterThan(-1);
    for (const value of ["Development", "Unassigned", os.hostname()]) {
      const at = run.out.indexOf(value);
      expect(at, `output names ${value}`).toBeGreaterThan(-1);
      expect(at, `${value} is printed before the question`).toBeLessThan(questionAt);
    }
  });

  it("takes environment and ownerTeam from auditnode.scan.json", async () => {
    const run = await runReview({
      stdinLines: ["n"],
      scanConfig: { environment: "Production", ownerTeam: "Payments" },
    });
    expect(run.code).toBe(0);
    const preview = previewOf(run);
    expect(preview.body.environment).toBe("Production");
    expect(preview.body.ownerTeam).toBe("Payments");

    const questionAt = run.out.search(/Apply this scan/i);
    expect(questionAt).toBeGreaterThan(-1);
    expect(run.out.indexOf("Production")).toBeGreaterThan(-1);
    expect(run.out.indexOf("Production")).toBeLessThan(questionAt);
    expect(run.out.indexOf("Payments")).toBeGreaterThan(-1);
    expect(run.out.indexOf("Payments")).toBeLessThan(questionAt);
  });
});

describe("review point 2: host address discovery", () => {
  it("uses the only real IPv4 address when --host-ip is omitted", async () => {
    const run = await runReview({
      args: ["--url", SCAN_URL, "--project", "shop"],
      stdinLines: ["n"],
      networkInterfaces: {
        Ethernet: [interfaceEntry("192.168.1.50")],
        "vEthernet (WSL)": [interfaceEntry("172.20.0.1")],
        "Loopback Pseudo-Interface 1": [interfaceEntry("127.0.0.1", "IPv4", true)],
      },
    });
    expect(run.code).toBe(0);
    expect(previewOf(run).body.server.ipAddress).toBe("192.168.1.50");
    expect(run.out).toContain("192.168.1.50");
  });

  it("stops and names --host-ip when several real IPv4 addresses fit", async () => {
    const run = await runReview({
      args: ["--url", SCAN_URL, "--project", "shop"],
      stdinLines: ["n"],
      networkInterfaces: {
        Ethernet: [interfaceEntry("192.168.1.50")],
        "Wi-Fi": [interfaceEntry("10.0.0.7")],
      },
    });
    expect(run.code).not.toBe(0);
    expect(run.apiCalls).toHaveLength(0);
    expect(onlyErrorLine(run)).toMatch(/--host-ip/);
    expect(run.out).toContain("192.168.1.50");
    expect(run.out).toContain("10.0.0.7");
  });

  it("stops when only loopback or virtual adapters exist", async () => {
    const run = await runReview({
      args: ["--url", SCAN_URL, "--project", "shop"],
      stdinLines: ["n"],
      networkInterfaces: {
        "vEthernet (Default Switch)": [interfaceEntry("172.28.0.1")],
        Loopback: [interfaceEntry("127.0.0.1", "IPv4", true)],
      },
    });
    expect(run.code).not.toBe(0);
    expect(run.apiCalls).toHaveLength(0);
    expect(onlyErrorLine(run)).toMatch(/--host-ip/);
  });

  it("refuses an IPv6 --host-ip with a clear message", async () => {
    const run = await runReview({
      args: ["--url", SCAN_URL, "--project", "shop", "--host-ip", "2001:db8::1"],
      stdinLines: ["n"],
    });
    expect(run.code).not.toBe(0);
    expect(run.apiCalls).toHaveLength(0);
    expect(run.dockerCalls).toHaveLength(0);
    expect(run.out).toMatch(/IPv6/i);
    expect(run.out).toMatch(/--host-ip/);
  });

  it("refuses an invalid --host-ip", async () => {
    const run = await runReview({
      args: ["--url", SCAN_URL, "--project", "shop", "--host-ip", "10.0.0.999"],
      stdinLines: ["n"],
    });
    expect(run.code).not.toBe(0);
    expect(run.apiCalls).toHaveLength(0);
    expect(run.dockerCalls).toHaveLength(0);
    expect(run.out).toMatch(/IPv4/);
  });
});

describe("review point 3: the probe flag", () => {
  it("sends probe true only for TCP ports that are not bound to 127.0.0.1 only", async () => {
    const run = await runReview({ stdinLines: ["n"] });
    expect(run.code).toBe(0);
    const preview = previewOf(run);
    const services = Object.fromEntries(preview.body.services.map((service) => [service.name, service]));
    expect(portsOf(services.web)).toEqual([
      { number: 18080, protocol: "tcp", probe: true },
      { number: 18443, protocol: "tcp", probe: true },
    ]);
    expect(portsOf(services.api)).toEqual([{ number: 19000, protocol: "tcp", probe: true }]);
    expect(portsOf(services.metrics)).toEqual([{ number: 19093, protocol: "tcp", probe: false }]);
  });

  it("counts several containers and the IPv4 and IPv6 publishers of one port once", async () => {
    const ps = [
      psLine("web", [publisher("0.0.0.0", 18080), publisher("::", 18080)]),
      psLine("web", [publisher("0.0.0.0", 18080), publisher("::", 18080)]),
      psLine("api", [publisher("0.0.0.0", 19000), publisher("::", 19000)]),
      psLine("api", [publisher("0.0.0.0", 19000)]),
      psLine("metrics", [publisher("127.0.0.1", 19093)]),
      psLine("db", []),
    ].join("\n");
    const run = await runReview({ stdinLines: ["n"], ps });
    expect(run.code).toBe(0);
    const preview = previewOf(run);
    const services = Object.fromEntries(preview.body.services.map((service) => [service.name, service]));
    expect(portsOf(services.web)).toEqual([{ number: 18080, protocol: "tcp", probe: true }]);
    expect(portsOf(services.api)).toEqual([{ number: 19000, protocol: "tcp", probe: true }]);
    expect(portsOf(services.metrics)).toEqual([{ number: 19093, protocol: "tcp", probe: false }]);
    const allNumbers = preview.body.services.flatMap((service) => service.ports.map((port) => port.number));
    expect(allNumbers).toHaveLength(3);
  });

  it("never probes a UDP port", async () => {
    const ps = psLine("dns", [publisher("0.0.0.0", 15353, "udp"), publisher("::", 15353, "udp")]);
    const config = composeConfig({
      dns: { image: "node:24-alpine", ports: [{ target: 53, published: "15353", protocol: "udp" }] },
    });
    const run = await runReview({ stdinLines: ["n"], ps, config });
    expect(run.code).toBe(0);
    const preview = previewOf(run);
    expect(preview.body.services).toEqual([
      { name: "dns", ports: [{ number: 15353, protocol: "udp", probe: false }], dependsOn: [] },
    ]);
  });
});

describe("review point 4: depends_on notes and a wrong auditnode.scan.json", () => {
  it("does not send a depends_on to a service without a published port and says so", async () => {
    const config = parseConfig();
    config.services.web.depends_on = {
      api: { condition: "service_started", required: true },
      db: { condition: "service_started", required: true },
    };
    const run = await runReview({ stdinLines: ["n"], config: JSON.stringify(config) });
    expect(run.code).toBe(0);
    const preview = previewOf(run);
    const services = Object.fromEntries(preview.body.services.map((service) => [service.name, service]));
    expect(services.web.dependsOn).toEqual([{ service: "api", port: 19000 }]);
    const note = run.out.split(/\r?\n/).find((line) => /\bdb\b/.test(line) && /no published port/i.test(line));
    expect(note, "a line explains the skipped dependency").toBeTruthy();
    expect(note).toMatch(/not sent/i);
  });

  it("uses the lowest published port and says where it can be corrected", async () => {
    const config = parseConfig();
    config.services.edge = { image: "node:24-alpine", depends_on: { web: { condition: "service_started", required: true } } };
    const ps = `${PS_RECORDING}\n${psLine("edge", [publisher("0.0.0.0", 19443)])}`;
    const run = await runReview({ stdinLines: ["n"], ps, config: JSON.stringify(config) });
    expect(run.code).toBe(0);
    const preview = previewOf(run);
    const services = Object.fromEntries(preview.body.services.map((service) => [service.name, service]));
    expect(services.edge.dependsOn).toEqual([{ service: "web", port: 18080 }]);
    const note = run.out.split(/\r?\n/).find((line) => /lowest published port 18080/i.test(line));
    expect(note, "a line names the port that was used").toBeTruthy();
    expect(note).toContain("auditnode.scan.json");
  });

  it("stops with the field name when a field of auditnode.scan.json is wrong", async () => {
    const run = await runReview({
      stdinLines: ["n"],
      scanConfig: { services: [{ name: "worker", ports: [{ number: "5050" }] }] },
    });
    expect(run.code).not.toBe(0);
    expect(run.apiCalls).toHaveLength(0);
    expect(run.out).toContain("services[0].ports[0].number");
  });

  it("stops with the field name when the environment or ownerTeam is wrong", async () => {
    for (const [scanConfig, field] of [
      [{ environment: 7 }, "environment"],
      [{ ownerTeam: "" }, "ownerTeam"],
      [{ dependencies: [{ from: "web", to: "api", port: "x" }] }, "dependencies[0].port"],
    ]) {
      const run = await runReview({ stdinLines: ["n"], scanConfig });
      expect(run.code, JSON.stringify(scanConfig)).not.toBe(0);
      expect(run.apiCalls).toHaveLength(0);
      expect(run.out).toContain(field);
    }
  });

  it("stops before any API call when auditnode.scan.json is not valid JSON or not an object", async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "auditnode.scan.json"), "{ not json", "utf8");
    const broken = await runReview({ stdinLines: ["n"], cwd: dir });
    expect(broken.code).not.toBe(0);
    expect(broken.apiCalls).toHaveLength(0);
    expect(broken.out).toContain("auditnode.scan.json");

    const arrayRoot = await runReview({ stdinLines: ["n"], scanConfig: [{ services: [] }] });
    expect(arrayRoot.code).not.toBe(0);
    expect(arrayRoot.apiCalls).toHaveLength(0);
    expect(arrayRoot.out).toContain("auditnode.scan.json");
  });
});

describe("review point 5: the real terminal and the answer", () => {
  it("hides the password on a terminal and restores the terminal after every prompt", async () => {
    const term = new FakeTerminal();
    const stdout = collector();
    const stderr = collector();
    const api = createFakeApi(defaultHandlers());
    const pending = cli.main(DEFAULT_ARGS, {
      cwd: projectDir(),
      env: NO_TOKEN_ENV,
      docker: recordedDocker().docker,
      fetch: api.fetch,
      stdin: term,
      stdout,
      stderr,
    });

    await waitFor(() => stdout.text.includes("Username: "), "the username prompt");
    term.type("alice\r");
    await waitFor(() => stdout.text.includes("Password: "), "the password prompt");
    term.type("S3cret-Pass-1\r");
    await waitFor(() => /Apply this scan/i.test(stdout.text), "the confirmation question");
    term.type("n\r");
    const code = await pending;

    expect(code).toBe(0);
    expect(stdout.text).not.toContain("S3cret-Pass-1");
    expect(stdout.text).toContain("alice");
    expect(stdout.text).toMatch(/nothing was saved/i);
    expect(api.calls.find((call) => call.pathname === LOGIN_PATH).body).toEqual({
      username: "alice",
      password: "S3cret-Pass-1",
    });
    expect(term.modes).toEqual([true, false, true, false, true, false]);
    expect(term.listenerCount("data")).toBe(0);
  });

  it("restores the terminal and exits 130 when Ctrl+C is pressed at a prompt", async () => {
    const term = new FakeTerminal();
    const stdout = collector();
    const stderr = collector();
    const api = createFakeApi(defaultHandlers());
    const pending = cli.main(DEFAULT_ARGS, {
      cwd: projectDir(),
      env: NO_TOKEN_ENV,
      docker: recordedDocker().docker,
      fetch: api.fetch,
      stdin: term,
      stdout,
      stderr,
    });

    await waitFor(() => stdout.text.includes("Username: "), "the username prompt");
    term.type("\u0003");
    const code = await pending;

    expect(code).toBe(130);
    expect(term.modes).toEqual([true, false]);
    expect(term.listenerCount("data")).toBe(0);
    expect(api.calls).toHaveLength(0);
    expect(stdout.text).not.toContain("alice");
  });

  it("treats the end of input at the question as no", async () => {
    const run = await runReview({ stdinLines: [] });
    expect(run.code).toBe(0);
    expect(run.apiCalls.map((call) => `${call.method} ${call.pathname}`)).toEqual([`POST ${PREVIEW_PATH}`]);
    expect(run.out).toMatch(/nothing was saved/i);
  });

  it("saves only on y or yes", async () => {
    for (const answer of ["maybe", "no", ""]) {
      const run = await runReview({ stdinLines: [answer] });
      expect(run.code, `answer ${JSON.stringify(answer)}`).toBe(0);
      expect(run.apiCalls.some((call) => call.pathname === SCAN_PATH), `answer ${JSON.stringify(answer)}`).toBe(false);
      expect(run.out).toMatch(/nothing was saved/i);
    }
    for (const answer of ["y", "yes", "YES", " Yes "]) {
      const run = await runReview({ stdinLines: [answer] });
      expect(run.code, `answer ${JSON.stringify(answer)}`).toBe(0);
      expect(run.apiCalls.some((call) => call.pathname === SCAN_PATH), `answer ${JSON.stringify(answer)}`).toBe(true);
    }
  });
});

describe("review point 6: API failures, redirects, the time limit and clean text", () => {
  it("reports an unreachable API in one line", async () => {
    const api = {
      calls: [],
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    };
    const run = await runReview({ args: HTTPS_ARGS, stdinLines: ["n"], api });
    expect(run.code).not.toBe(0);
    const line = onlyErrorLine(run);
    expect(line).toMatch(/cannot reach/i);
    expect(line).toContain(HTTPS_URL);
  });

  it("names 400, 401, 403, 429 and 5xx in one line each", async () => {
    const cases = [
      {
        status: 400,
        body: { title: "The project scan is invalid.", detail: "Service 'web' lists port 18080 more than once." },
        pattern: /\(400\)/,
        carries: "more than once",
      },
      { status: 401, body: { title: "Unauthorized" }, pattern: /401/ },
      { status: 403, body: { title: "Forbidden" }, pattern: /403/ },
      { status: 429, body: { title: "Too Many Requests" }, pattern: /429/ },
      { status: 500, body: { title: "An unexpected error occurred." }, pattern: /500/ },
      { status: 503, body: { title: "Service Unavailable" }, pattern: /503/ },
    ];
    for (const item of cases) {
      const run = await runReview({
        args: HTTPS_ARGS,
        stdinLines: ["n"],
        handlers: defaultHandlers({ [`POST ${PREVIEW_PATH}`]: () => ({ status: item.status, body: item.body }) }),
      });
      expect(run.code, `HTTP ${item.status}`).not.toBe(0);
      const line = onlyErrorLine(run);
      expect(line, `HTTP ${item.status}`).toMatch(item.pattern);
      if (item.carries) expect(line).toContain(item.carries);
      expect(run.apiCalls.some((call) => call.pathname === SCAN_PATH), `HTTP ${item.status}`).toBe(false);
      expect(run.out).not.toMatch(CONTROL);
    }
  });

  it("reports a session that expires while waiting for the answer", async () => {
    const run = await runReview({
      args: HTTPS_ARGS,
      stdinLines: ["y"],
      handlers: defaultHandlers({
        [`POST ${SCAN_PATH}`]: () => ({ status: 401, body: { title: "Unauthorized" } }),
      }),
    });
    expect(run.code).not.toBe(0);
    const line = onlyErrorLine(run);
    expect(line).toMatch(/401/);
    expect(line).toMatch(/sign in again/i);
    expect(run.apiCalls.map((call) => call.pathname)).toEqual([PREVIEW_PATH, SCAN_PATH]);
  });

  it("does not follow redirects and puts a time limit on the request", async () => {
    const run = await runReview({
      args: HTTPS_ARGS,
      stdinLines: ["n"],
      handlers: defaultHandlers(),
    });
    expect(run.code).toBe(0);
    const preview = previewOf(run);
    expect(preview.init.redirect).toBe("error");
    expect(preview.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("stops a request that takes too long with one clear line", async () => {
    const api = {
      calls: [],
      fetch: (input, init = {}) =>
        new Promise((resolve, reject) => {
          const signal = init.signal;
          if (!signal) {
            reject(new Error("no signal was passed"));
            return;
          }
          signal.addEventListener("abort", () => {
            reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }));
          });
        }),
    };
    const run = await runReview({ args: HTTPS_ARGS, stdinLines: ["n"], timeoutMs: 40, api });
    expect(run.code).not.toBe(0);
    const line = onlyErrorLine(run);
    expect(line).toMatch(/timed out/i);
  });

  it("prints text from the API without control characters", async () => {
    const noisy = `bad${String.fromCharCode(7)}field${String.fromCharCode(27)}[31mred${String.fromCharCode(27)}[0m\nsecond line`;
    const run = await runReview({
      args: HTTPS_ARGS,
      stdinLines: ["n"],
      handlers: defaultHandlers({
        [`POST ${PREVIEW_PATH}`]: () => ({ status: 400, body: { title: "bad", detail: noisy } }),
      }),
    });
    expect(run.code).not.toBe(0);
    expect(run.stderr).not.toMatch(CONTROL);
    const line = onlyErrorLine(run);
    expect(line).toContain("bad");
    expect(line).toContain("field");
  });

  it("never echoes raw Docker output on a Docker failure", async () => {
    const docker = recordedDocker({
      override: () => ({
        status: 1,
        stdout: "",
        stderr: `weird${String.fromCharCode(7)} failure${String.fromCharCode(27)}[31m SECRET_TOKEN_XYZ`,
      }),
    });
    const run = await runReview({ stdinLines: ["n"], docker });
    expect(run.code).not.toBe(0);
    expect(run.out).not.toContain("SECRET_TOKEN_XYZ");
    expect(run.out).not.toMatch(CONTROL);
    expect(run.out).toMatch(/docker/i);
  });
});

describe("review point 7: credentials over plain http", () => {
  it("warns before credentials go over http:// to another machine", async () => {
    const stdout = collector();
    const stderr = collector();
    const api = createFakeApi(defaultHandlers());
    let seenBeforeFirstRequest = null;
    const fetchImpl = async (input, init) => {
      if (seenBeforeFirstRequest === null) seenBeforeFirstRequest = `${stdout.text}${stderr.text}`;
      return api.fetch(input, init);
    };
    const code = await cli.main(DEFAULT_ARGS, {
      cwd: projectDir(),
      env: DEFAULT_ENV,
      docker: recordedDocker().docker,
      fetch: fetchImpl,
      stdin: Readable.from(["n\n"]),
      stdout,
      stderr,
    });
    expect(code).toBe(0);
    expect(stderr.text).toMatch(/plain http:\/\//i);
    expect(stderr.text).toContain("scan.test");
    expect(seenBeforeFirstRequest, "the warning is printed before the request is sent").toContain("plain http://");
  });

  it("does not warn for https:// or for a local address", async () => {
    for (const url of [HTTPS_URL, "http://127.0.0.1:7126", "http://localhost:7126", `http://${os.hostname()}:7126`]) {
      const run = await runReview({
        args: ["--url", url, "--project", "shop", "--host-ip", "10.0.0.5"],
        stdinLines: ["n"],
      });
      expect(run.code, url).toBe(0);
      expect(run.stderr, url).not.toMatch(/plain http/i);
    }
  });
});

describe("review point 8: the Docker argument list and --project", () => {
  it("starts Docker with an argument list and never through a shell", () => {
    expect(typeof cli.runDocker, "scripts/project-scan/index.mjs must export runDocker(args, spawn)").toBe("function");
    const calls = [];
    const fakeSpawn = (command, args, options) => {
      calls.push({ command, args, options });
      return { status: 0, stdout: "", stderr: "" };
    };
    const result = cli.runDocker(["compose", "-p", "shop", "ps", "--format", "json"], fakeSpawn);
    expect(result.status).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toBe("docker");
    expect(Array.isArray(calls[0].args)).toBe(true);
    expect(calls[0].args).toEqual(["compose", "-p", "shop", "ps", "--format", "json"]);
    expect(calls[0].options.shell).toBe(false);
  });

  it("refuses a --project value with odd characters or a leading dash", async () => {
    for (const value of ["-evil", "--x", "shop name", "shop;echo", "shop\nrm", "shop/../x", "_shop", ""]) {
      const run = await runReview({
        args: ["--url", SCAN_URL, "--project", value, "--host-ip", "10.0.0.5"],
        stdinLines: ["n"],
      });
      expect(run.code, `--project ${JSON.stringify(value)}`).not.toBe(0);
      expect(run.dockerCalls, `--project ${JSON.stringify(value)}`).toHaveLength(0);
      expect(run.apiCalls, `--project ${JSON.stringify(value)}`).toHaveLength(0);
      expect(run.out, `--project ${JSON.stringify(value)}`).toMatch(/--project/);
    }
  });

  it("passes a valid --project to docker compose as one argument", async () => {
    const run = await runReview({
      args: ["--url", SCAN_URL, "--project", "shop_1-x", "--host-ip", "10.0.0.5", "--dry-run"],
      stdinLines: [],
    });
    expect(run.code).toBe(0);
    expect(run.dockerCalls[0]).toEqual(["compose", "-p", "shop_1-x", "ps", "--format", "json"]);
    expect(run.dockerCalls[1]).toEqual(["compose", "-p", "shop_1-x", "config", "--format", "json"]);
  });
});
