// One command for the simulated live-status run: bring both stacks up, seed the three
// services, run the spec, then tear everything down. Credentials come from the same e2e
// environment the rest of the suite uses (source the e2e env file first).
import { execFileSync, spawnSync } from "node:child_process";

const suffix = process.env.E2E_SIM_SUFFIX ?? Date.now().toString(36);
const ports = {
  E2E_POSTGRES_PORT: "21432",
  E2E_BACKEND_PORT: "21000",
  E2E_BACKEND_PEER_PORT: "21001",
  E2E_FRONTEND_PORT: "21173",
  E2E_FRONTEND_IMAGE_PORT: "21174",
};
// The addresses of this run's own stack, and the flag that stops Playwright starting a second
// dev server. They follow process.env in the child environment, so they win over the shell and
// over a slot file, and the run can never test another stack.
const ownStack = {
  E2E_FRONTEND_URL: `http://127.0.0.1:${ports.E2E_FRONTEND_PORT}`,
  E2E_BACKEND_URL: `http://127.0.0.1:${ports.E2E_BACKEND_PORT}`,
  E2E_BACKEND_PEER_URL: `http://127.0.0.1:${ports.E2E_BACKEND_PEER_PORT}`,
  E2E_SKIP_WEBSERVER: "1",
};
const env = { ...process.env, ...ports, ...ownStack, E2E_SIM_SUFFIX: suffix };
const project = "auditnode-sim";

function docker(args) {
  execFileSync("docker", args, { stdio: "inherit", env });
} 

function npm(args) {
  const result = spawnSync("npx", args, { stdio: "inherit", env, shell: true });
  if (result.status !== 0) process.exitCode = result.status ?? 1;
  return result.status ?? 1;
} 

async function waitFor(url, label) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(`${label} did not answer at ${url}`);
} 

const services = ["postgres", "migrations", "schema-views", "backend", "backend-peer",
  "app-bootstrap", "frontend", "frontend-image", "frontend-image-ready"];

try {
  docker(["compose", "-f", "e2e/simulated/docker-compose.yml", "up", "-d", "--force-recreate"]);
  docker(["compose", "-p", project, "-f", "e2e/stack/docker-compose.yml",
    "-f", "e2e/simulated/backend-probe.override.yml", "up", "-d", "--build", "--force-recreate", ...services]);

  await waitFor(`${ownStack.E2E_BACKEND_URL}/health/ready`, "backend");
  await waitFor(`${ownStack.E2E_FRONTEND_URL}/`, "frontend");

  execFileSync("node", ["e2e/simulated/seed.mjs"], { stdio: "inherit", env });

  npm(["playwright", "test", "e2e/simulated/live-status.spec.ts", "--project=simulated", "--workers=1"]);
} finally {
  if (process.env.E2E_SIM_KEEP !== "1") {
    try { docker(["compose", "-p", project, "-f", "e2e/stack/docker-compose.yml",
      "-f", "e2e/simulated/backend-probe.override.yml", "down", "-v"]); } catch { /* already gone */ }
    try { docker(["compose", "-f", "e2e/simulated/docker-compose.yml", "down", "-v"]); } catch { /* already gone */ }
  }
} 
