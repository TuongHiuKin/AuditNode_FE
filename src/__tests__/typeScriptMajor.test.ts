import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const projectRoot = process.cwd();
const packageJsonPath = path.resolve(projectRoot, "package.json");
const dependabotPath = path.resolve(projectRoot, ".github/dependabot.yml");
const generatorManifestPath = path.resolve(
  projectRoot,
  "node_modules/openapi-typescript/package.json",
);

type PackageManifest = {
  devDependencies?: Record<string, string>;
  overrides?: Record<string, Record<string, string>>;
};

type GeneratorManifest = {
  peerDependencies?: Record<string, string>;
};

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

function majorOf(range: string): number {
  const match = /(\d+)/.exec(range);
  if (!match) throw new Error(`Cannot read a major version from "${range}".`);
  return Number(match[1]);
}

/**
 * Splits the `updates:` list of dependabot.yml into one block of lines per
 * entry, so a rule can be attributed to the entry that declares it.
 */
function updateEntries(source: string): string[][] {
  const entries: string[][] = [];
  let current: string[] | null = null;

  for (const line of source.split(/\r?\n/)) {
    if (/^\s*-\s+package-ecosystem:/.test(line)) {
      current = [line];
      entries.push(current);
      continue;
    }
    current?.push(line);
  }

  return entries;
}

function npmEntryAtRoot(source: string): string[] {
  const entry = updateEntries(source).find(
    (lines) =>
      lines.some((line) => /package-ecosystem:\s*"?npm"?\s*$/.test(line)) &&
      lines.some((line) => /^\s+directory:\s*"?\/"?\s*$/.test(line)),
  );

  if (!entry) throw new Error('No "npm" update entry for directory "/" in dependabot.yml.');
  return entry;
}

/** Maps each `ignore:` item's `dependency-name` to its block of lines. */
function ignoreItems(entry: string[]): Map<string, string[]> {
  const items = new Map<string, string[]>();
  let current: string[] | null = null;

  for (const line of entry) {
    const start = /^\s*-\s+dependency-name:\s*"?([^"\s]+)"?\s*$/.exec(line);
    if (start) {
      current = [line];
      items.set(start[1], current);
      continue;
    }
    current?.push(line);
  }

  return items;
}

function commentLines(entry: string[]): string[] {
  return entry.filter((line) => /^\s*#/.test(line));
}

describe("root TypeScript major", () => {
  it("holds the root package on the TypeScript 6 major", () => {
    const { devDependencies } = readJson<PackageManifest>(packageJsonPath);
    const declared = devDependencies?.typescript;

    expect(declared, "package.json declares typescript in devDependencies").toBeTruthy();
    expect(majorOf(declared as string)).toBe(6);
  });

  it("routes the OpenAPI generator's TypeScript peer to the root compiler", () => {
    const { overrides } = readJson<PackageManifest>(packageJsonPath);

    expect(overrides?.["openapi-typescript"]?.typescript).toBe("$typescript");
  });

  it("stops Dependabot from moving the root TypeScript major", () => {
    const entry = npmEntryAtRoot(readFileSync(dependabotPath, "utf8"));
    const item = ignoreItems(entry).get("typescript");

    expect(item, 'the npm entry for "/" ignores the typescript dependency').toBeDefined();
    expect(item?.join("\n")).toMatch(/version-update:semver-major/);
  });

  it("records the upstream peer range that keeps the major held", () => {
    const entry = npmEntryAtRoot(readFileSync(dependabotPath, "utf8"));
    const generator = readJson<GeneratorManifest>(generatorManifestPath);
    const peer = generator.peerDependencies?.typescript;

    expect(peer, "openapi-typescript declares a typescript peer").toBeTruthy();

    const reason = commentLines(entry)
      .filter((line) => /typescript/i.test(line))
      .join("\n");

    expect(reason, 'a comment in the npm entry for "/" names typescript').not.toBe("");
    expect(reason).toContain(`^${majorOf(peer as string)}`);
  });
});
