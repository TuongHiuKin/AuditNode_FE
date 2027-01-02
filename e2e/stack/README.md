# AuditNode E2E stack

This stack boots PostgreSQL, a one-shot EF Core migration runner, Backend, and Frontend. The initializer uses the same `--migrate-only` path as production, so a clean E2E startup verifies the retained migration chain rather than bypassing it with `EnsureCreated`. The stack intentionally has no credential defaults and reads every credential from the calling process environment; do not create or commit an `.env` file. Identity is owned by the backend (ASP.NET Core Identity), so no external identity provider is part of the stack.

Set all variables referenced with `${...:?set ...}` in `docker-compose.yml`, then run:

```text
npm run e2e:config
docker compose -f e2e/stack/docker-compose.yml up --build -d

# `docker compose wait backend-peer-ready frontend-ready` does not work here: those
# one-shot services have exited and been removed by the time it runs, so it reports
# `no containers for project "auditnode-e2e"` and exits 1. Poll the published ports.
until curl --fail --silent "http://localhost:${E2E_BACKEND_PORT:-15000}/health/ready" > /dev/null; do sleep 2; done
until curl --fail --silent "http://localhost:${E2E_FRONTEND_PORT:-15173}/" > /dev/null; do sleep 2; done

E2E_EXTERNAL_STACK=1 E2E_FRONTEND_URL=http://localhost:15173 E2E_BACKEND_URL=http://localhost:15000 npm run test:e2e
```

The two polls are the readiness check: the backend answers `/health/ready` only after it has
migrated and seeded, and the dev server answers `/` once Vite is listening. Both return 200
in a few seconds on a warm machine and in about a minute when the images have to build.

See [Environment variables](#environment-variables) for the full list, their shapes, and a recipe that does not write credentials to disk.

### Two stacks at once

Nothing is hard-coded to one stack. `COMPOSE_PROJECT` names the project and every port comes
from an `E2E_*_PORT` variable, so a second stack needs only different values:

```text
COMPOSE_PROJECT=auditnode-e2e-s2 E2E_POSTGRES_PORT=15452 E2E_BACKEND_PORT=15020 \
  E2E_BACKEND_PEER_PORT=15021 E2E_FRONTEND_PORT=15190 \
  docker compose -f e2e/stack/docker-compose.yml up --build -d
```

`hermes/tools/slots.mjs take` does this per task folder, and also writes `e2e/.slot.json`
next to this directory's parent with the slot's URLs. `playwright.config.ts` reads that file
when it exists, so a slot run needs no environment prefix:

```text
npx playwright test --project=fullstack
```

Without the file (`CI`, a plain checkout) the configuration behaves exactly as before.

Each service carries a memory limit sized from the trial run: the frontend dev server peaked
at 478.8 MiB (1g limit), the backend measured 237 MiB idle (768m), and the peer, PostgreSQL
and the migration one-shot get 512m. Two stacks therefore fit on a 16 GB machine.


## Environment variables

### Required — the stack refuses to start without these

Fifteen variables, no defaults. Grouped by what they configure rather than alphabetically, because the actor pairs are what you actually fill in.

| Variable | Purpose | Shape |
|---|---|---|
| `E2E_DB_USERNAME` | PostgreSQL role for the E2E database | short identifier, e.g. `auditnode` |
| `E2E_DB_PASSWORD` | Password for that role | any non-empty string |
| `E2E_IDENTITY_SIGNING_KEY` | HMAC key the backend signs JWTs with | **at least 32 bytes**. A 58-character plain string is what the current stack uses; the key is read as raw text, not decoded from base64 |
| `E2E_SYSTEM_ADMIN_USERNAME` / `_PASSWORD` | `systemAdmin` actor | see note on passwords below |
| `E2E_OWNER_USERNAME` / `_PASSWORD` | `owner` actor — owns the private/shared catalog fixtures | |
| `E2E_WORKSPACE_ADMIN_USERNAME` / `_PASSWORD` | `managedUser` actor | legacy name, see below |
| `E2E_LABEL_AUDITOR_USERNAME` / `_PASSWORD` | `editor` actor | legacy name, see below |
| `E2E_FRAME_AUDITOR_USERNAME` / `_PASSWORD` | `secondOwner` actor | legacy name, see below |
| `E2E_VIEWER_USERNAME` / `_PASSWORD` | `viewer` actor | |

Passwords must satisfy the identity policy configured in `AuditNode.API/Program.cs`: `RequiredLength = 8` and no non-alphanumeric requirement, but ASP.NET Core Identity's other defaults still apply, so a password needs at least one uppercase letter, one lowercase letter and one digit. `Ownerpass1` is accepted; `ownerpass1` (no uppercase) and `short` are not. The system admin password is checked when the backend seeds the bootstrap administrator, and a refused one makes the `backend` container exit on startup (`backend-ready` then fails with curl exit 6). The other actors are created by `bootstrap-app.mjs` through the application's own APIs, so a refused password there fails the bootstrap container rather than silently producing an actor nobody can log in as.

**The three legacy actor names are misleading, not historical clutter.** `e2e/fixtures/actors.ts` maps them to current roles: `E2E_WORKSPACE_ADMIN_*` is the `managedUser` actor, `E2E_LABEL_AUDITOR_*` is `editor`, and `E2E_FRAME_AUDITOR_*` is `secondOwner`. They survive because renaming them would force every existing CI secret and local shell to be migrated at once, for no behavioural gain. Read the mapping, not the name.

### Optional — sensible defaults

| Variable | Default | Notes |
|---|---|---|
| `E2E_POSTGRES_PORT` | `15432` | Exists so the opt-in `AUDITNODE_TEST_POSTGRES` advisory-lock tests can reach this database from the host |
| `E2E_BACKEND_PORT` | `15000` | |
| `E2E_BACKEND_PEER_PORT` | `15001` | Second backend for the cross-process SystemAdmin invariant |
| `E2E_FRONTEND_PORT` | `15173` | |
| `E2E_CAPTURE_OPENAPI` | unset | Captures the OpenAPI document during a run |

All published ports bind to loopback only.

### Passing credentials without writing them to disk

The stack deliberately has no `.env` file and none should be created. The safe pattern is to export in the calling shell, so the values live only in that process and its children:

```bash
export E2E_DB_USERNAME=auditnode
export E2E_DB_PASSWORD='...'
export E2E_IDENTITY_SIGNING_KEY='...'            # >= 32 bytes
export E2E_SYSTEM_ADMIN_USERNAME=sysadmin
export E2E_SYSTEM_ADMIN_PASSWORD='...'
export E2E_OWNER_USERNAME=owner
export E2E_OWNER_PASSWORD='...'
export E2E_WORKSPACE_ADMIN_USERNAME=managed
export E2E_WORKSPACE_ADMIN_PASSWORD='...'
export E2E_LABEL_AUDITOR_USERNAME=editor
export E2E_LABEL_AUDITOR_PASSWORD='...'
export E2E_FRAME_AUDITOR_USERNAME=secondowner
export E2E_FRAME_AUDITOR_PASSWORD='...'
export E2E_VIEWER_USERNAME=viewer
export E2E_VIEWER_PASSWORD='...'
docker compose -f e2e/stack/docker-compose.yml config >/dev/null && echo "config resolves"
```

`npm run e2e:config` prints the resolved compose file — a fast way to prove every required variable is present before waiting on a build.

### Reading the values back for a manual API probe

The values only exist inside the running containers, which is enough to authenticate against the API by hand without storing them anywhere. **Dry-run the extraction before the `eval`**, because a stray line makes it fail silently in a way that looks like the variables were never set:

```bash
docker inspect auditnode-e2e-app-bootstrap-1 \
  --format '{{range .Config.Env}}{{println .}}{{end}}' \
  | grep -E '^E2E_[A-Z0-9_]+_(USERNAME|PASSWORD)=' | head -3
```

Then export them once that output looks right:

```bash
eval "$(docker inspect auditnode-e2e-app-bootstrap-1 \
  --format '{{range .Config.Env}}{{println .}}{{end}}' \
  | grep -E '^E2E_[A-Z0-9_]+_(USERNAME|PASSWORD)=' | sed 's/^/export /')"

TOKEN=$(curl -s -X POST http://127.0.0.1:15000/api/v1/auth/login \
  -H 'content-type: application/json' \
  -d "{\"username\":\"$Identity__BootstrapAdmin__Username\",\"password\":\"$Identity__BootstrapAdmin__Password\"}" \
  | python -c 'import sys,json;print(json.load(sys.stdin)["accessToken"])')
```

Use the `^E2E_[A-Z0-9_]+_(USERNAME|PASSWORD)=` pattern, not `^E2E_`. The wider pattern also matches compose-internal names that are not exported anywhere, and `Identity__BootstrapAdmin__*` is what holds the bootstrap admin credentials, not `E2E_*`.

Do not paste the output of `docker inspect` unedited into a transcript — it contains the signing key as well.

### Playwright variables

Two separate gates, and confusing them wastes a run:

1. **Compose** needs its 15 variables to start containers (table above).
2. **Playwright with `E2E_EXTERNAL_STACK=1`** additionally refuses to run unless all twelve actor variables are in *its own* process environment — `e2e/global-setup.ts:3-9` lists them and throws `E2E preflight failed: missing required process environment variables: ...` naming exactly which are absent.

So exporting the compose variables is not enough. The Playwright process must also see the six username/password pairs, because the browser tests sign in as those actors. Pin that down before spending a build cycle.

`E2E_EXTERNAL_STACK=1` is what makes the suite point at the composed stack instead of a local dev server. With it set, `E2E_FRONTEND_URL` defaults to `http://localhost:15173`; when calling the API directly from a test, `E2E_BACKEND_URL` and `E2E_BACKEND_PEER_URL` default to `15000` and `15001`. Both backend URLs are read in `global-setup.ts` and the peer is additionally used by `rbac-access-contracts.spec.ts`, so a non-default peer port must be set explicitly. When a slot file (`e2e/.slot.json`) is present, `playwright.config.ts` sets `E2E_BACKEND_URL`, `E2E_BACKEND_PEER_URL` and `E2E_FRONTEND_IMAGE_URL` from it before any default applies, so a slot run needs none of them exported.

The preflight also probes `/health/live`, `/health/ready`, `/openapi/v1.json` on the backend, `/health/ready` on the peer, and the frontend, so a stack that is up but mid-migration fails there rather than in the first test.

## Environment variables that trip you up

- **`UID` is readonly in bash.** `UID=$(curl ...)` fails with `readonly variable` and leaves whatever the shell already had, so a follow-up request silently targets the wrong id. Use `USER_ID` or similar. This has bitten at least one debugging session.
- **`POST /api/v1/admin/users` returns `201` with an empty body.** The new identity's id is not in the response; either read it from a subsequent `GET /api/v1/admin/users?search=<username>`, or parse paged results. Assuming a body produces an empty id and a `404` or `405` on the next call.
- **Cursors are encrypted with the `backend-keys` volume.** `backend` and `backend-peer` deliberately share it so cross-instance cursor portability is testable. `docker compose down -v` destroys the ring, and every cursor a client was holding stops decrypting — expected, but surprising if you were mid-investigation.
- **Port `5433` is not this stack.** On a machine where another project's PostgreSQL owns `5433`, the opt-in `AUDITNODE_TEST_POSTGRES` runs must pick a different host port; the E2E stack itself defaults to `15432` for exactly this reason.

The bootstrap reconciles an existing realm, clients, and users, then idempotently creates two owner catalogs, same-named Business Labels, private/shared resources, and Viewer/Editor Label Grants through application APIs. The legacy environment-variable names are retained only to avoid credential migration; they no longer imply Workspace or Auditor roles. The frontend uses a same-origin Vite proxy, so both host-run and Compose-run Playwright browsers reach the backend without container-local `localhost` assumptions. External-stack tests are forced to one worker because the grant upgrade/revoke/restore contract mutates shared fixture state.

The migration runner upgrades volumes that already have a valid EF migration history, and the readiness chain verifies the owner-scoped topology/dependency views created by migrations. A volume created by the former Workspace initializer is not a valid Phase 9 fixture; recreate only the named E2E project volume after confirming its exact target. For release evidence, run against a fresh project volume so the complete migration history is exercised.

Published ports bind only to loopback. Override `E2E_POSTGRES_PORT`, `E2E_BACKEND_PORT`, `E2E_BACKEND_PEER_PORT`, or `E2E_FRONTEND_PORT` when the defaults `15432`, `15000`, `15001`, and `15173` conflict. The PostgreSQL binding exists for the opt-in `AUDITNODE_TEST_POSTGRES` advisory-lock integration tests and must not be exposed beyond loopback. The peer backend shares PostgreSQL and the identity tables with the primary backend so Playwright can verify the last-SystemAdmin invariant across API processes. Container images use explicit version tags; digest pinning remains a supply-chain hardening follow-up because verified registry digests are not stored in this repository.

## Pinned release workflow

`.github/workflows/pinned-release.yml` is the only workflow that publishes AuditNode application images. A release operator starts it from **Actions > Pinned Full-Stack Release > Run workflow** (or `gh workflow run pinned-release.yml`) with four inputs: `backend_repository` in `owner/name` form, the full 40-character `backend_sha`, the full 40-character `frontend_sha`, and `released_frontend_sha`, an approved previous release frontend commit that contains the OpenAPI baseline.

The `full-stack-gate` job checks out both immutable revisions, verifies the resolved SHAs, records a release-candidate manifest, and runs this complete stack including the two-process SystemAdmin invariant. Only after that job passes does `publish-images` build and push the two images to the GitHub Container Registry:

- `ghcr.io/<owner in lower case>/auditnode-be:<backend_sha>`
- `ghcr.io/<owner in lower case>/auditnode-fe:<frontend_sha>`

Tags are the full commit SHAs, never `latest`, and both images are built for `linux/amd64`. The publish job logs in to `ghcr.io` with the workflow's own `github.token`; `packages: write` is granted to that job alone, so no registry secret is stored. The cross-repository checkout uses `AUDITNODE_BACKEND_READ_TOKEN` when it is set and falls back to `github.token`, because the backend repository is public. E2E identities and client secrets are synthetic workflow-local values used only by the disposable Compose project; they are not development or production credentials.

The gate keeps its own `pinned-release-gate-<run id>-<run attempt>` artifact for a run that fails later. Once both images are pushed, `publish-images` takes the gate's manifest, adds the two image names with their registry digests under `images.backend` and `images.frontend`, and uploads the finished manifest as `pinned-release-manifest-<run id>-<run attempt>`.

To deploy that release, pass the two image references to the production Compose stack through `AUDITNODE_BE_IMAGE` and `AUDITNODE_FE_IMAGE`:

```text
AUDITNODE_BE_IMAGE=ghcr.io/<owner>/auditnode-be:<backend_sha>
AUDITNODE_FE_IMAGE=ghcr.io/<owner>/auditnode-fe:<frontend_sha>
```

Use the same lower-case owner as the published tags, and take the digests from the finished release manifest when verifying the pulled images. Standard backend/frontend CI workflows still build and test pushes to `main`, but do not publish images independently.

## Playwright suite boundaries

- `fullstack`: real frontend, backend, and PostgreSQL, with identity served by the backend itself. The Docker Compose `playwright` service runs only this project.
- `mocked`: browser/component integration with intercepted API boundaries. It is reported separately and is not evidence of backend integration.
- `smoke-staging`: remote synthetic checks. Mutation is refused unless `E2E_STAGING_MUTATION_GUARD=AUDITNODE_SYNTHETIC_STAGING`; the selected label and grantee must be disposable staging fixtures.
- `smoke-production`: remote read-only health and frontend checks, plus optional canary login and `/auth/me`. It contains no catalog, identity, graph, or permission mutation.

Use `npm run test:e2e:list` to audit classification and `npm run test:e2e -- --project=<name>` to run one boundary explicitly. Deployment smoke is also available through the environment-protected `Deployment Smoke` workflow.

## Simulated live status

`npm run e2e:simulated` runs the live-status spec against a throw-away stack: three tiny services (`web`, `api`, `queue`) on a pinned `auditnode-probe-net` network, this stack started with `e2e/simulated/backend-probe.override.yml` (probing on, 3 s interval, one allowed range), a seed script, then `e2e/simulated/live-status.spec.ts`. The seed registers the three services through the public API as the `owner` actor, so source the e2e environment file first: `run.mjs` passes its own `process.env` to compose, to `seed.mjs` and to Playwright, and nothing here reads a `.env` file.

Host ports are pinned so a run never collides with the default stack: PostgreSQL `21432`, backend `21000`, backend peer `21001`, frontend `21173`, published frontend image `21174`. The probe network is pinned to `10.213.77.0/24` (`.11`-`.13`); if a local network already owns part of that range, change the subnet in `e2e/simulated/docker-compose.yml` and `e2e/simulated/backend-probe.override.yml` together, because `docker compose` refuses to create an overlapping pool.

The spec stops and starts the `api` container and asserts that the port dot and the server badge turn DOWN and back UP without a page reload. Only `backend` probes: the stack has no SignalR backplane, and each API instance keeps its own in-memory connection list, so a second probing instance would publish the transition to a list the browser is not on.

Both stacks are torn down when the spec finishes. `E2E_SIM_KEEP=1 npm run e2e:simulated` leaves them running for inspection; clean up by hand afterwards:

```bash
docker compose -p auditnode-sim -f e2e/stack/docker-compose.yml -f e2e/simulated/backend-probe.override.yml down -v
docker compose -f e2e/simulated/docker-compose.yml down -v
```
