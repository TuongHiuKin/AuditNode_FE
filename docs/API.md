# Frontend API Contracts

All calls use the shared Axios client. Authenticated requests carry the in-memory bearer token; refresh-cookie requests use credentials. Catalog ownership and sharing are represented by versioned route/query contracts, not by a Workspace header. URLs and ports remain environment-configured.

## Authentication gateway

| Method | Route | Notes |
|---|---|---|
| `POST` | `/api/v1/auth/login` | Custom login UI; returns an access token for memory storage. |
| `POST` | `/api/v1/auth/register` | Custom registration UI; handles safe `409` and `503` responses. |
| `POST` | `/api/v1/auth/refresh` | Uses the backend-managed `HttpOnly` refresh cookie. |
| `POST` | `/api/v1/auth/logout` | Revokes the session; frontend state/cache is cleared even if upstream logout fails. |
| `GET` | `/api/v1/auth/me` | Returns the authenticated user and roles. |

Only login, register and refresh are anonymous. The frontend never stores access or refresh tokens in `localStorage` or `sessionStorage`.

## Global Catalog access

- Catalog records are partitioned by owner identity and selected through the `mine` or `shared` view.
- Shared queries can select `ownerUserId` and label filters; React Query keys include the principal and complete catalog scope.
- Direct grants under `/api/v1/labels/{labelId}/grants` provide label-scoped Viewer or Editor access.
- Anonymous Viewer links use `/api/v1/labels/{labelId}/share-links` and the anonymous resolve/browse routes.
- The frontend does not send `X-Workspace-Id`.

## Inventory

### Servers

- `GET /api/v1/servers`
- `GET /api/v1/servers/{id}`
- `POST /api/v1/servers`
- `PUT /api/v1/servers/{id}`
- `DELETE /api/v1/servers/{id}`
- `GET /api/v1/servers/export?ids=id1&ids=id2`

### Import

- `POST /api/v1/inventory/import` with canonical multipart `FormData`.
- The standard API client supplies authentication and catalog scope; callers do not construct an Authorization header.

### Applications and deployments

- `GET /api/v1/applications`, with optional `labelKey` and `labelValue` filters.
- `GET /api/v1/applications/{id}`
- `POST /api/v1/applications`, supporting labels and an optional nested deployment.
- `PUT /api/v1/applications/{id}`, supporting metadata/labels and an explicit deployment update.
- `PUT /api/v1/applications/migrate`, requiring a non-empty `portMappingId`.
- `GET /api/v1/applications/export?ids=id1&ids=id2`

Deployment responses expose `PortMappingId`, server identity, port and protocol. Metadata-only updates do not infer or migrate the first deployment.

## Topology and dependencies

- `GET /api/v1/topology/map` returns servers, deployment application nodes and connections.
- `GET /api/v1/topology/state` loads canonical canvas state.
- `POST` or `PUT /api/v1/topology/state` persists nodes and edges, including frame/group hierarchy, position, size, handles, labels, type and reference IDs.
- `PUT /api/v1/dependencies/sync` uses `sourceAppId`, `destAppId` and `destinationPortMappingId`.

Application graph nodes are identified by `PortMappingId`, so one application deployed to two servers produces two distinct nodes. Client validation rejects self, duplicate and missing-deployment connections.

## Live port status

### Snapshot

- `GET /api/v1/probe-status` returns one `ProbeStatusDto` per port mapping the caller can read: `portMappingId`, `serverId`, `serverHostname`, `serverIpAddress`, `applicationId`, `appCode`, `appName`, `portNumber`, `protocol`, `probeEnabled`, `probeKind`, `probeHttpPath`, `status`, `latencyMs`, `checkedAt`, `changedAt` and `canEdit`.
- `status` is `UP`, `DOWN` or `UNKNOWN` and `probeKind` is `TCP` or `HTTP`. A mapping that has never produced a check keeps `status: UNKNOWN` with a null `checkedAt`, and a port whose probing is off keeps its last result in `status`.

### Settings

- `PUT /api/v1/probe-status/{portMappingId}/settings` takes `{ enabled, kind, httpPath }` and returns the updated row.
- `httpPath` is meaningful only for `kind: HTTP`: it must start with `/` and is at most 500 characters, and the client sends `null` for `TCP` or for an empty path. `400` is an invalid body, `403` means the caller may not change this mapping, and `404` means the mapping is gone.

### History

- `GET /api/v1/probe-status/{portMappingId}/history` returns the transitions the server kept for one mapping as `ProbeStatusChangeDto[]` (`oldStatus`, `newStatus`, `at`), newest first and inside the server's retention window. `404` when the mapping is gone.
- The client reads it only when the reader opens the history list, and cancels the request when the list closes or the panel unmounts (`ProbeStatusHistory` in `src/shared/ui/ProbeStatusHistory.tsx`).

### Hub

- The live channel is the SignalR hub at `/api/v1/probe-status/hub`. The client passes an access token with the handshake through `accessTokenFactory` and gets it from `accessTokenForHub` (`src/services/probeStatusHub.ts`), which uses the same single-flight refresh path as the REST client.
- The server pushes `probeStatusChanged` with `{ portMappingId, oldStatus, newStatus, latencyMs, checkedAt, changedAt }`, which the client applies to the row it names (`applyProbeStatusChange` in `src/services/probeStatusStore.ts`).
- The REST snapshot is read after every (re)connect, so a push that arrived while the channel was down is not lost.

Rows and the settings body are generated from the pinned contract (`components["schemas"]` in `src/shared/api/v1-contract.ts`). The OpenAPI document does not describe the hub event, so its type is hand-written (`ProbeStatusChange` in `src/shared/api/probeStatusTypes.ts`).

## Export safety

Spreadsheet cells whose first effective character is `=`, `+`, `-` or `@` are prefixed with an apostrophe, including values with leading spaces or tabs. Export filenames and rows use the active owner/catalog scope.

## Contract verification

The committed OpenAPI JSON is paired with metadata containing the exact backend commit and SHA-256 checksum. `npm.cmd run sync-api:check` validates that pin, regenerates twice, and compares against `src/shared/api/v1-contract.ts`. CI does not use a live OpenAPI URL.
