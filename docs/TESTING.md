# Frontend testing and quality signals

## Local verification

Fast browser-independent tests:

    npm run test:ci

Coverage evidence:

    npm run test:coverage

Required frontend verification also includes npm run typecheck, npm run sync-api:check, and npm run build. Full-stack Playwright uses the Docker Compose stack under e2e/stack so PostgreSQL, two backend processes, the frontend, and the browser run together. The stack seeds its own identities; no external identity provider is required.

Coverage produces LCOV and a JSON summary. It is a diagnostic signal, not a percentage target. Generated API contracts and test files are excluded from product coverage.

## Live status on the simulated stack

`npm run e2e:simulated` (which runs `node e2e/simulated/run.mjs`) is the only suite that watches a real probe change a real screen. It:

1. Starts `e2e/simulated/docker-compose.yml`: three services on the pinned `10.213.77.0/24` network `auditnode-probe-net` - nginx on `10.213.77.11:80` and two node TCP listeners on `10.213.77.12:8081` and `10.213.77.13:9092`.
2. Starts the full stack from `e2e/stack/docker-compose.yml` plus `e2e/simulated/backend-probe.override.yml` as compose project `auditnode-sim` on fixed ports (PostgreSQL `21432`, backend `21000`, backend peer `21001`, frontend `21173`, frontend image `21174`), and waits for `/health/ready` on the backend and `/` on the frontend. The override puts only `backend` on the probe network, allows only `10.213.77.0/24`, and shortens the interval to 3 s with a 2 s timeout; the peer keeps the empty allow-list, so exactly one instance probes.
3. Seeds through the public API with `e2e/simulated/seed.mjs`: one datacenter, three servers, three applications, and probing switched on for each port mapping.
4. Runs `e2e/simulated/live-status.spec.ts` on the `simulated` project with one worker. The spec signs in as the owner, opens `/topology`, waits for the server status and the port 8081 dot to read `UP`, stops the simulated api container, expects the dot to become `DOWN` and the server status to stop reading `UP` within two probe intervals, then starts the container again and expects both back to `UP`.
5. Removes both stacks with their volumes unless `E2E_SIM_KEEP=1` is set. `E2E_SIM_SUFFIX` names the seeded rows, so a rerun does not collide with an earlier seed.

It needs a Docker daemon, the images the two compose files build and pull, `npx playwright install chromium`, the fifteen stack variables the compose files read from the calling shell - `E2E_DB_USERNAME`, `E2E_DB_PASSWORD`, `E2E_IDENTITY_SIGNING_KEY`, and the twelve actor credentials `E2E_SYSTEM_ADMIN_USERNAME`, `E2E_SYSTEM_ADMIN_PASSWORD`, `E2E_OWNER_USERNAME`, `E2E_OWNER_PASSWORD`, `E2E_WORKSPACE_ADMIN_USERNAME`, `E2E_WORKSPACE_ADMIN_PASSWORD`, `E2E_LABEL_AUDITOR_USERNAME`, `E2E_LABEL_AUDITOR_PASSWORD`, `E2E_FRAME_AUDITOR_USERNAME`, `E2E_FRAME_AUDITOR_PASSWORD`, `E2E_VIEWER_USERNAME`, `E2E_VIEWER_PASSWORD` (`e2e/stack/README.md` describes each; `E2E_OWNER_USERNAME` and `E2E_OWNER_PASSWORD` drive both the seed and the sign-in) - and the ports above free. `run.mjs` itself sets `E2E_FRONTEND_URL`, `E2E_BACKEND_URL`, `E2E_BACKEND_PEER_URL` and `E2E_SKIP_WEBSERVER=1` for the Playwright process from the ports above, so no address, port or stack flag has to be exported. It also stops and starts a container, so run it when the probe path itself changes - the prober, the hub, the store or a status view - and not on every pull request. The cheaper layers cover the rest: the store, the hub and the view helpers under `npm run test:ci`, and the settings panel against a mocked API in `e2e/mocked/probe-settings.spec.ts` (`npm run test:e2e:mocked`).

## Sonar configuration

Sonar analysis is disabled by default. Enable it with these repository settings:

- Variable SONAR_ENABLED=true
- Variable SONAR_HOST_URL
- Variable SONAR_PROJECT_KEY
- Optional variable SONAR_ORGANIZATION for SonarCloud
- Secret SONAR_TOKEN

The workflow supports SonarQube Server and SonarCloud. When enabled, it analyzes only after Vitest, type checking, OpenAPI verification, and the production build succeed, and it waits for the server-side quality gate.

Initial server-side policy:

- New blocker issues: zero
- New critical issues: zero
- Security hotspots: review required
- Coverage and duplication: report only until a stable baseline exists

## Release contract evidence

The pinned release workflow captures OpenAPI from the exact backend SHA exercised by Docker full-stack E2E. It binds the artifact to that SHA with checksum metadata, verifies frontend generation, and compares it with the explicitly selected previous frontend release baseline.

OpenAPI breaking-change analysis is report-only in Phase 5. It must not become blocking until false positives are calibrated and the independent-release compatibility policy is approved.

## Docker performance baseline

Phase 6 performance checks live under `performance/` and run only against the disposable Docker E2E stack. The approved dataset contains 10,000 resources across ten synthetic owners. `smoke`, `baseline`, and `stress` profiles publish k6 summaries; latency is report-only for the first three comparable runs.

Only functional contract failures and cross-owner disclosure fail the initial job. The suite is manual through `performance.yml`, is not a pull-request gate, and must never target staging or production.
