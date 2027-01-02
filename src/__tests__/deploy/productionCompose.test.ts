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

type ComposeService = {
  image?: string;
  environment?: Record<string, string | null>;
  ports?: Array<{ host_ip?: string; published?: string; target?: number }>;
  mem_limit?: string | number;
  deploy?: { resources?: { limits?: { memory?: string | number } } };
};

type ComposeConfig = {
  services: Record<string, ComposeService>;
};

function requireFile(file: string): void {
  expect(existsSync(file), `${path.relative(projectRoot, file)} exists`).toBe(true);
}

/** A throwaway value shaped like the setting, so Compose interpolation has something to read. */
function placeholderFor(key: string): string {
  if (key === "AUDITNODE_BE_IMAGE") return "registry.example/auditnode-be:test";
  if (key === "AUDITNODE_FE_IMAGE") return "registry.example/auditnode-fe:test";
  if (/TRUSTED_PROXIES|SUBNET|CIDR/i.test(key)) return "172.30.0.0/24";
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
  requireFile(envExample);
  const environment: Record<string, string> = {};
  for (const line of readFileSync(envExample, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, key, value] = match;
    environment[key] = value.length > 0 ? value : placeholderFor(key);
  }
  expect(Object.keys(environment).length, "deploy/.env.example names the stack settings").toBeGreaterThan(0);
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
  for (const key of Object.keys(exampleEnvironment())) delete env[key];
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

  it("refuses to resolve when the signing secret is missing and names the variable", () => {
    const environment = exampleEnvironment();
    const signingKey = Object.keys(environment).find((key) => /SIGNING_KEY/.test(key));
    expect(signingKey, "deploy/.env.example names the identity signing key").toBeTruthy();
    delete environment[signingKey!];

    const result = runCompose([baseCompose, localVariant], environment);
    expect(result.status, "Compose refused the missing secret").not.toBe(0);
    expect(`${result.stdout}${result.stderr}`, "the error names the missing variable").toContain(signingKey!);
  });

  it("gives every service a memory limit and keeps the running total within 1 GB", () => {
    const config = composeJson([baseCompose, localVariant]);

    let total = 0;
    for (const [name, service] of Object.entries(config.services)) {
      const limit = memoryLimitBytes(service);
      expect(limit, `${name} declares a memory limit`).toBeGreaterThan(0);
      if (name !== "migrate") total += limit;
    }
    expect(total, "memory limit of the services running together").toBeLessThanOrEqual(1024 * 1024 * 1024);
  });

  it("tells the API to trust only the proxy for forwarded headers", () => {
    const config = composeJson([baseCompose, localVariant]);
    const entries = Object.entries(config.services.backend?.environment ?? {})
      .filter(([key]) => /^ReverseProxy__TrustedProxies(?:__|$)/i.test(key));

    expect(entries.length, "backend sets ReverseProxy:TrustedProxies").toBeGreaterThan(0);
    for (const [key, value] of entries) {
      const text = String(value ?? "");
      expect(text, `${key} is not empty`).not.toBe("");
      expect(text, `${key} does not trust every peer`).not.toBe("0.0.0.0/0");
      expect(text, `${key} does not trust every peer`).not.toBe("::/0");
      expect(text, `${key} is a single address or CIDR range`).toMatch(/^[0-9a-fA-F.:]+(\/\d+)?$/);
    }
  });
});
