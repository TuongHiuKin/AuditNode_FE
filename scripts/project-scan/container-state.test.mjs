// @vitest-environment node
/**
 * FE-275 - the project scan keeps only the running containers.
 *
 * `docker compose ps --format json` lists every container of the project, stopped ones included.
 * A stopped container publishes no port on this machine any more, so it must appear neither in
 * the local table (`--dry-run`) nor in the preview request body. These tests pin that rule with
 * one running and one exited container, both carrying published ports.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(here, "index.mjs");

const SCAN_URL = "http://scan.test";
const PREVIEW_PATH = "/api/v1/inventory/scan/preview";
const LOGIN_PATH = "/api/v1/auth/login";
const DEFAULT_ARGS = ["--url", SCAN_URL, "--project", "shop", "--host-ip", "10.0.0.5"];
const DEFAULT_ENV = { AUDITNODE_TOKEN: "scan-test-token", PATH: process.env.PATH ?? "" };

const RUNNING_PORT = 19000;
const EXITED_PORT = 19001;

const tempDirs = [];
let cli = {};

beforeAll(async () => {
  cli = await import(/* @vite-ignore */ pathToFileURL(cliPath).href).catch(() => ({}));
});

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = "project-scan-state-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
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

function psLine(service, state, publishers) {
  return JSON.stringify({
    Command: '"docker-entrypoint.s…"',
    CreatedAt: "2027-01-01 15:37:40 +0700 +07",
    ID: `container-${service}`,
    Image: "node:24-alpine",
    Labels: `com.docker.compose.project=shop,com.docker.compose.service=${service}`,
    Name: `shop-${service}-1`,
    Networks: "bridge",
    Ports: "",
    Project: "shop",
    Publishers: publishers,
    State: state,
    Status: state === "running" ? "Up 1 second" : "Exited (0) 10 seconds ago",
    Service: service,
  });
}

function publisher(url, published) {
  return { URL: url, TargetPort: 8080, PublishedPort: published, Protocol: "tcp" };
}

const PS_OUTPUT = [
  psLine("web", "running", [publisher("0.0.0.0", RUNNING_PORT), publisher("::", RUNNING_PORT)]),
  psLine("api", "exited", [publisher("0.0.0.0", EXITED_PORT)]),
].join("\n");

const CONFIG_OUTPUT = JSON.stringify({
  name: "shop",
  services: {
    web: { image: "node:24-alpine", ports: [{ target: 8080, published: String(RUNNING_PORT), protocol: "tcp" }] },
    api: { image: "node:24-alpine", ports: [{ target: 8080, published: String(EXITED_PORT), protocol: "tcp" }] },
  },
});

function dockerFake() {
  const calls = [];
  const docker = (args) => {
    const argv = Array.isArray(args) ? args.map(String) : [String(args)];
    calls.push(argv);
    const command = argv.includes("ps") ? "ps" : argv.includes("config") ? "config" : "";
    if (command === "ps") return { status: 0, stdout: PS_OUTPUT, stderr: "" };
    if (command === "config") return { status: 0, stdout: CONFIG_OUTPUT, stderr: "" };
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

/** The preview answer follows the request body: one port row per requested port, as the API does. */
function previewAnswerFor(requestBody) {
  const services = Array.isArray(requestBody?.services) ? requestBody.services : [];
  const ipAddress = requestBody?.server?.ipAddress ?? "10.0.0.5";
  return {
    canApply: true,
    servers: [{ hostname: "dev-machine", ipAddress, state: "new" }],
    applications: [],
    ports: services.flatMap((service) =>
      (service.ports ?? []).map((port) => ({
        portMappingId: null,
        appCode: `SHOP-${String(service.name).toUpperCase()}`,
        ipAddress,
        number: port.number,
        protocol: port.protocol,
        state: "new",
        probeEnabled: port.probe !== false,
        probeAllowed: true,
      })),
    ),
    dependencies: [],
    missing: [],
  };
}

function createFakeApi() {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const pathname = url.pathname.replace(/\/{2,}/g, "/");
    const method = String(init.method ?? "GET").toUpperCase();
    let body;
    if (typeof init.body === "string" && init.body.length > 0) body = JSON.parse(init.body);
    const call = { url: url.href, pathname, method, body };
    calls.push(call);
    if (method === "POST" && pathname === LOGIN_PATH) {
      return jsonResponse(200, { accessToken: "login-token-1", expiresIn: 900 });
    }
    if (method === "POST" && pathname === PREVIEW_PATH) {
      return jsonResponse(200, previewAnswerFor(body));
    }
    return jsonResponse(404, { title: `no fake handler for ${method} ${pathname}` });
  };
  return { fetch: fetchImpl, calls };
}

async function runScan(options = {}) {
  expect(typeof cli.main, "scripts/project-scan/index.mjs must export main(argv, deps)").toBe("function");
  const stdout = collector();
  const stderr = collector();
  const dockerFakeImpl = dockerFake();
  const apiFake = createFakeApi();
  const cwd = tempDir();
  const stdin = Readable.from((options.stdinLines ?? ["n"]).map((line) => `${line}\n`));
  const code = await cli.main(options.args ?? DEFAULT_ARGS, {
    cwd,
    env: DEFAULT_ENV,
    docker: dockerFakeImpl.docker,
    fetch: apiFake.fetch,
    stdin,
    stdout,
    stderr,
  });
  return {
    code,
    stdout: stdout.text,
    stderr: stderr.text,
    out: `${stdout.text}${stderr.text}`,
    dockerCalls: dockerFakeImpl.calls,
    apiCalls: apiFake.calls,
  };
}

describe("a stopped container beside a running one", () => {
  it("leaves the exited container out of the --dry-run table", async () => {
    const run = await runScan({ args: [...DEFAULT_ARGS, "--dry-run"] });
    expect(run.code, `stderr: ${run.stderr}`).toBe(0);
    expect(run.apiCalls).toHaveLength(0);

    const lines = run.stdout.split(/\r?\n/);
    const webRow = lines.find((line) => /\bweb\b/.test(line));
    expect(webRow, `a table row for the running container, got:\n${run.stdout}`).toBeTruthy();
    expect(webRow).toContain(String(RUNNING_PORT));
    expect(webRow).toMatch(/\bpublished\b/i);

    expect(lines.find((line) => /\bapi\b/.test(line)), `a table row for the exited container:\n${run.stdout}`).toBeUndefined();
    expect(run.stdout, "the exited container's port is in the table").not.toMatch(new RegExp(`\\b${EXITED_PORT}\\b`));
  });

  it("leaves the exited container out of the preview request body and its table", async () => {
    const run = await runScan({ stdinLines: ["n"] });
    expect(run.code, `stderr: ${run.stderr}`).toBe(0);

    const preview = run.apiCalls.find((call) => call.pathname === PREVIEW_PATH);
    expect(preview, "a preview request").toBeTruthy();
    expect(preview.body.services.map((service) => service.name)).toEqual(["web"]);
    expect(preview.body.services.flatMap((service) => service.ports.map((port) => port.number))).toEqual([RUNNING_PORT]);

    const lines = run.stdout.split(/\r?\n/);
    expect(
      lines.some((line) => /SHOP-WEB/.test(line) && line.includes(String(RUNNING_PORT))),
      `a preview table row for the running container, got:\n${run.stdout}`,
    ).toBe(true);
    expect(run.stdout, "the exited container is in the preview table").not.toMatch(/\bSHOP-API\b/);
    expect(run.stdout, "the exited container's port is in the preview table").not.toMatch(new RegExp(`\\b${EXITED_PORT}\\b`));
  });
});
