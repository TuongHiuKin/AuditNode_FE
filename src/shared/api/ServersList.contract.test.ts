import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Contract test for `GET /api/v1/Servers` against the committed OpenAPI artifact
 * (`contracts/openapi/auditnode-api-v1.json`, written by `npm run capture-openapi`).
 *
 * The artifact is generated from the backend, so this file reads it and checks the shapes
 * the frontend already depends on. The field list comes from the code that reads the
 * response:
 *
 *   page envelope  src/shared/api/pagedList.ts (`items`, `nextCursor`)
 *                  src/features/catalog/api/catalogApi.ts (`hasNextPage`)
 *   row            src/features/inventory/components/ServerTable.tsx (columns, status badge,
 *                  action buttons, deployed-applications panel)
 *                  src/shared/utils/inventoryExport.ts (`datacenter` read as a string, line 94)
 *   capabilities   src/shared/catalog/types.ts (`CatalogCapabilities`)
 *
 * Members the app only reaches through an `as any` cast (`provider`, `datacenter.id`) and
 * optional ones it defaults (`labels[].colorHex`) are left out: the artifact declares no
 * such member, so a rule here would fail without a backend change and pin nothing about
 * this response.
 */

const CONTRACT_PATH = path.resolve(process.cwd(), "contracts/openapi/auditnode-api-v1.json");
const ROUTE = "/api/v1/Servers";

type JsonSchema = {
  $ref?: string;
  type?: string | string[];
  format?: string;
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
};

type OpenApiDocument = {
  paths: Record<
    string,
    Record<string, {
      responses?: Record<string, { content?: Record<string, { schema?: JsonSchema }> }>;
    }>
  >;
  components: { schemas: Record<string, JsonSchema> };
};

function readContract(): OpenApiDocument {
  return JSON.parse(readFileSync(CONTRACT_PATH, "utf8")) as OpenApiDocument;
}

/** Follows local `#/components/...` references until the schema is concrete. */
function deref(document: OpenApiDocument, schema: JsonSchema | undefined): JsonSchema {
  let current = schema;
  const followed = new Set<string>();
  while (current?.$ref) {
    if (followed.has(current.$ref)) throw new Error(`circular $ref ${current.$ref}`);
    followed.add(current.$ref);
    const target = current.$ref
      .replace(/^#\//, "")
      .split("/")
      .reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], document);
    if (!target) throw new Error(`unresolved $ref ${current.$ref}`);
    current = target as JsonSchema;
  }
  return current ?? {};
}

function pageSchema(document: OpenApiDocument): JsonSchema {
  const schema = document.paths[ROUTE]?.get?.responses?.["200"]?.content?.["application/json"]?.schema;
  if (!schema) throw new Error(`the artifact has no 200 application/json response for GET ${ROUTE}`);
  return deref(document, schema);
}

function rowSchema(document: OpenApiDocument): JsonSchema {
  const list = deref(document, pageSchema(document).properties?.items);
  const row = list.items;
  if (!row) throw new Error(`the page envelope's \`items\` of GET ${ROUTE} is not an array`);
  return deref(document, row);
}

/**
 * One short word for a field's type, so a failure reads as a list of differences:
 * `string`, `null|string`, `array<object>`, `enum(editor|owner|viewer)`, `missing`.
 */
function shapeOf(document: OpenApiDocument, schema: JsonSchema | undefined): string {
  if (!schema) return "missing";
  const resolved = deref(document, schema);
  if (resolved.enum) return `enum(${resolved.enum.map(String).sort().join("|")})`;

  const declared = resolved.type === undefined
    ? []
    : Array.isArray(resolved.type) ? resolved.type : [resolved.type];
  if (declared.length === 0) return "any";

  return [...declared]
    .sort()
    .map((type) => (type === "array" ? `array<${shapeOf(document, resolved.items)}>` : type))
    .join("|");
}

/** `field: shape` for every property below `schema`, sorted by name. */
function memberShapes(document: OpenApiDocument, schema: JsonSchema | undefined): string[] {
  return Object.entries(deref(document, schema).properties ?? {})
    .map(([name, child]) => `${name}: ${shapeOf(document, child)}`)
    .sort();
}

describe("GET /api/v1/Servers contract", () => {
  it("publishes the page envelope the list helpers walk", () => {
    const document = readContract();
    const page = pageSchema(document);
    const envelope = ["items", "nextCursor", "hasNextPage"].map(
      (field) => `${field}: ${shapeOf(document, page.properties?.[field])}`,
    );

    expect(envelope).toEqual([
      "items: array<object>",
      "nextCursor: null|string",
      "hasNextPage: boolean",
    ]);
  });

  it("keeps every server row field the inventory table reads, with a compatible type", () => {
    const document = readContract();
    const row = rowSchema(document);
    const expected: Array<[string, string]> = [
      ["id", "string"],
      ["ipAddress", "string"],
      ["hostname", "string"],
      ["osType", "string"],
      ["environment", "string"],
      ["status", "string"],
      ["datacenter", "string"],
      ["datacenterId", "string"],
      ["ownerUserId", "string"],
      ["effectivePermission", "enum(editor|owner|viewer)"],
      ["sharedLabelIds", "array<string>"],
      ["labels", "array<object>"],
      ["applications", "array<object>"],
      ["capabilities", "object"],
    ];

    const differences = expected
      .map(([field, wanted]) => {
        const found = shapeOf(document, row.properties?.[field]);
        return found === wanted ? null : `${field}: ${found} (expected ${wanted})`;
      })
      .filter((entry): entry is string => entry !== null);

    expect(differences).toEqual([]);
  });

  it("identifies a server, its datacenter and its shares by uuid", () => {
    const document = readContract();
    const row = rowSchema(document);
    const notUuid = ["id", "datacenterId"].filter(
      (field) => deref(document, row.properties?.[field]).format !== "uuid",
    );
    if (deref(document, deref(document, row.properties?.sharedLabelIds).items).format !== "uuid") {
      notUuid.push("sharedLabelIds[]");
    }

    expect(notUuid).toEqual([]);
  });

  it("keeps the label members the badges and the label filter read", () => {
    const document = readContract();
    const labels = memberShapes(document, deref(document, rowSchema(document).properties?.labels).items);

    expect(labels).toEqual(expect.arrayContaining(["key: string", "value: string"]));
  });

  it("keeps the deployment columns the expanded row renders", () => {
    const document = readContract();
    const deployments = memberShapes(
      document,
      deref(document, rowSchema(document).properties?.applications).items,
    );

    expect(deployments).toEqual(expect.arrayContaining([
      "id: string",
      "appCode: string",
      "appName: string",
      "portNumber: integer|string",
      "protocol: string",
    ]));
  });

  it("keeps the capability flags the action buttons gate on", () => {
    const document = readContract();
    const capabilities = memberShapes(document, rowSchema(document).properties?.capabilities);

    expect(capabilities).toEqual(expect.arrayContaining([
      "canRead: boolean",
      "canEditProperties: boolean",
      "canCreate: boolean",
      "canDelete: boolean",
      "canChangeLabels: boolean",
      "canChangeOwner: boolean",
      "canManageGrants: boolean",
    ]));
  });
});
