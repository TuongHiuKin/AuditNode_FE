import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const projectRoot = process.cwd();
const packageJsonPath = path.resolve(projectRoot, "package.json");
const workflowPath = path.resolve(projectRoot, ".github/workflows/frontend-ci.yml");

type PackageManifest = {
  scripts?: Record<string, string>;
};

type WorkflowStep = {
  name: string;
  body: string[];
};

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

/**
 * Splits a workflow's `steps:` list into one block of lines per step, so a
 * command can be attributed to the step that runs it.
 */
function workflowSteps(source: string): WorkflowStep[] {
  const steps: WorkflowStep[] = [];
  let current: WorkflowStep | null = null;

  for (const line of source.split(/\r?\n/)) {
    const start = /^\s+- name:\s*(.+?)\s*$/.exec(line);
    if (start) {
      current = { name: start[1], body: [] };
      steps.push(current);
      continue;
    }
    current?.body.push(line);
  }

  return steps;
}

/** Index of the step that runs a command, or -1 when no step does. */
function stepIndexRunning(steps: WorkflowStep[], command: RegExp): number {
  return steps.findIndex((step) =>
    step.body.some((line) => !/^\s*#/.test(line) && command.test(line)),
  );
}

describe("ESLint gate", () => {
  it("declares a lint script that runs ESLint", () => {
    const { scripts } = readJson<PackageManifest>(packageJsonPath);
    const lint = scripts?.lint;

    expect(lint, 'package.json declares a "lint" script').toBeTruthy();
    expect(lint).toMatch(/\beslint\b/);
  });

  it("runs the lint script in frontend-ci.yml before the typecheck", () => {
    const steps = workflowSteps(readFileSync(workflowPath, "utf8"));
    const lintStep = stepIndexRunning(steps, /\bnpm run lint\b/);
    const typecheckStep = stepIndexRunning(steps, /\bnpm run typecheck\b/);

    expect(lintStep, 'frontend-ci.yml has a step that runs "npm run lint"').toBeGreaterThanOrEqual(0);
    expect(steps[lintStep]?.name, "the lint step is named after ESLint").toMatch(/eslint/i);
    expect(typecheckStep, 'frontend-ci.yml has a step that runs "npm run typecheck"').toBeGreaterThanOrEqual(0);
    expect(lintStep, "the lint step comes before the typecheck").toBeLessThan(typecheckStep);
  });
});
