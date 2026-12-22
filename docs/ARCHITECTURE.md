# Frontend Architecture

AuditNode follows an FSD-Lite structure: application shell and routing in `src/app`, catalog and dependency-graph behavior in `src/features`, and reusable authentication, API, catalog-access, UI and utility code in `src/shared`.

## Authentication and session lifecycle

The frontend uses custom Login and Register pages backed by the ASP.NET auth gateway. The backend owns identity (ASP.NET Core Identity); no external identity provider or SSO library is part of the runtime flow.

The access token exists only in the in-memory auth store. The refresh token is an `HttpOnly` cookie owned by the backend. Application bootstrap attempts one cookie refresh before resolving to authenticated or anonymous state. The API client performs single-flight refresh on eligible `401` responses and retries at most once. Terminal failure and logout clear auth state and React Query cache.

## Global Catalog isolation and sharing

Catalog records are partitioned by `ownerUserId`; there is no runtime Workspace provider or `X-Workspace-Id` header. `CatalogAccessProvider` scopes query keys by authenticated principal, `mine`/`shared` view, filters and selected owner. Direct Label Grants expose label-scoped Viewer or Editor capabilities, while anonymous Viewer links resolve through the public-share endpoints. Principal changes and logout clear cached catalog data.

## Inventory contracts

Server writes use canonical collection/detail routes. Import uses `/api/v1/inventory/import` multipart upload. Application writes use exact local transport types for labels and deployment data, including explicit `PortMappingId` for deployment update or migration. Focused invalidation replaces full-page reloads.

## XYFlow graph model

Dependency application nodes represent deployments, not application records: node identity and reference use `PortMappingId`, with typed `appId`, `serverId` and `portMappingId` data. Connections map to stable deployment nodes and sync with `destinationPortMappingId`.

Canonical topology state uses `/api/v1/topology/state`. UI node types translate to backend `frame`, `group`, `server` and `application` types while preserving parents, coordinates, dimensions, handles, labels and reference IDs. Label filtering preserves deployment identity and cannot overwrite the unfiltered complete state.

## Live port status

`ProbeStatusService.getStatuses` (`src/services/probeStatusService.ts:9-12`) reads `GET /api/v1/probe-status` and `replaceProbeStatuses` (`src/services/probeStatusStore.ts:31-33`) swaps the whole list into the one store the app keeps, so a reload is the source of truth instead of a merge with older rows.

`startProbeStatusHub` (`src/services/probeStatusHub.ts:39-113`) subscribes that store to the hub. It opens `/api/v1/probe-status/hub` (`:125-132`) with a token taken from the same single-flight refresh the REST client uses (`:116-123`), applies every `probeStatusChanged` event to the row it names (`applyProbeStatusChange`, `probeStatusStore.ts:36-49`; a mapping the store does not hold yet is ignored), and reloads the snapshot after every (re)connect (`:71-76`) so a transition that happened while the channel was down is not missed. `onclose` schedules a reconnect that starts at 5 s and doubles to a 60 s ceiling (`:13-14,82-90`). A failed first start still loads the snapshot, a failed reload keeps the rows already shown and marks the snapshot stale (`probeStatusStore.ts:56-66`), and the legend then reads "Live status (last snapshot)".

`ProbeStatusHubBridge` (`src/app/ProbeStatusHubBridge.tsx:13-36`) ties the channel to the session: it opens when the auth status becomes `authenticated`, stops the channel and clears the store on sign-out, and is mounted once in `src/app/App.tsx:28` inside `AuthProvider`, above the router.

Views read the store through `useProbeStatusView` (`src/features/dependency-graph/status/useProbeStatusView.ts:19-34`, built on `useSyncExternalStore`), which returns the rows, a `portMappingId` map, whether live status is on and whether the snapshot is stale. The readers are `AppNode.tsx:11`, `TopologyAppCard.tsx:37`, `TopologyServerNode.tsx:36`, `FloatingSmoothStepEdge.tsx:28`, `DetailsPanel.tsx:15`, `FlowCanvas.tsx:90` and `TopologyCanvas.tsx:44`. A port renders `ProbeStatusDot` with `data-probe-status` and an accessible name carrying state, latency and age (`statusAriaLabel`, `probeStatusView.ts:73-75`); a server renders `summarizeServerStatus` as `UP`, `DOWN`, `DEGRADED` or `UNKNOWN` (`:41-53`); and `LiveStatusLegend` shows "Live status off" until a port has probing enabled (`LiveStatusLegend.tsx:23-31`).

Status history is read per port mapping by `ProbeStatusHistory` (`src/shared/ui/ProbeStatusHistory.tsx:28-55`): nothing is requested until the reader opens the list, a closed list or an unmount aborts the request, and entries are sorted newest first. It is rendered in the dependency-graph details panel (`DetailsPanel.tsx:43-47`) and in the probe settings panel of the inventory drawer (`ProbeSettingsPanel.tsx:205`), each time only for a port whose probing is enabled.

## Export and loading boundaries

Inventory exports use repeated `ids` query parameters, map datacenter/labels/deployment fields, and sanitize formula-prefixed cells. Graph audit export uses the same sanitizer and current owner/catalog scope.

InventoryLayout, Inventory, Topology and Dependency Manager are route-level lazy chunks. Bulk Import is component-lazy, and SheetJS loads through dynamic import. Phase 8 reduced the main production JavaScript chunk from 1,256.38 kB to 400.01 kB; XLSX is isolated in a 429.53 kB lazy chunk.

## Verification

```powershell
npm.cmd run test:ci
npm.cmd run typecheck
npm.cmd run build
npm.cmd run sync-api:check
```

CI verifies the committed OpenAPI artifact checksum and backend commit metadata before regenerating the TypeScript contract twice. It does not fetch a live or unpinned URL.
