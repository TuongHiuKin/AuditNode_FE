import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const projectRoot = process.cwd();
const workflowsDir = path.resolve(projectRoot, ".github/workflows");
const releaseWorkflowPath = path.resolve(workflowsDir, "pinned-release.yml");
const composePath = path.resolve(projectRoot, "e2e/stack/docker-compose.yml");
const lockfilePath = path.resolve(projectRoot, "package-lock.json");

type Lockfile = {
  packages?: Record<string, { version?: string }>;
};

type WorkflowJob = {
  id: string;
  lines: string[];
};

type WorkflowStep = {
  name: string;
  body: string[];
};

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

function readLines(file: string): string[] {
  return readFileSync(file, "utf8").split(/\r?\n/);
}

/**
 * Splits the `jobs:` block into one block of lines per job, so a job-level
 * key such as `needs:` or `permissions:` is attributed to its job.
 */
function workflowJobs(source: string): WorkflowJob[] {
  const jobs: WorkflowJob[] = [];
  let inJobs = false;
  let current: WorkflowJob | null = null;

  for (const line of source.split(/\r?\n/)) {
    if (/^jobs:\s*$/.test(line)) {
      inJobs = true;
      continue;
    }
    if (!inJobs) continue;
    if (/^\S/.test(line)) {
      inJobs = false;
      current = null;
      continue;
    }
    const start = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (start) {
      current = { id: start[1], lines: [] };
      jobs.push(current);
      continue;
    }
    current?.lines.push(line);
  }

  return jobs;
}

/** Splits a workflow's `steps:` list into one block of lines per step. */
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

function jobNeeds(job: WorkflowJob): string[] {
  const needs: string[] = [];

  for (let index = 0; index < job.lines.length; index += 1) {
    const line = job.lines[index];
    const inline = /^ {4}needs:\s*(.+?)\s*$/.exec(line);
    if (inline) {
      const value = inline[1].replace(/^\[|\]$/g, "");
      needs.push(...value.split(",").map((item) => item.trim().replace(/^["']|["']$/g, "")).filter(Boolean));
      continue;
    }
    if (/^ {4}needs:\s*$/.test(line)) {
      for (let inner = index + 1; inner < job.lines.length; inner += 1) {
        const item = /^\s+-\s*(.+?)\s*$/.exec(job.lines[inner]);
        if (!item) break;
        needs.push(item[1].replace(/^["']|["']$/g, ""));
      }
    }
  }

  return needs;
}

/** Job ids (or `workflow`) that hold a `packages: write` permission. */
function packagesWriteHolders(source: string): string[] {
  const lines = source.split(/\r?\n/);
  const holders: string[] = [];
  const jobsStart = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  const top = lines.slice(0, jobsStart === -1 ? lines.length : jobsStart);

  let inTopPermissions = false;
  for (const line of top) {
    if (/^permissions:\s*$/.test(line)) {
      inTopPermissions = true;
      continue;
    }
    if (/^\S/.test(line)) {
      inTopPermissions = false;
    }
    if (inTopPermissions && /^\s+packages:\s*write\b/.test(line)) {
      holders.push("workflow");
    }
  }

  for (const job of workflowJobs(source)) {
    if (job.lines.some((line) => /^\s+packages:\s*write\b/.test(line))) {
      holders.push(job.id);
    }
  }

  return holders;
}

/** Lines of one service block inside the Compose file's `services:` section. */
function composeService(source: string, serviceName: string): string[] {
  const lines = source.split(/\r?\n/);
  const servicesStart = lines.findIndex((line) => /^services:\s*$/.test(line));
  if (servicesStart === -1) return [];

  const block: string[] = [];
  let current: string | null = null;
  for (let index = servicesStart + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\S/.test(line)) break;
    const start = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (start) {
      current = start[1];
      continue;
    }
    if (current === serviceName) block.push(line);
  }

  return block;
}

function lockedPlaywrightVersion(): string {
  const lock = readJson<Lockfile>(lockfilePath);
  const version = lock.packages?.["node_modules/@playwright/test"]?.version;
  expect(version, "package-lock.json locks @playwright/test").toBeTruthy();
  return version as string;
}

describe("Pinned release workflow", () => {
  it("pins every workflow action to an action name and a full commit SHA", () => {
    const workflowFiles = readdirSync(workflowsDir).filter((file) => /\.ya?ml$/.test(file));
    expect(workflowFiles.length).toBeGreaterThan(0);

    const offenders: string[] = [];
    for (const file of workflowFiles) {
      readLines(path.join(workflowsDir, file)).forEach((line, index) => {
        const match = /^\s*(?:-\s*)?uses:\s*(.+?)\s*$/.exec(line);
        if (!match) return;
        const reference = match[1].replace(/\s+#.*$/, "");
        if (reference.startsWith("./")) return;
        if (!/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+@[0-9a-f]{40}$/.test(reference)) {
          offenders.push(`${file}:${index + 1} ${reference}`);
        }
      });
    }

    expect(offenders).toEqual([]);
  });

  it("makes the publish job depend on the full-stack gate", () => {
    const source = readFileSync(releaseWorkflowPath, "utf8");
    const jobs = workflowJobs(source);
    const gate = jobs.find((job) => job.lines.some((line) => /--exit-code-from playwright\b/.test(line)));
    const publish = jobs.find((job) => job.id === "publish-images");

    expect(gate, "a job runs the pinned full-stack Compose suite").toBeTruthy();
    expect(publish, "the workflow declares a publish-images job").toBeTruthy();
    expect(jobNeeds(publish as WorkflowJob)).toContain((gate as WorkflowJob).id);
  });

  it("grants packages: write to the publish job only", () => {
    const source = readFileSync(releaseWorkflowPath, "utf8");

    expect(packagesWriteHolders(source)).toEqual(["publish-images"]);
  });

  it("checks out the backend repository without a separate read token", () => {
    const source = readFileSync(releaseWorkflowPath, "utf8");
    const backendCheckouts = workflowSteps(source).filter((step) =>
      step.body.some((line) => /^\s*path:\s*AuditNode\.Backend\s*$/.test(line)),
    );
    expect(backendCheckouts.length, "workflow checks out the pinned backend").toBeGreaterThan(0);

    const offenders = backendCheckouts
      .filter((step) => {
        const tokenLines = step.body.filter((line) => /^\s*token:/.test(line));
        return tokenLines.length > 0 && !tokenLines.some((line) => /github\.token/.test(line));
      })
      .map((step) => step.name);

    expect(offenders).toEqual([]);
  });

  it("runs the release Playwright service with the image matching the locked @playwright/test version", () => {
    const service = composeService(readFileSync(composePath, "utf8"), "playwright");
    const imageLine = service.find((line) => /^\s+image:\s*\S/.test(line));
    const image = imageLine ? imageLine.replace(/^\s+image:\s*/, "").replace(/\s+#.*$/, "").trim() : "";

    const match = /^mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-[a-z0-9]+$/.exec(image);
    expect(match, `playwright service image is "${image}"`).toBeTruthy();
    expect((match as RegExpExecArray)[1]).toBe(lockedPlaywrightVersion());
  });

  it("gives the release Playwright service the published frontend image URL", () => {
    const service = composeService(readFileSync(composePath, "utf8"), "playwright");
    const declared = service.some((line) => /^\s+E2E_FRONTEND_IMAGE_URL:\s*\S/.test(line));

    expect(declared, "playwright service environment sets E2E_FRONTEND_IMAGE_URL").toBe(true);
  });
});
