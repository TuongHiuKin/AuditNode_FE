import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The pinned OpenAPI artifact must describe the six create endpoints that report `201 Created`
 * and the `kind` filter on the external service list.
 *
 * The artifact is read from the file its metadata selects, so a regenerated pin is measured the
 * same way as the pinned one. Path parameter names are not pinned - only the shape of each
 * route - and `POST Datacenters` is kept as a guard because it still reports `200 OK`.
 */

type OpenApiParameter = {
  name?: string;
  in?: string;
};

type OpenApiOperation = {
  parameters?: OpenApiParameter[];
  responses?: Record<string, unknown>;
};

type OpenApiDocument = {
  paths: Record<string, Record<string, OpenApiOperation | undefined>>;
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

/** Finds the one pinned path whose template matches, without pinning the parameter name. */
function pinnedPath(pattern: RegExp): string | undefined {
  return Object.keys(artifact.paths).find((key) => pattern.test(key));
}

function postStatuses(pathPattern: RegExp): string[] {
  const key = pinnedPath(pathPattern);
  if (key === undefined) return [];
  return Object.keys(artifact.paths[key]?.post?.responses ?? {}).sort();
}

const createEndpoints: Array<[string, RegExp]> = [
  ["external services", /^\/api\/v1\/external-services$/],
  ["applications", /^\/api\/v1\/Applications$/],
  ["servers", /^\/api\/v1\/Servers$/],
  ["admin users", /^\/api\/v1\/admin\/users$/],
  ["admin user grants", /^\/api\/v1\/admin\/users\/\{[^}]+\}\/grants$/],
  ["registration", /^\/api\/v1\/auth\/register$/],
];

describe("pinned OpenAPI 201 create contract", () => {
  it.each(createEndpoints)("describes 201 and no 200 on POST %s", (_label, pattern) => {
    const statuses = postStatuses(pattern);

    expect(statuses).toContain("201");
    expect(statuses).not.toContain("200");
  });

  it("keeps 200 on POST Datacenters", () => {
    const statuses = postStatuses(/^\/api\/v1\/Datacenters$/);

    expect(statuses).toContain("200");
    expect(statuses).not.toContain("201");
  });

  it("pins the kind filter on the external service list", () => {
    const queryParameters = (artifact.paths["/api/v1/external-services"]?.get?.parameters ?? [])
      .filter((parameter) => parameter.in === "query")
      .map((parameter) => String(parameter.name))
      .sort();

    expect(queryParameters).toContain("kind");
  });
});
