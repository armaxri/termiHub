# Projection Model

All shared UI state lives in the backend as **projection regions**. The frontend renders from
them and sends every mutation back as an **intent**. A WebView reload, a crash screen or a second
window re-subscribes and sees the same truth. Decision record:
[ADR-14](../architecture.md#adr-14-backend-projection-regions-are-the-single-source-of-ui-state).

```mermaid
sequenceDiagram
    participant UI as Component
    participant Bridge as Region bridge<br/>(app/src/store/*Bridge.ts)
    participant PC as ProjectionClient
    participant Proj as Projector<br/>(app/src-tauri/src/projection)
    participant Store as Domain store<br/>(ProjectedStore)

    UI->>Bridge: subscribe
    Bridge->>PC: subscribe(region)
    PC->>Proj: projection_subscribe
    Proj->>Store: snapshot()
    Proj-->>PC: { version, view }
    UI->>Bridge: action
    Bridge->>Bridge: optimistic overlay (optional)
    Bridge->>PC: dispatch(intent)
    PC->>Proj: intent_dispatch
    Proj->>Store: apply intent (region lock)
    Proj-->>PC: IntentAck
    Proj-->>PC: diff (version n → n+1) to every subscriber
    PC->>Bridge: apply diff, drop overlay
    Bridge-->>UI: re-render
```

## Substrate

- **Backend** (`app/src-tauri/src/projection/`): transport-neutral, no Tauri dependency. A domain
  implements `ProjectedStore` (`region.rs`), a pure `snapshot()` of its render-ready view. The
  projector applies an intent once under the region's own lock, bumps the region version once,
  computes one RFC 6902 diff (`json_patch`) and fans it out to every subscriber. Intents are
  routed through a `HandlerRegistry` built at boot (`register_all_projection_intents`).
- **Commands** (`app/src-tauri/src/commands/projection.rs`): `projection_subscribe` (returns a
  snapshot), `projection_unsubscribe`, `projection_resync`, `intent_dispatch` (returns an
  `IntentAck`). Diffs arrive as events.
- **Frontend** (`app/src/services/transport/`): `ProjectionClient` keeps `{ version, view }` per
  region, applies diffs in order, detects a gap (`baseVersion !== version`) and resyncs. Its
  transport is Tauri IPC (`TauriTransport`), a WebSocket (`WebSocketTransport`, for the test
  bridge) or in memory (tests).
- **Bridges** (`app/src/store/*Bridge.ts`, `useProjected*.ts`): one per domain; they hold the region
  cache, expose it to components, and turn store actions into intents. An optimistic overlay lets
  the dispatching client show its own change at once; the fold is version-gated and dropped when
  the authoritative diff arrives, so nothing is applied twice.

### Intents, frames and versions

The envelopes are in `app/src-tauri/src/projection/frame.rs` and do not depend on the transport.

- **Intent**: `{ intentId, kind, payload, clientId }`. `kind` is a dotted `<domain>.<action>`
  (`tunnel.start`, `layout.moveTab`); the backend validates `payload`.
- **`IntentAck`** is a receipt, not the result: `accepted` or `rejected` (with an error), plus
  `produced`, the region versions the intent advanced. The result always arrives as a diff on
  the region, so a change by one window reaches every other window by the same path.
- **Frames**: a `SnapshotFrame` carries `{ region, version, view }`; a `DiffFrame` carries
  `{ region, baseVersion, version, ops }` with `version == baseVersion + 1` and RFC 6902 `add`,
  `remove` and `replace` ops.

Each region has one monotonic `u64` version. Three rules keep every cache consistent:

1. **Snapshot on attach.** Subscribing registers the subscriber and takes the snapshot under the
   region lock, so no diff falls between the snapshot and the first streamed diff. A window that
   joins late gets the current view, not a replay.
2. **Ordered diffs.** A client applies a diff only when `baseVersion` equals its cached version.
3. **Resync on gap.** Any other diff is discarded and the client resyncs from a fresh snapshot.
   Versions are never compared across regions; a recreated region starts again from a snapshot.

```mermaid
stateDiagram-v2
    [*] --> Attaching: subscribe(region)
    Attaching --> Live: snapshot at V
    Live --> Live: diff base V → V+1, applied
    Live --> Gap: diff base ≠ cached version
    Gap --> Live: resync, snapshot at W
    Live --> [*]: unsubscribe
```

## Regions

| Region                      | Scope             | Owner                                              | Written by                                                         |
| --------------------------- | ----------------- | -------------------------------------------------- | ------------------------------------------------------------------ |
| `session-lifecycle`         | shared            | `app/src-tauri/src/session_projection/`            | `session.*` intents and backend events; owns the reconnect redrive |
| `agents`                    | shared            | `app/src-tauri/src/agents_projection/`             | `agents.*` intents and agent-manager events                        |
| `connections`               | shared            | `app/src-tauri/src/connections_projection/`        | The connection persist commands only (no intents), see below       |
| `settings`                  | shared            | `app/src-tauri/src/settings_projection/`           | `settings.*` intents                                               |
| `system-monitors`           | shared            | `app/src-tauri/src/system_monitor_projection/`     | The monitoring controller (stats and history)                      |
| `transfers`                 | shared            | `app/src-tauri/src/transfers_projection/`          | Transfer progress events folded by the backend                     |
| `tunnels`                   | shared            | `app/src-tauri/src/tunnel/projection.rs`           | Tunnel intents, status changes and the 1 Hz stats tick             |
| `services`                  | shared            | `app/src-tauri/src/embedded_servers/projection.rs` | Embedded-server commands (see [Services](services.md))             |
| `plugin-sandbox`            | shared, read-only | `app/src-tauri/src/plugin_sandbox_projection/`     | A publisher that re-snapshots the plugin host every second         |
| `layout@<clientId>`         | per window        | `app/src-tauri/src/layout/` (`LayoutStore`)        | `layout.*` intents; the only writer of the panel tree              |
| `restore-cohort@<clientId>` | per window        | `app/src-tauri/src/restore_cohort_projection/`     | Session-restore intents                                            |
| `file-browser@<clientId>`   | per window        | `app/src-tauri/src/file_browser_projection/`       | File-browser intents                                               |
| `broadcast@<clientId>`      | per window        | `app/src-tauri/src/broadcast_projection/`          | Broadcast-input intents                                            |
| `workflow-run@<clientId>`   | per window        | `app/src-tauri/src/workflow_projection/`           | Automation-run intents and run events                              |

Shared regions are seeded at boot (`seed_projection_regions` in `app/src-tauri/src/boot/mod.rs`);
client-scoped regions are created on first subscribe. Test builds also seed a `diag.counter`
region. `scripts/internal/check-adr14-regions.mjs` checks the list in ADR-14 against the code.

**`connections` has no intents.** The persist commands are its single writer: each writes
`connections.json` and folds the disk view into the region inside one `commit` choke point
(`commands/connection.rs`), whatever the outcome, so the region always equals disk. For instant
feedback the bridge layers a client-local overlay (`persistWithOverlay`) that is dropped once the
persist settles and `ProjectionClient.catchUp()` reaches the backend's version. An added row is
previewed under a client id; `save_connection` echoes `optimistic id → persisted id` in the
region's `savedAs` map in the same fold, so the overlay yields to the saved row whichever arrives
first.

## Frontend store

`app/src/store/appStore.ts` is the composition root: it spreads the domain slices from
`app/src/store/slices/` into one Zustand store and re-exports shared helpers (`layoutHelpers.ts`,
`tabQueries.ts`, `windowHelpers.ts`, `restoreHelpers.ts`, `reconnectHelpers.ts`). Startup
subscriptions live in `storeSubscriptions.ts`. No slice imports `appStore.ts` at runtime
(`sliceImportCycle.test.ts`); a helper that needs the live store reads it through
`appStoreHandle.ts`.

The store holds only UI-local state (dialogs, focus, search, zoom, drafts, …) and the region
caches. Anything another window or a reload must see belongs in a region.

## Client identity and window binding

Every intent and subscription carries a `clientId`: the fan-out and audit identity, and the key of
client-scoped regions. It is asserted by the WebView, so the backend binds each `clientId` to the
calling principal in `ClientIdentities` (`app/src-tauri/src/projection/identity.rs`). On the desktop
the principal is the invoking `WebviewWindow` label (`main`, `win-N`), supplied by Tauri and not
forgeable by page script.

```mermaid
flowchart LR
    W["window win-1<br/>(invokes command)"] -->|"label from Tauri,<br/>clientId from payload"| C{"ClientIdentities"}
    C -->|"unbound → bind to win-1"| OK["dispatch / subscribe"]
    C -->|"bound to win-1"| OK
    C -->|"bound to another window"| R["reject: client_identity_mismatch<br/>(logged)"]
```

- **Trust on first use.** The frontend mints unguessable `client-<ulid>` ids; the first window to
  use an id owns it. A window may mint many ids but can only act as itself.
- **Enforcement** (`commands/projection.rs`): `intent_dispatch` rejects an intent whose `clientId`
  belongs to another window before any handler runs; `projection_subscribe`, `projection_resync`
  and `projection_unsubscribe` require a client-scoped region to belong to the caller.
  Unsubscribing or resubscribing with a reused subscription id affects only the caller's own
  subscriptions.
- **Shared regions stay shared.** Regions without `@` are app-wide; every window reads and
  mutates them.
- **Lifecycle.** A destroyed window's bindings are released and its subscriptions detached.

**Threat model.** The WebView is trusted application code; this does not defend against a
compromised renderer, which could invoke any command. It guarantees that windows cannot
impersonate each other through the projection substrate. Frontend plugins run in a Web Worker with
no IPC access (see [Plugins](plugins.md)). A future remote-client transport must derive the
principal from its authenticated connection and add an authorization policy for shared regions.

## Incremental publish

The default publish (`Projector::publish_with`) re-serializes the whole region and diffs it
against the last emitted view, which is O(region) per change. Regions with a hot per-entry fold
publish through `Projector::publish_delta` instead: the store tracks which entries a fold touched,
and the publish diffs a reduced view of just those (inside the region lock).

This is exact, not approximate: `json_patch` visits object keys in sorted order and each key's
operations depend only on that key's subtree, so dropping untouched keys from both sides drops no
operation and reorders none. Arrays are diffed by index, so an ordered array is never reduced.
Each incremental region has a debug-build cross-check against the whole-region diff (a mismatch is
logged, resynced, and panics in tests), plus equivalence tests over each fold shape.

| Region              | Publish                | Why                                                                                                                 |
| ------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `system-monitors`   | incremental            | Keyed maps; the history ring is append-only                                                                         |
| `session-lifecycle` | incremental            | One keyed map                                                                                                       |
| `transfers`         | incremental            | One keyed map and a scalar                                                                                          |
| `agents`            | hybrid                 | `sessions`, `definitions` and `folders` maps reduced per agent id; the ordered `agents` list whole                  |
| `tunnels`           | hybrid                 | The 1 Hz stats tick patches only `states.<id>.stats` of connected tunnels; the rest whole                           |
| `connections`       | whole snapshot         | Its single writer refolds the whole view from disk after each persist, so the change set is unknown; ordered arrays |
| `services`          | whole snapshot         | A short list; 1 Hz only while a server runs                                                                         |
| `plugin-sandbox`    | whole snapshot, polled | Re-snapshotted every second; a diff is emitted only when the small view changed                                     |
