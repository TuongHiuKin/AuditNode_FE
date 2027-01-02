import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The production Compose stack under `deploy/` is configuration, so its contract is checked with
 * the real Compose parser: the resolved model of each variant decides which ports are published,
 * which settings are required and how much memory each service may use.
 *
 * `docker compose config` parses and interpolates without a running daemon, so these checks run
 * in the unit suite on every pull request.
 */
const projectRoot = process.cwd();
const deployDir = path.resolve(projectRoot, "deploy");
const baseCompose = path.join(deployDir, "docker-compose.yml");
const localVariant = path.join(deployDir, "docker-compose.local.yml");
const tunnelVariant = path.join(deployDir, "docker-compose.tunnel.yml");
const envExample = path.join(deployDir, ".env.example");

const ONE_GIGABYTE = 1024 ** 3;

type NetworkAttachment = { ipv4_address?: string; ipv6_address?: string } | null;

type ComposeService = {
  environment?: Record<string, string | null>;
  networks?: Record<string, NetworkAttachment>;
  ports?: Array<{ host_ip?: string; published?: string; target?: number }>;
  mem_limit?: string | number;
  deploy?: { resources?: { limits?: { memory?: string | number } } };
};

type ComposeConfig = {
  services: Record<string, ComposeService>;
};

const VARIANTS = [
  ["local", [baseCompose, localVariant]],
  ["tunnel", [baseCompose, tunnelVariant]],
] as const;

function requireFile(file: string): void {
  expect(existsSync(file), `${path.relative(projectRoot, file)} exists`).toBe(true);
}

/** Every `KEY=value` line `deploy/.env.example` ships, value as written. */
function exampleEntries(): Array<{ key: string; value: string }> {
  requireFile(envExample);
  const entries: Array<{ key: string; value: string }> = [];
  for (const line of readFileSync(envExample, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) entries.push({ key: match[1], value: match[2] });
  }
  expect(entries.length, "deploy/.env.example names the stack settings").toBeGreaterThan(0);
  return entries;
}

/** A throwaway value shaped like the setting, so Compose interpolation has something to read. */
function placeholderFor(key: string): string {
  if (key === "AUDITNODE_BE_IMAGE") return "registry.example/auditnode-be:test";
  if (key === "AUDITNODE_FE_IMAGE") return "registry.example/auditnode-fe:test";
  if (/TRUSTED_PROXIES|SUBNET|CIDR/i.test(key)) return "172.30.0.0/24";
  if (/(?:^|_)(?:IP|ADDRESS)$/i.test(key)) return "172.30.0.10";
  if (/PASSWORD/i.test(key)) return "Test-only-password-1";
  if (/SIGNING_KEY|SECRET|TOKEN/i.test(key)) return "t".repeat(64);
  return `test-${key.toLowerCase()}`;
}

/**
 * Every variable `deploy/.env.example` names, ready to hand to Compose: a documented non-empty
 * value is kept, an empty one is filled with a throwaway placeholder. Names the example does not
 * list are left to Compose to refuse.
 */
function exampleEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const { key, value } of exampleEntries()) {
    environment[key] = value.length > 0 ? value : placeholderFor(key);
  }
  return environment;
}

function runCompose(files: string[], environment: Record<string, string>) {
  for (const file of files) requireFile(file);

  // An empty --env-file replaces the project directory's own `.env`, so a developer's real
  // settings never change the answer, and the inherited shell is relieved of the same names.
  const scratch = mkdtempSync(path.join(os.tmpdir(), "auditnode-deploy-config-"));
  const emptyEnvFile = path.join(scratch, "empty.env");
  writeFileSync(emptyEnvFile, "");

  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const { key } of exampleEntries()) delete env[key];
  Object.assign(env, environment);

  return spawnSync(
    "docker",
    [
      "compose",
      ...files.flatMap((file) => ["-f", file]),
      "--env-file",
      emptyEnvFile,
      "config",
      "--format",
      "json",
    ],
    { cwd: projectRoot, env, encoding: "utf8" },
  );
}

function composeJson(files: string[], environment?: Record<string, string>): ComposeConfig {
  for (const file of files) requireFile(file);
  const result = runCompose(files, environment ?? exampleEnvironment());
  expect(result.status, `docker compose config failed: ${result.stderr}`).toBe(0);
  return JSON.parse(String(result.stdout)) as ComposeConfig;
}

function publishers(config: ComposeConfig): string[] {
  return Object.entries(config.services)
    .filter(([, service]) => (service.ports ?? []).length > 0)
    .map(([name]) => name);
}

function memoryLimitBytes(service: ComposeService): number {
  const raw = service.mem_limit ?? service.deploy?.resources?.limits?.memory;
  const value = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(value) ? value : 0;
}

function expectComposeRefuses(
  files: string[],
  environment: Record<string, string>,
  key: string,
  variant: string,
): void {
  const missing = { ...environment };
  delete missing[key];
  const result = runCompose(files, missing);
  expect(result.status, `${variant}: Compose refuses when ${key} is missing`).not.toBe(0);
  expect(`${result.stdout}${result.stderr}`, `${variant}: the refusal names ${key}`).toContain(key);
}

describe("deploy stack: production Compose files", () => {
  it("publishes a host port only for the proxy in the local variant, on loopback", () => {
    const config = composeJson([baseCompose, localVariant]);

    expect(Object.keys(config.services)).toEqual(
      expect.arrayContaining(["proxy", "frontend", "backend", "postgres", "migrate"]),
    );
    expect(publishers(config), "only the proxy publishes a port in the local variant").toEqual(["proxy"]);
    for (const port of config.services.proxy.ports ?? []) {
      expect(port.host_ip, "the local variant listens on 127.0.0.1 only").toBe("127.0.0.1");
    }
  });

  it("publishes no host port in the tunnel variant", () => {
    const config = composeJson([baseCompose, tunnelVariant]);

    expect(Object.keys(config.services), "the tunnel variant carries cloudflared").toContain("cloudflared");
    expect(publishers(config), "no service publishes a port in the tunnel variant").toEqual([]);
  });

  it("lists the secret settings in deploy/.env.example with empty values", () => {
    const secrets = exampleEntries().filter(({ key }) => /PASSWORD|SECRET|TOKEN|SIGNING_KEY/i.test(key));
    expect(secrets.length, "deploy/.env.example names the secret settings").toBeGreaterThan(0);
    for (const { key, value } of secrets) {
      expect(value, `${key} carries no usable value`).toBe("");
    }
  });

  it("refuses to resolve when a required local setting is missing and names the variable", () => {
    const environment = exampleEnvironment();
    const keys = Object.keys(environment);
    const signingKey = keys.find((key) => /SIGNING_KEY/.test(key));
    expect(signingKey, "deploy/.env.example names the identity signing key").toBeTruthy();
    const databasePassword = keys.find((key) => /(?:DB|DATABASE|POSTGRES)_PASSWORD/i.test(key));
    expect(databasePassword, "deploy/.env.example names the database password").toBeTruthy();

    for (const key of [signingKey!, databasePassword!, "AUDITNODE_BE_IMAGE", "AUDITNODE_FE_IMAGE"]) {
      expect(keys, `deploy/.env.example names ${key}`).toContain(key);
      expectComposeRefuses([baseCompose, localVariant], environment, key, "local");
    }
  });

  it("refuses to resolve when the tunnel token is missing in the tunnel variant and names the variable", () => {
    const environment = exampleEnvironment();
    const tunnelToken = Object.keys(environment).find((key) => /TUNNEL_TOKEN|CLOUDFLARE.*TOKEN/i.test(key));
    expect(tunnelToken, "deploy/.env.example names the tunnel token").toBeTruthy();
    expectComposeRefuses([baseCompose, tunnelVariant], environment, tunnelToken!, "tunnel");
  });

  it("gives every service a memory limit and keeps the running total within 1 GB in both variants", () => {
    for (const [variant, files] of VARIANTS) {
      const config = composeJson([...files]);
      let total = 0;
      for (const [name, service] of Object.entries(config.services)) {
        const limit = memoryLimitBytes(service);
        expect(limit, `${variant}: ${name} declares a memory limit`).toBeGreaterThan(0);
        if (name !== "migrate") total += limit;
      }
      expect(total, `${variant}: memory limit of the services running together`).toBeLessThanOrEqual(ONE_GIGABYTE);
    }
  });

  it("tells the API to trust only the proxy's fixed address on the network it shares with the backend", () => {
    for (const [variant, files] of VARIANTS) {
      const config = composeJson([...files]);
      const backend = config.services.backend;
      const proxy = config.services.proxy;
      expect(backend, `${variant}: backend service`).toBeTruthy();
      expect(proxy, `${variant}: proxy service`).toBeTruthy();

      const entries = Object.entries(backend!.environment ?? {})
        .filter(([key]) => /^ReverseProxy__TrustedProxies(?:__|$)/i.test(key))
        .map(([, value]) => String(value ?? ""));
      expect(entries, `${variant}: one ReverseProxy:TrustedProxies entry`).toHaveLength(1);
      const trusted = entries[0];
      expect(trusted, `${variant}: the trusted proxy is a single address, not a range`).toMatch(
        /^\d{1,3}(?:\.\d{1,3}){3}$/,
      );

      const proxyNetworks = proxy!.networks ?? {};
      const shared = Object.keys(proxyNetworks).filter((name) => name in (backend!.networks ?? {}));
      expect(shared.length, `${variant}: proxy and backend share a network`).toBeGreaterThan(0);
      const proxyAddresses = shared
        .map((name) => proxyNetworks[name])
        .map((attachment: NetworkAttachment) => attachment?.ipv4_address ?? attachment?.ipv6_address ?? "");
      expect(
        proxyAddresses,
        `${variant}: the trusted address is the proxy's fixed address on the shared network`,
      ).toContain(trusted);
    }
  });
});
