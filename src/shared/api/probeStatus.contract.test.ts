import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The pinned OpenAPI artifact must describe the probe-status REST surface, and the app's REST
 * probe types must be derived from the generated contract instead of being mirrored by hand.
 *
 * The artifact is read from the file its metadata selects, so a regenerated pin is measured the
 * same way as the pinned one. Path parameter names are not pinned - only the shape of each route -
 * because ASP.NET Core follows the action's parameter name.
 */

type OpenApiOperation = {
  requestBody?: { content?: Record<string, { schema?: unknown }> };
  responses?: Record<string, { content?: Record<string, { schema?: unknown }> }>;
};

type OpenApiDocument = {
  paths: Record<string, Record<string, OpenApiOperation | undefined> & { parameters?: unknown }>;
  components?: { schemas?: Record<string, unknown> };
};

const projectRoot = process.cwd();

function readText(...segments: string[]): string {
  return readFileSync(path.resolve(projectRoot, ...segments), "utf8");
}

const metadata = JSON.parse(
  readText("contracts/openapi/auditnode-api-v1.metadata.json"),
) as { artifact: string };
const artifact = JSON.parse(
  readText("contracts/openapi", metadata.artifact),
) as OpenApiDocument;
const generatedContract = readText("src/shared/api/v1-contract.ts");
const probeTypes = readText("src/shared/api/probeStatusTypes.ts");

/** Finds the one pinned path whose template matches, without pinning the parameter name. */
function pinnedPath(pattern: RegExp): string | undefined {
  return Object.keys(artifact.paths).find((key) => pattern.test(key));
}

function serialize(value: unknown): string {
  return JSON.stringify(value ?? null);
}

describe("pinned OpenAPI probe-status contract", () => {
  it("pins the probe-status collection route that the status panel reads", () => {
    const operation = artifact.paths["/api/v1/probe-status"]?.get;

    expect(Object.keys(artifact.paths)).toContain("/api/v1/probe-status");
    expect(operation).toBeDefined();
    expect(serialize(operation?.responses?.["200"]?.content)).toContain("ProbeStatusDto");
  });

  it("pins the probe-status history route for one port mapping", () => {
    const key = pinnedPath(/^\/api\/v1\/probe-status\/\{[^}]+\}\/history$/);
    const operation = key === undefined ? undefined : artifact.paths[key]?.get;

    expect(key).toBeDefined();
    expect(operation).toBeDefined();
    expect(serialize(operation?.responses?.["200"]?.content)).toContain("ProbeStatusChangeDto");
  });

  it("pins the probe-status settings route with the update payload it accepts", () => {
    const key = pinnedPath(/^\/api\/v1\/probe-status\/\{[^}]+\}\/settings$/);
    const operation = key ? artifact.paths[key].put : undefined;

    expect(operation).toBeDefined();
    expect(serialize(operation?.requestBody)).toContain("UpdateProbeSettingsDto");
    expect(serialize(operation?.responses?.["200"]?.content)).toContain("ProbeStatusDto");
  });

  it("pins the probe-status schemas the routes reference", () => {
    const schemas = artifact.components?.schemas ?? {};

    expect(Object.keys(schemas)).toEqual(
      expect.arrayContaining(["ProbeStatusDto", "ProbeStatusChangeDto", "UpdateProbeSettingsDto"]),
    );
  });

  it("generates the same probe-status routes into the app contract", () => {
    const routes = (generatedContract.match(/^ {4}"(\/api\/v1\/probe-status[^"]*)": \{$/gm) ?? []).map(
      (line) =>
        line
          .trim()
          .replace(/^"/, "")
          .replace(/": \{$/, "")
          .replace(/\{[^}]+\}/g, "{id}"),
    );

    expect(routes).toEqual([
      "/api/v1/probe-status",
      "/api/v1/probe-status/{id}/history",
      "/api/v1/probe-status/{id}/settings",
    ]);
  });

  it("generates the probe-status schemas the app types are derived from", () => {
    const names = ["ProbeStatusDto", "ProbeStatusChangeDto", "UpdateProbeSettingsDto"];
    const generated = names.filter((name) =>
      new RegExp(`^ {8}${name}: \\{$`, "m").test(generatedContract),
    );

    expect(generated).toEqual(names);
  });

  it("derives the REST probe types from the generated contract", () => {
    const imports = (probeTypes.match(/^import[^;]*;$/gm) ?? []).map((line) =>
      line.replace(/\s+/g, " ").trim(),
    );
    const derived = ["ProbeStatusDto", "UpdateProbeSettingsDto"].filter((name) =>
      probeTypes.includes(`components["schemas"]["${name}"]`),
    );

    expect(imports.join("\n")).toMatch(
      /^import type \{ components \} from "(?:\.\/|@\/shared\/api\/)v1-contract";$/m,
    );
    expect(derived).toEqual(["ProbeStatusDto", "UpdateProbeSettingsDto"]);
  });

  it("keeps the hub event type, which the contract does not describe", () => {
    expect(probeTypes).toMatch(/export interface ProbeStatusChange\b/);
  });

  it("keeps the exports the app modules import", async () => {
    const module = await import("./probeStatusTypes");

    expect(module.PROBE_KINDS).toEqual({ TCP: "TCP", HTTP: "HTTP" });
    expect(module.PROBE_STATUSES).toEqual({ UNKNOWN: "UNKNOWN", UP: "UP", DOWN: "DOWN" });
    expect(typeof module.hasNeverBeenChecked).toBe("function");
  });
});
