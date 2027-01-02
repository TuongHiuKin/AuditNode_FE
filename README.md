# AuditNode Frontend

React, TypeScript and Vite frontend for AuditNode inventory, topology and dependency management.

## Current architecture

- Authentication uses the backend auth gateway at `/api/v1/auth/*`. Login and registration remain custom React screens; the backend owns identity and issues its own tokens.
- Access tokens are held in memory only. Refresh tokens are backend-managed `HttpOnly` cookies and refresh requests use credentials.
- The Global Catalog is partitioned by owner identity. `CatalogAccessProvider` scopes React Query keys by principal, selected `mine`/`shared` view, filters and owner selection; the client does not send a Workspace header.
- Owners can grant label-scoped Viewer or Editor access directly to users. Anonymous Viewer links use the dedicated public-share flow.
- Server CRUD, canonical multipart inventory import, application labels and deployment-specific updates use the versioned `/api/v1` contracts.
- Dependency nodes use `PortMappingId` as deployment identity. Canvas layout is persisted through `/api/v1/topology/state`.
- Inventory and graph exports escape spreadsheet formula prefixes and multi-ID exports use repeated `ids` query parameters.
- Inventory, Topology, Dependency Manager, Bulk Import and SheetJS-heavy export paths are lazy-loaded.
- Live port status comes from the `/api/v1/probe-status` snapshot plus a SignalR hub that pushes each transition into one shared store, which the topology and dependency canvases, the app details panel and the probe settings panel read.

See [API contracts](./docs/API.md), [architecture](./docs/ARCHITECTURE.md), and the [Phase 3–8 remediation summary](./docs/FRONTEND_REMEDIATION_PHASES_3_8.md).

## Local commands

Use the existing `.env` values supplied for the environment; do not commit secrets or replace configured ports.

```powershell
npm.cmd install
npm.cmd run dev
```

Verification:

```powershell
npm.cmd run test:ci
npm.cmd run typecheck
npm.cmd run build
npm.cmd run sync-api:check
```

CI uploads the Vitest JUnit report and command logs on every run. Docker image publication depends on the complete test, typecheck, pinned-contract and production-build gate.

## API origin

`VITE_API_BASE_URL` is a build value and `API_ORIGIN` is read by nginx when the container starts; both stay empty when the API is served from the same origin as this frontend. Set `VITE_API_BASE_URL` (`docker build --build-arg VITE_API_BASE_URL=https://api.example.com .`) for a deployment whose API lives on another host, and `API_ORIGIN` to allow that host in the Content-Security-Policy `connect-src`. A production build without `VITE_API_BASE_URL` calls the origin that served the page; `npm run dev` keeps `https://localhost:7126`.

## Project scan command

`scripts/project-scan/index.mjs` is a Node 24 command without extra dependencies. Run it in the folder of a Docker Compose project to see which part runs on which published port; with an AuditNode account it previews the scan and adds it after a `y`.

```powershell
node scripts/project-scan/index.mjs --url http://127.0.0.1:7126 --project shopdemo --dry-run
```

`--dry-run` prints the local table and calls no API. Without it the command signs in (username and password, or `AUDITNODE_TOKEN`), prints the preview with the state of every item (`new`, `unchanged`, `conflict`, `missing`) and saves only on `y`/`yes`. Every request goes to `--url` (default `https://localhost:7126`). `--host-ip` sets the server address; without it the command uses this machine's IPv4 address when exactly one real adapter fits, otherwise it lists the candidates and stops. A service without a published port is listed as `internal` and not sent. An optional `auditnode.scan.json` in the project adds parts that do not run in Docker and can correct the detected dependencies:

```json
{
  "environment": "Staging",
  "ownerTeam": "Platform",
  "services": [
    { "name": "worker", "ports": [{ "number": 5050, "protocol": "tcp" }], "dependsOn": [{ "service": "api", "port": 19000 }] }
  ]
}
```

Example run in a Compose project `shopdemo` with that file:

```
Project: shopdemo
Server: ANKIN (192.168.1.11)
Environment: Staging
Owner team: Platform

Part     Address       Port   State      Monitored
-------  ------------  -----  ---------  ---------
api      192.168.1.11  19000  published  yes
db       192.168.1.11  -      internal   no
metrics  192.168.1.11  19093  published  no
web      192.168.1.11  18080  published  yes
web      192.168.1.11  18443  published  yes
worker   192.168.1.11  5050   published  yes

Note: web depends on db, which has no published port; the dependency is not sent. Correct it in auditnode.scan.json if needed.
Warning: metrics port 19093 is published on 127.0.0.1 only; live status will not work from other machines.
```

When the API uses the default `https://localhost:7126` with a development certificate, Node must trust that certificate. If it does not, the command prints one line naming the certificate problem and stops; trust the certificate with `NODE_EXTRA_CA_CERTS=<pem file>` or run Node with `node --use-system-ca`. The command never switches certificate checks off.

## Generated API contract

`src/shared/api/v1-contract.ts` is generated from `contracts/openapi/auditnode-api-v1.json`. Its metadata pins the exact backend commit and SHA-256 checksum. Run `npm.cmd run sync-api:check` to verify the checksum, generate twice and fail if output is non-deterministic or differs from the checked-in contract. To update it, generate a new artifact from an exact reviewed backend commit, run `npm.cmd run sync-api:safe -- <artifact-path>`, and update both committed artifact and metadata in the same change. CI never fetches a live OpenAPI URL.
