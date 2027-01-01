#!/usr/bin/env node
/**
 * FE-253 - project scan command.
 *
 *   node scripts/project-scan/index.mjs [--url <base>] [--project <name>] [--host-ip <ipv4>] [--dry-run]
 *
 * Reads the running containers of a Docker Compose project and their published ports, adds the
 * parts listed in `auditnode.scan.json`, asks the AuditNode API for a preview and, after a "y",
 * applies the scan. Only service names, published ports and `depends_on` are kept from the
 * Compose output; raw Docker output, environment values, passwords and tokens are never printed
 * or sent.
 *
 * The module exports `main(argv, deps)` which resolves to the process exit code and never throws
 * for an expected failure. `deps` (all optional):
 *   cwd                project folder [process.cwd()]
 *   env                environment map [process.env]; AUDITNODE_TOKEN supplies a bearer token
 *   docker             (args) => { status, stdout, stderr } [spawns `docker` without a shell]
 *   fetch              fetch implementation [globalThis.fetch]
 *   stdin              readable stream with the interactive answers [process.stdin]
 *   stdout, stderr     { write(text) } sinks [process.stdout, process.stderr]
 *   networkInterfaces  () => os.NetworkInterfaceInfo map [os.networkInterfaces]
 *   timeoutMs          HTTP request time limit [15000]
 */

import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_URL = "https://localhost:7126";
const DEFAULT_ENVIRONMENT = "Development";
const DEFAULT_OWNER_TEAM = "Unassigned";
const DEFAULT_TIMEOUT_MS = 15_000;
const SCAN_CONFIG_FILE = "auditnode.scan.json";
const LOGIN_PATH = "/api/v1/auth/login";
const PREVIEW_PATH = "/api/v1/inventory/scan/preview";
const SCAN_PATH = "/api/v1/inventory/scan";
const USAGE =
  "Usage: node scripts/project-scan/index.mjs [--url <base>] [--project <name>] [--host-ip <ipv4>] [--dry-run]";
const PROJECT_NAME = /^[a-z0-9][a-z0-9_-]*$/i;
const ENVIRONMENT_MAX = 50;
const OWNER_TEAM_MAX = 255;
const PROTOCOL_MAX = 20;
const MESSAGE_MAX = 300;
const TABLE_MAX_CELL = 80;

const CONTROL_CHARS = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}-${String.fromCharCode(159)}]`,
  "g",
);

/** Raised when the user presses Ctrl+C at an interactive prompt. */
export class InterruptedError extends Error {
  constructor() {
    super("Interrupted");
    this.name = "InterruptedError";
  }
}

/* ------------------------------------------------------------------ text */

/** Collapses whitespace and removes control characters from text shown to the user. */
function clean(value, maxLength = MESSAGE_MAX) {
  const text = String(value ?? "").replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim();
  return text.length > maxLength ? `${text.slice(0, Math.max(1, maxLength - 1))}...` : text;
}

/* ------------------------------------------------------------ arguments */

function parseArgs(argv) {
  const options = { url: undefined, project: undefined, hostIp: undefined, dryRun: false, help: false };
  const names = { "--url": "url", "--project": "project", "--host-ip": "hostIp" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index]);
    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    const key = names[arg];
    if (!key) return { error: `unknown argument: ${arg}` };
    const value = argv[index + 1];
    if (value === undefined || String(value).startsWith("--")) return { error: `${arg} needs a value` };
    options[key] = String(value);
    index += 1;
  }
  return { options };
}

/* ------------------------------------------------------------------- ip */

function isIpv4(value) {
  const parts = String(value).split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255 && (part === "0" || !part.startsWith("0")));
}

function isLoopbackHost(value) {
  const host = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\[/, "")
    .replace(/\]$/, "");
  if (!host) return false;
  if (host === "localhost" || host === "::1" || host === "0:0:0:0:0:0:0:1" || host === "::ffff:127.0.0.1") return true;
  return host.startsWith("127.");
}

const VIRTUAL_ADAPTER =
  /docker|veth|^br-|virbr|vmnet|vmware|vbox|virtualbox|hyper-v|vethernet|wsl|loopback|tailscale|zerotier|wireguard|^tun|^tap|^utun|^awdl|^llw|npcap|bluetooth|^lo$/i;

/** Picks this machine's IPv4 address when exactly one real adapter fits; otherwise explains the choice. */
function discoverHostIp(interfaces) {
  const candidates = [];
  for (const [name, entries] of Object.entries(interfaces ?? {})) {
    if (VIRTUAL_ADAPTER.test(name)) continue;
    for (const entry of entries ?? []) {
      const ipv4 = entry?.family === "IPv4" || entry?.family === 4;
      if (!ipv4 || entry.internal) continue;
      if (!isIpv4(entry.address)) continue;
      if (entry.address.startsWith("169.254.") || entry.address.startsWith("127.")) continue;
      if (!candidates.includes(entry.address)) candidates.push(entry.address);
    }
  }
  if (candidates.length === 1) return { ip: candidates[0] };
  const listed = candidates.length === 0 ? "none found" : candidates.join(", ");
  return {
    error: `Cannot pick this machine's IPv4 address automatically (candidates: ${listed}). Pass the server address with --host-ip <ipv4>.`,
  };
}

/* ----------------------------------------------------- auditnode.scan.json */

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPortNumber(value) {
  return Number.isInteger(value) && value >= 1 && value <= 65535;
}

/** Reads and validates the optional project file; any bad field stops the scan by name. */
function readScanConfig(cwd) {
  const file = path.join(cwd, SCAN_CONFIG_FILE);
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return { config: null };
    return { error: `${SCAN_CONFIG_FILE} could not be read.` };
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: `${SCAN_CONFIG_FILE} is not valid JSON.` };
  }
  const fail = (field, rule) => ({ error: `${SCAN_CONFIG_FILE}: ${field} ${rule}` });
  if (!isPlainObject(raw)) return { error: `${SCAN_CONFIG_FILE} must contain a JSON object.` };

  const config = { services: [], dependencies: null, environment: undefined, ownerTeam: undefined };
  if (raw.environment !== undefined) {
    if (typeof raw.environment !== "string" || raw.environment.trim().length === 0 || raw.environment.trim().length > ENVIRONMENT_MAX) {
      return fail("environment", `must be a non-empty string of at most ${ENVIRONMENT_MAX} characters.`);
    }
    config.environment = raw.environment.trim();
  }
  if (raw.ownerTeam !== undefined) {
    if (typeof raw.ownerTeam !== "string" || raw.ownerTeam.trim().length === 0 || raw.ownerTeam.trim().length > OWNER_TEAM_MAX) {
      return fail("ownerTeam", `must be a non-empty string of at most ${OWNER_TEAM_MAX} characters.`);
    }
    config.ownerTeam = raw.ownerTeam.trim();
  }
  if (raw.services !== undefined) {
    if (!Array.isArray(raw.services)) return fail("services", "must be an array.");
    for (let index = 0; index < raw.services.length; index += 1) {
      const item = raw.services[index];
      const base = `services[${index}]`;
      if (!isPlainObject(item)) return fail(base, "must be an object.");
      if (typeof item.name !== "string" || item.name.trim().length === 0) return fail(`${base}.name`, "must be a non-empty string.");
      const ports = [];
      if (item.ports !== undefined) {
        if (!Array.isArray(item.ports)) return fail(`${base}.ports`, "must be an array.");
        for (let portIndex = 0; portIndex < item.ports.length; portIndex += 1) {
          const port = item.ports[portIndex];
          const portBase = `${base}.ports[${portIndex}]`;
          if (!isPlainObject(port)) return fail(portBase, "must be an object.");
          if (!isPortNumber(port.number)) return fail(`${portBase}.number`, "must be an integer between 1 and 65535.");
          let protocol = "tcp";
          if (port.protocol !== undefined) {
            if (typeof port.protocol !== "string" || port.protocol.trim().length === 0 || port.protocol.trim().length > PROTOCOL_MAX) {
              return fail(`${portBase}.protocol`, `must be a non-empty string of at most ${PROTOCOL_MAX} characters.`);
            }
            protocol = port.protocol.trim().toLowerCase();
          }
          ports.push({ number: port.number, protocol });
        }
      }
      const dependsOn = [];
      if (item.dependsOn !== undefined) {
        if (!Array.isArray(item.dependsOn)) return fail(`${base}.dependsOn`, "must be an array.");
        for (let depIndex = 0; depIndex < item.dependsOn.length; depIndex += 1) {
          const dep = item.dependsOn[depIndex];
          const depBase = `${base}.dependsOn[${depIndex}]`;
          if (!isPlainObject(dep)) return fail(depBase, "must be an object.");
          if (typeof dep.service !== "string" || dep.service.trim().length === 0) return fail(`${depBase}.service`, "must be a non-empty string.");
          if (!isPortNumber(dep.port)) return fail(`${depBase}.port`, "must be an integer between 1 and 65535.");
          dependsOn.push({ service: dep.service.trim(), port: dep.port });
        }
      }
      config.services.push({ name: item.name.trim(), ports, dependsOn });
    }
  }
  if (raw.dependencies !== undefined) {
    if (!Array.isArray(raw.dependencies)) return fail("dependencies", "must be an array.");
    config.dependencies = [];
    for (let index = 0; index < raw.dependencies.length; index += 1) {
      const dep = raw.dependencies[index];
      const base = `dependencies[${index}]`;
      if (!isPlainObject(dep)) return fail(base, "must be an object.");
      if (typeof dep.from !== "string" || dep.from.trim().length === 0) return fail(`${base}.from`, "must be a non-empty string.");
      if (typeof dep.to !== "string" || dep.to.trim().length === 0) return fail(`${base}.to`, "must be a non-empty string.");
      if (!isPortNumber(dep.port)) return fail(`${base}.port`, "must be an integer between 1 and 65535.");
      config.dependencies.push({ from: dep.from.trim(), to: dep.to.trim(), port: dep.port });
    }
  }
  return { config };
}

/* --------------------------------------------------------------- docker */

/**
 * Runs the Docker CLI with an argument list and no shell.
 * `spawn` defaults to `spawnSync` and is injectable so a test can pin the call shape.
 */
export function runDocker(args, spawn = spawnSync) {
  const result = spawn("docker", args, {
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? null,
  };
}

const DOCKER_DAEMON_PATTERN = /cannot connect to the docker daemon|is the docker daemon running|error during connect|docker daemon|failed to connect|connection refused/;
const COMPOSE_PROJECT_MISSING_PATTERN = /no configuration file provided|not a docker compose project|no compose file|configuration file .*not found|compose file.*not found/;
const COMPOSE_FILE_NAME_PATTERN = /^(?:docker-)?compose(?:[.-].+)?\.ya?ml$/i;
const WINDOWS_PIPE_PREFIX = "\\\\.\\pipe\\";

/** Returns the base name of the file a Docker Compose failure says it needs, or null. */
function missingFileName(text) {
  const patterns = [
    /env file (.+?) not found/i,
    /getfileattributesex (.+?): the system cannot find the file specified/i,
    /(?:open|stat) (.+?): no such file or directory/i,
    /(?:open|stat) (.+?): the system cannot find the file specified/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const name = match[1].trim().replace(/^["']|["']$/g, "").split(/[\\/]+/).filter(Boolean).pop();
    if (name) return name;
  }
  return null;
}

/** Turns a failed Docker call into a short message; raw Docker output is never echoed. */
function dockerFailure(result, cwd, project) {
  if (!result) return "docker compose could not be started.";
  if (result.error) {
    if (result.error.code === "ENOENT") return "Docker was not found on PATH. Install Docker and try again.";
    if (result.error.code === "ETIMEDOUT") return "docker compose did not answer in time.";
    return `docker compose could not be started (${String(result.error.code ?? "error")}).`;
  }
  if (result.status === 0) return null;
  const rawText = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
  const text = rawText.toLowerCase();
  if (DOCKER_DAEMON_PATTERN.test(text) || text.includes("//./pipe/") || text.includes(WINDOWS_PIPE_PREFIX)) {
    return "Docker is not running or cannot be reached. Start Docker and try again.";
  }
  const projectHint = project
    ? " --project only picks the project name; the Compose file must still be in this folder."
    : "";
  if (COMPOSE_PROJECT_MISSING_PATTERN.test(text)) {
    return `No Docker Compose project was found in ${cwd}. Run the command in the folder that holds the Compose file.${projectHint}`;
  }
  const missingName = missingFileName(rawText);
  if (missingName) {
    if (COMPOSE_FILE_NAME_PATTERN.test(missingName)) {
      return `No Docker Compose project was found in ${cwd}. Run the command in the folder that holds the Compose file.${projectHint}`;
    }
    return `Docker Compose needs the file ${missingName}, which was not found in this project.`;
  }
  return `docker compose failed (exit code ${result.status ?? "unknown"}). Run docker compose config --quiet in this folder to see the reason.`;
}

function parsePsOutput(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return [];
  if (text.startsWith("[")) {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error("docker compose ps did not answer a list");
    return parsed;
  }
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

async function readComposeProject(io, project) {
  const projectArgs = project ? ["-p", project] : [];
  const psResult = await io.docker(["compose", ...projectArgs, "ps", "--format", "json"]);
  const psFailure = dockerFailure(psResult, io.cwd, project);
  if (psFailure) return { error: psFailure };
  const configResult = await io.docker(["compose", ...projectArgs, "config", "--format", "json"]);
  const configFailure = dockerFailure(configResult, io.cwd, project);
  if (configFailure) return { error: configFailure };
  let containers;
  try {
    containers = parsePsOutput(psResult.stdout);
  } catch {
    return { error: "The output of docker compose ps could not be read." };
  }
  let config;
  try {
    config = JSON.parse(String(configResult.stdout ?? ""));
  } catch {
    return { error: "The output of docker compose config could not be read." };
  }
  if (!isPlainObject(config)) return { error: "The output of docker compose config could not be read." };
  return { containers, config };
}

/* -------------------------------------------------------------- services */

function finalizePorts(service, notes) {
  service.portList = [...service.ports.values()]
    .sort((a, b) => a.number - b.number)
    .map((port) => {
      const protocols = [...port.protocols];
      const protocol = protocols.includes("tcp") ? "tcp" : (protocols[0] ?? "tcp").toLowerCase();
      if (protocols.length > 1) {
        notes.push(
          `Warning: ${service.name} publishes port ${port.number} with ${protocols.join(" and ")}; the scan sends one entry per port number (${protocol}).`,
        );
      }
      const probe = protocol === "tcp" && !port.loopbackOnly;
      return { number: port.number, protocol, probe, loopbackOnly: port.loopbackOnly };
    });
}

/** Merges the published ports of the running containers with the parts declared in the project file. */
function collectServices(containers, scanConfig, notes) {
  const services = new Map();
  for (const entry of containers) {
    if (!isPlainObject(entry) || typeof entry.Service !== "string" || entry.Service.length === 0) continue;
    const state = String(entry.State ?? "").toLowerCase();
    if (state && state !== "running") continue;
    const name = entry.Service;
    let service = services.get(name);
    if (!service) {
      service = { name, configured: false, ports: new Map(), configuredDependsOn: null };
      services.set(name, service);
    }
    for (const publisher of Array.isArray(entry.Publishers) ? entry.Publishers : []) {
      const number = Number(publisher?.PublishedPort ?? 0);
      if (!Number.isInteger(number) || number < 1 || number > 65535) continue;
      const protocol = String(publisher?.Protocol || "tcp").toLowerCase();
      let port = service.ports.get(number);
      if (!port) {
        port = { number, protocols: new Set(), loopbackOnly: true };
        service.ports.set(number, port);
      }
      port.protocols.add(protocol);
      if (!isLoopbackHost(publisher?.URL)) port.loopbackOnly = false;
    }
  }
  for (const entry of scanConfig?.services ?? []) {
    if (services.has(entry.name)) {
      notes.push(`Warning: ${SCAN_CONFIG_FILE} redefines service ${entry.name}; its ports replace the published ports found in Docker.`);
    }
    const ports = new Map();
    for (const port of entry.ports) {
      ports.set(port.number, { number: port.number, protocols: new Set([port.protocol.toLowerCase()]), loopbackOnly: false });
    }
    services.set(entry.name, { name: entry.name, configured: true, ports, configuredDependsOn: entry.dependsOn });
  }
  for (const service of services.values()) finalizePorts(service, notes);
  return services;
}

function sortedServices(services) {
  return [...services.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function composeService(config, name) {
  const map = config?.services;
  if (!isPlainObject(map)) return null;
  if (map[name]) return map[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(map)) {
    if (key.toLowerCase() === lower) return map[key];
  }
  return null;
}

function composeDependsOn(config, name) {
  const depends = composeService(config, name)?.depends_on;
  if (!depends) return [];
  if (Array.isArray(depends)) return depends.map((entry) => String(entry));
  if (isPlainObject(depends)) return Object.keys(depends);
  return [];
}

function findServiceByName(services, name) {
  if (services.has(name)) return services.get(name);
  const lower = String(name).toLowerCase();
  for (const service of services.values()) {
    if (service.name.toLowerCase() === lower) return service;
  }
  return null;
}

/** Stops with the field name when a dependency correction names a part that is not in the scan. */
function validateDependencies(services, scanConfig) {
  if (!scanConfig?.dependencies) return null;
  for (let index = 0; index < scanConfig.dependencies.length; index += 1) {
    const dep = scanConfig.dependencies[index];
    if (!findServiceByName(services, dep.from)) {
      return `${SCAN_CONFIG_FILE}: dependencies[${index}].from names a part that is not in the scan (${dep.from}).`;
    }
    if (!findServiceByName(services, dep.to)) {
      return `${SCAN_CONFIG_FILE}: dependencies[${index}].to names a part that is not in the scan (${dep.to}).`;
    }
  }
  return null;
}

/** Resolves each service's `dependsOn` list; notes explain every skipped or guessed entry. */
function buildDependsOn(services, composeConfig, scanConfig, notes) {
  const dependsOn = new Map();
  const corrections = scanConfig?.dependencies ?? null;
  for (const service of services.values()) {
    const matching = corrections
      ? corrections.filter((dep) => dep.from.toLowerCase() === service.name.toLowerCase())
      : [];
    let entries = [];
    if (matching.length > 0) {
      for (const dep of matching) {
        const target = findServiceByName(services, dep.to);
        const targetName = target ? target.name : dep.to;
        if (target && target.portList.length === 0) {
          notes.push(
            `Note: ${service.name} depends on ${targetName}, which has no published port; the dependency is not sent. Correct it in ${SCAN_CONFIG_FILE} if needed.`,
          );
          continue;
        }
        if (!entries.some((entry) => entry.service === targetName && entry.port === dep.port)) {
          entries.push({ service: targetName, port: dep.port });
        }
      }
    } else if (service.configured) {
      entries = (service.configuredDependsOn ?? []).map((dep) => ({ service: dep.service, port: dep.port }));
    } else if (!corrections) {
      for (const targetName of composeDependsOn(composeConfig, service.name)) {
        const target = findServiceByName(services, targetName);
        if (!target) {
          notes.push(
            `Note: ${service.name} depends on ${targetName}, which is not in the scan; the dependency is not sent. Correct it in ${SCAN_CONFIG_FILE} if needed.`,
          );
          continue;
        }
        if (target.portList.length === 0) {
          notes.push(
            `Note: ${service.name} depends on ${targetName}, which has no published port; the dependency is not sent. Correct it in ${SCAN_CONFIG_FILE} if needed.`,
          );
          continue;
        }
        const port = target.portList[0].number;
        if (target.portList.length > 1) {
          notes.push(
            `Note: ${service.name} depends on ${targetName}; the lowest published port ${port} is used. Correct it in ${SCAN_CONFIG_FILE} if needed.`,
          );
        }
        if (!entries.some((entry) => entry.service === target.name && entry.port === port)) {
          entries.push({ service: target.name, port });
        }
      }
    }
    dependsOn.set(service.name, entries);
    if (service.portList.length === 0 && entries.length > 0) {
      notes.push(`Note: ${service.name} has no published port; its dependencies are not sent.`);
    }
  }
  return dependsOn;
}

function buildRequest({ project, environment, ownerTeam, hostname, hostIp, services, dependsOn }) {
  const list = sortedServices(services)
    .filter((service) => service.portList.length > 0)
    .map((service) => ({
      name: service.name,
      ports: service.portList.map((port) => ({ number: port.number, protocol: port.protocol, probe: port.probe })),
      dependsOn: dependsOn.get(service.name) ?? [],
    }));
  return {
    project,
    environment,
    ownerTeam,
    server: { hostname, ipAddress: hostIp },
    services: list,
  };
}

/* --------------------------------------------------------------- output */

function formatTable(rows) {
  const headers = ["Part", "Address", "Port", "State", "Monitored"];
  const body = rows.map((row) => [
    clean(row.part, TABLE_MAX_CELL),
    clean(row.address, TABLE_MAX_CELL),
    clean(row.port, TABLE_MAX_CELL),
    clean(row.state, TABLE_MAX_CELL),
    row.monitored,
  ]);
  const widths = headers.map((header, index) => body.reduce((width, cells) => Math.max(width, cells[index].length), header.length));
  const line = (cells) => cells.map((cell, index) => cell.padEnd(widths[index])).join("  ").trimEnd();
  const lines = [line(headers), line(widths.map((width) => "-".repeat(width)))];
  for (const cells of body) lines.push(line(cells));
  return `${lines.join("\n")}\n`;
}

function localRows(services, hostIp) {
  const rows = [];
  for (const service of sortedServices(services)) {
    if (service.portList.length === 0) {
      rows.push({ part: service.name, address: hostIp, port: "-", state: "internal", monitored: "no" });
      continue;
    }
    for (const port of service.portList) {
      rows.push({
        part: service.name,
        address: hostIp,
        port: port.number,
        state: "published",
        monitored: port.probe ? "yes" : "no",
      });
    }
  }
  return rows;
}

function answerRows(answer, services, hostIp) {
  const rows = [];
  for (const item of answer.ports ?? []) {
    rows.push({
      part: item.appCode,
      address: item.ipAddress,
      port: item.number,
      state: item.state,
      monitored: item.probeEnabled ? "yes" : "no",
    });
  }
  for (const item of answer.missing ?? []) {
    rows.push({ part: item.appCode, address: item.ipAddress, port: item.number, state: "missing", monitored: "no" });
  }
  for (const service of sortedServices(services)) {
    if (service.portList.length === 0) {
      rows.push({ part: service.name, address: hostIp, port: "-", state: "internal", monitored: "no" });
    }
  }
  return rows;
}

function loopbackWarnings(services) {
  const lines = [];
  for (const service of sortedServices(services)) {
    for (const port of service.portList) {
      if (!port.loopbackOnly) continue;
      lines.push(
        `Warning: ${service.name} port ${port.number} is published on 127.0.0.1 only; live status will not work from other machines.`,
      );
    }
  }
  return lines;
}

function probeAllowedWarnings(answer) {
  const lines = [];
  for (const item of answer.ports ?? []) {
    if (item.probeAllowed !== false) continue;
    lines.push(
      `Warning: ${clean(item.appCode)} ${clean(item.ipAddress)}:${item.number} is outside the allowed ranges; live status will not work there.`,
    );
  }
  return lines;
}

function collectConflicts(answer) {
  const lines = [];
  const add = (subject, message) => {
    const text = clean(message);
    lines.push(text ? `Conflict: ${text}` : `Conflict: ${subject} clashes with the catalog.`);
  };
  for (const item of answer.servers ?? []) if (item.state === "conflict") add(`server ${item.hostname}`, item.message);
  for (const item of answer.applications ?? []) if (item.state === "conflict") add(`application ${item.appCode}`, item.message);
  for (const item of answer.ports ?? []) if (item.state === "conflict") add(`port ${item.number} on ${item.appCode}`, item.message);
  for (const item of answer.dependencies ?? []) {
    if (item.state === "conflict") add(`dependency ${item.sourceAppCode} -> ${item.destAppCode}:${item.port}`, item.message);
  }
  return lines;
}

function summarizeAnswer(answer) {
  const items = [...answer.servers, ...answer.applications, ...answer.ports, ...answer.dependencies];
  const count = (state) => items.filter((item) => item.state === state).length;
  return `${count("new")} new, ${count("unchanged")} unchanged (server, applications, ports and dependencies)`;
}

/* ------------------------------------------------------------------ api */

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

function formatDuration(ms) {
  return ms >= 1000 ? `${Math.round(ms / 100) / 10} s` : `${ms} ms`;
}

const CERTIFICATE_CODES =
  /^(ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_VERIFY_|UNABLE_TO_GET_ISSUER_|HOSTNAME_MISMATCH)/i;

function certificateCodeOf(error) {
  const cause = error?.cause;
  const candidates = [cause?.code, cause?.errors?.[0]?.code, error?.code];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && CERTIFICATE_CODES.test(candidate)) return candidate;
  }
  return null;
}

/** One POST with a JSON body: no redirects, a time limit that covers the body, one failure text. */
async function httpJson(io, url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), io.timeoutMs);
  const timedOut = (error) =>
    controller.signal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError";
  const timeoutLine = () => `The request to ${originOf(url)} timed out after ${formatDuration(io.timeoutMs)}.`;
  try {
    let response;
    try {
      response = await io.fetch(url, {
        method: options.method ?? "POST",
        headers: {
          accept: "application/json",
          ...(options.body === undefined ? {} : { "content-type": "application/json" }),
          ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: "error",
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut(error)) return { error: timeoutLine() };
      const certificateCode = certificateCodeOf(error);
      if (certificateCode) {
        return {
          error: `The certificate of ${originOf(url)} is not trusted (${certificateCode}); add the development certificate with NODE_EXTRA_CA_CERTS=<pem file> or run node --use-system-ca.`,
        };
      }
      if (/redirect/i.test(`${String(error?.message ?? "")} ${String(error?.cause?.message ?? "")}`)) {
        return { error: `The API answered with a redirect for ${originOf(url)}; pass the final address with --url.` };
      }
      return { error: `Cannot reach the AuditNode API at ${originOf(url)}. Check --url and that the API is running.` };
    }
    let text;
    try {
      text = await response.text();
    } catch (error) {
      if (timedOut(error)) return { error: timeoutLine() };
      text = "";
    }
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }
    return { status: response.status, payload };
  } finally {
    clearTimeout(timer);
  }
}

function describeHttpFailure(status, payload, action) {
  const detail = clean(payload && typeof payload === "object" ? (payload.detail ?? payload.title ?? "") : "");
  const suffix = detail ? `: ${detail}` : ".";
  if (status === 400) return `The API refused to ${action} (400)${suffix}`;
  if (status === 401) return `The API rejected the session (401); sign in again${detail ? `: ${detail}` : "."}`;
  if (status === 403) return `The API refused to ${action} (403): this account is not allowed to do that${detail ? ` (${detail})` : "."}`;
  if (status === 429) return `The API is limiting requests (429); wait a moment and try again${detail ? `: ${detail}` : "."}`;
  if (status >= 500) return `The API failed (HTTP ${status})${suffix}`;
  return `The API answered with HTTP ${status}${suffix}`;
}

function asAnswer(payload) {
  if (!isPlainObject(payload)) return null;
  const answer = {
    canApply: payload.canApply !== false,
    servers: Array.isArray(payload.servers) ? payload.servers : [],
    applications: Array.isArray(payload.applications) ? payload.applications : [],
    ports: Array.isArray(payload.ports) ? payload.ports : [],
    dependencies: Array.isArray(payload.dependencies) ? payload.dependencies : [],
    missing: Array.isArray(payload.missing) ? payload.missing : [],
  };
  if (payload.servers !== undefined && !Array.isArray(payload.servers)) return null;
  if (payload.applications !== undefined && !Array.isArray(payload.applications)) return null;
  if (payload.ports !== undefined && !Array.isArray(payload.ports)) return null;
  if (payload.dependencies !== undefined && !Array.isArray(payload.dependencies)) return null;
  if (payload.missing !== undefined && !Array.isArray(payload.missing)) return null;
  return answer;
}

function isPlainHttpToAnotherMachine(baseUrl, hostname) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  if (isLoopbackHost(host)) return false;
  const self = String(hostname ?? "").toLowerCase();
  if (self && (host === self || host === self.split(".")[0])) return false;
  return true;
}

/* ---------------------------------------------------------------- input */

/** Line reader for piped (non-terminal) stdin. */
class PipedInput {
  constructor(stream, output) {
    this.stream = stream;
    this.output = output;
    this.iterator = null;
    this.buffer = "";
  }

  async question(prompt) {
    this.output.write(prompt);
    const line = await this.nextLine();
    this.output.write("\n");
    return line;
  }

  async nextLine() {
    if (!this.iterator) this.iterator = this.stream[Symbol.asyncIterator]();
    for (;;) {
      const index = this.buffer.indexOf("\n");
      if (index >= 0) {
        let line = this.buffer.slice(0, index);
        this.buffer = this.buffer.slice(index + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        return line;
      }
      const next = await this.iterator.next();
      if (next.done) {
        if (this.buffer.length === 0) return null;
        let line = this.buffer;
        this.buffer = "";
        if (line.endsWith("\r")) line = line.slice(0, -1);
        return line;
      }
      this.buffer += typeof next.value === "string" ? next.value : Buffer.from(next.value).toString("utf8");
    }
  }
}

/**
 * Raw-mode reader for a real terminal: nothing is echoed for a secret, Ctrl+C restores the
 * terminal before the command stops, and every question leaves the terminal in its normal mode.
 */
class RawTerminalInput {
  constructor(stream, output) {
    this.stream = stream;
    this.output = output;
    this.queue = "";
    this.pending = null;
    this.raw = false;
    this.onExit = () => this.restore();
    this.onData = (chunk) => {
      this.queue += String(chunk);
      this.drain();
    };
    this.onEnd = () => this.complete(null, false);
  }

  question(prompt, options = {}) {
    this.output.write(prompt);
    this.enterRaw();
    return new Promise((resolve, reject) => {
      this.pending = { secret: options.secret === true, value: "", resolve, reject };
      this.drain();
    });
  }

  enterRaw() {
    if (this.raw) return;
    this.raw = true;
    process.once("exit", this.onExit);
    this.stream.setEncoding("utf8");
    this.stream.setRawMode(true);
    this.stream.on("data", this.onData);
    this.stream.on("end", this.onEnd);
    this.stream.resume();
  }

  restore() {
    if (!this.raw) return;
    this.raw = false;
    process.removeListener("exit", this.onExit);
    this.stream.removeListener("data", this.onData);
    this.stream.removeListener("end", this.onEnd);
    try {
      this.stream.setRawMode(false);
    } catch {
      /* terminal already gone */
    }
    if (typeof this.stream.pause === "function") this.stream.pause();
  }

  drain() {
    const pending = this.pending;
    if (!pending) return;
    while (this.queue.length > 0) {
      const ch = this.queue[0];
      this.queue = this.queue.slice(1);
      if (ch === "\u0003") {
        this.complete(null, true);
        return;
      }
      if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && this.queue[0] === "\n") this.queue = this.queue.slice(1);
        this.complete(pending.value, false);
        return;
      }
      if (ch === "\u007f" || ch === "\b") {
        if (pending.value.length > 0) {
          pending.value = pending.value.slice(0, -1);
          if (!pending.secret) this.output.write("\b \b");
        }
        continue;
      }
      if (ch === "\u0004") {
        if (pending.value.length === 0) {
          this.complete(null, false);
          return;
        }
        continue;
      }
      pending.value += ch;
      if (!pending.secret) this.output.write(ch);
    }
  }

  complete(value, interrupted) {
    const pending = this.pending;
    this.pending = null;
    this.restore();
    this.output.write("\n");
    if (!pending) return;
    if (interrupted) pending.reject(new InterruptedError());
    else pending.resolve(value);
  }
}

function createInput(stream, output) {
  if (stream && stream.isTTY === true && typeof stream.setRawMode === "function") {
    return new RawTerminalInput(stream, output);
  }
  return new PipedInput(stream, output);
}

/* ---------------------------------------------------------------- scan */

function defaultProjectName(config, cwd) {
  if (config && typeof config.name === "string" && config.name.trim().length > 0) return config.name.trim();
  const base = path.basename(cwd).toLowerCase().replace(/[^a-z0-9_-]+/g, "");
  return base.length > 0 ? base : "project";
}

async function runScan(io, argv) {
  const out = (text) => io.stdout.write(text);
  const warn = (text) => io.stderr.write(text);

  const parsed = parseArgs(argv);
  if (parsed.error) {
    warn(`Error: ${parsed.error}\n${USAGE}\n`);
    return 2;
  }
  const options = parsed.options;
  if (options.help) {
    out(`${USAGE}\n`);
    return 0;
  }

  let baseUrl = DEFAULT_URL;
  if (options.url !== undefined) {
    let candidate;
    try {
      candidate = new URL(options.url);
    } catch {
      candidate = null;
    }
    if (!candidate || (candidate.protocol !== "http:" && candidate.protocol !== "https:")) {
      warn("Error: --url must be an http:// or https:// address.\n");
      return 2;
    }
    baseUrl = options.url.replace(/\/+$/, "");
  }
  if (options.project !== undefined && !PROJECT_NAME.test(options.project)) {
    warn("Error: --project must be a Compose project name (letters, digits, '-' and '_' only, not starting with '-' or '_').\n");
    return 2;
  }
  if (options.hostIp !== undefined) {
    if (options.hostIp.includes(":")) {
      warn("Error: IPv6 addresses are not supported for --host-ip; pass the IPv4 address of this machine.\n");
      return 2;
    }
    if (!isIpv4(options.hostIp)) {
      warn("Error: --host-ip must be an IPv4 address such as 192.168.1.20.\n");
      return 2;
    }
  }

  const configResult = readScanConfig(io.cwd);
  if (configResult.error) {
    warn(`Error: ${configResult.error}\n`);
    return 2;
  }
  const scanConfig = configResult.config;

  const compose = await readComposeProject(io, options.project);
  if (compose.error) {
    warn(`Error: ${compose.error}\n`);
    return 1;
  }

  let hostIp = options.hostIp;
  if (hostIp === undefined) {
    const discovered = discoverHostIp(io.networkInterfaces());
    if (discovered.error) {
      warn(`Error: ${discovered.error}\n`);
      return 2;
    }
    hostIp = discovered.ip;
  }

  const notes = [];
  const services = collectServices(compose.containers, scanConfig, notes);
  if (services.size === 0) {
    warn("Error: no running containers were found for this Compose project. Start it with docker compose up -d and try again. If the project runs under another name, docker compose ls shows it; pass it with --project <name>.\n");
    return 1;
  }
  const dependencyError = validateDependencies(services, scanConfig);
  if (dependencyError) {
    warn(`Error: ${dependencyError}\n`);
    return 2;
  }
  const dependsOn = buildDependsOn(services, compose.config, scanConfig, notes);

  const hostname = os.hostname();
  const environment = scanConfig?.environment ?? DEFAULT_ENVIRONMENT;
  const ownerTeam = scanConfig?.ownerTeam ?? DEFAULT_OWNER_TEAM;
  const project = options.project ?? defaultProjectName(compose.config, io.cwd);

  out(`Project: ${clean(project)}\n`);
  out(`Server: ${clean(hostname)} (${clean(hostIp)})\n`);
  out(`Environment: ${clean(environment)}\n`);
  out(`Owner team: ${clean(ownerTeam)}\n`);

  if (options.dryRun) {
    out("\n");
    out(formatTable(localRows(services, hostIp)));
    out("\n");
    for (const line of notes) warn(`${line}\n`);
    for (const line of loopbackWarnings(services)) warn(`${line}\n`);
    return 0;
  }

  if (isPlainHttpToAnotherMachine(baseUrl, hostname)) {
    let host;
    try {
      host = new URL(baseUrl).host;
    } catch {
      host = baseUrl;
    }
    warn(
      `Warning: sending credentials over plain http:// to ${clean(host)} (not this machine); use https:// or a local address.\n`,
    );
  }

  const input = createInput(io.stdin, io.stdout);
  let token = String(io.env.AUDITNODE_TOKEN ?? "").trim();
  if (!token) {
    const username = await input.question("Username: ");
    const user = username === null ? "" : username.trim();
    if (!user) {
      warn("Error: a username is required to sign in.\n");
      return 1;
    }
    const password = await input.question("Password: ", { secret: true });
    if (password === null || password === "") {
      warn("Error: a password is required to sign in.\n");
      return 1;
    }
    const login = await httpJson(io, `${baseUrl}${LOGIN_PATH}`, { body: { username: user, password } });
    if (login.error) {
      warn(`Error: ${login.error}\n`);
      return 1;
    }
    if (login.status === 401) {
      warn("Error: sign in failed: the username or password is incorrect.\n");
      return 1;
    }
    if (login.status !== 200) {
      warn(`Error: ${describeHttpFailure(login.status, login.payload, "sign in")}\n`);
      return 1;
    }
    const accessToken = login.payload && typeof login.payload.accessToken === "string" ? login.payload.accessToken : "";
    if (!accessToken) {
      warn("Error: sign in failed: the API did not return an access token.\n");
      return 1;
    }
    token = accessToken;
  }

  const requestBody = buildRequest({ project, environment, ownerTeam, hostname, hostIp, services, dependsOn });

  const preview = await httpJson(io, `${baseUrl}${PREVIEW_PATH}`, { token, body: requestBody });
  if (preview.error) {
    warn(`Error: ${preview.error}\n`);
    return 1;
  }
  if (preview.status !== 200) {
    warn(`Error: ${describeHttpFailure(preview.status, preview.payload, "preview the scan")}\n`);
    return 1;
  }
  const answer = asAnswer(preview.payload);
  if (!answer) {
    warn("Error: the API returned an unexpected preview answer.\n");
    return 1;
  }

  out("\n");
  out(formatTable(answerRows(answer, services, hostIp)));
  out("\n");
  for (const server of answer.servers) {
    out(`Server ${clean(server.hostname)} (${clean(server.ipAddress)}): ${clean(server.state)}\n`);
  }
  for (const app of answer.applications) {
    out(`Application ${clean(app.appCode)} (${clean(app.appName)}): ${clean(app.state)}\n`);
  }
  for (const line of notes) warn(`${line}\n`);
  for (const line of loopbackWarnings(services)) warn(`${line}\n`);
  for (const line of probeAllowedWarnings(answer)) warn(`${line}\n`);

  const conflicts = collectConflicts(answer);
  if (answer.canApply === false || conflicts.length > 0) {
    for (const line of conflicts) warn(`${line}\n`);
    warn("Error: the scan has conflicts and was not applied.\n");
    return 1;
  }

  const confirmation = await input.question("Apply this scan to AuditNode? [y/N] ");
  const choice = confirmation === null ? "" : confirmation.trim().toLowerCase();
  if (choice !== "y" && choice !== "yes") {
    out("Nothing was saved.\n");
    return 0;
  }

  const apply = await httpJson(io, `${baseUrl}${SCAN_PATH}`, { token, body: requestBody });
  if (apply.error) {
    warn(`Error: ${apply.error}\n`);
    return 1;
  }
  if (apply.status === 409) {
    const conflictAnswer = asAnswer(apply.payload?.scan);
    const lines = conflictAnswer ? collectConflicts(conflictAnswer) : [];
    for (const line of lines) warn(`${line}\n`);
    if (lines.length === 0) {
      const title = apply.payload && typeof apply.payload.title === "string" ? apply.payload.title : "the scan conflicts with the catalog";
      warn(`Conflict: ${clean(title)}\n`);
    }
    warn("Error: the scan has conflicts and was not applied.\n");
    return 1;
  }
  if (apply.status === 200) {
    const applied = asAnswer(apply.payload);
    if (!applied) {
      warn("Error: the API returned an unexpected apply answer.\n");
      return 1;
    }
    out(`Scan applied: ${summarizeAnswer(applied)}.\n`);
    return 0;
  }
  warn(`Error: ${describeHttpFailure(apply.status, apply.payload, "apply the scan")}\n`);
  return 1;
}

/** Entry point: resolves to the process exit code; expected failures never throw. */
export async function main(argv = [], deps = {}) {
  const io = {
    cwd: deps.cwd ?? process.cwd(),
    env: deps.env ?? process.env,
    docker: deps.docker ?? ((args) => runDocker(args)),
    fetch: deps.fetch ?? globalThis.fetch,
    stdin: deps.stdin ?? process.stdin,
    stdout: deps.stdout ?? process.stdout,
    stderr: deps.stderr ?? process.stderr,
    networkInterfaces: deps.networkInterfaces ?? (() => os.networkInterfaces()),
    timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  };
  try {
    return await runScan(io, argv);
  } catch (error) {
    if (error instanceof InterruptedError) return 130;
    throw error;
  }
}

function realPath(value) {
  try {
    return realpathSync(value);
  } catch {
    return path.resolve(value);
  }
}

function isEntryPoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  const invoked = realPath(entry);
  const self = realPath(fileURLToPath(import.meta.url));
  return process.platform === "win32" ? invoked.toLowerCase() === self.toLowerCase() : invoked === self;
}

if (isEntryPoint()) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`Error: the project scan stopped unexpectedly (${clean(error?.name ?? "Error")}).\n`);
      process.exitCode = 1;
    },
  );
}
