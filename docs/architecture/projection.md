# projection

## State Management

> **Authority note.** Frontend state authority has been **inverted onto backend projection regions**
> (see [ADR-14](#adr-14-backend-projection-regions-as-the-single-source-of-ui-state-strangler-migration)).
> The Zustand store below is now largely a **render cache** fed from server-authoritative projections
> with mutations routed back as intents; it is no longer the source of truth for the migrated domains.

The frontend uses a single **Zustand** store (`src/store/appStore.ts`) managing:

- **Panel layout** — Recursive tree of horizontal/vertical splits with customizable layout (activity bar position, sidebar position, visibility, status bar)
- **Tab state** — Active tab, dirty flags, per-tab colors, CWD tracking
- **Connection/folder persistence** — Saved connections, folder hierarchy, and external connection file references
- **Remote agents** — Agent definitions, connection state (disconnected/connecting/connected/reconnecting), capabilities
- **Sidebar** — Active view, collapsed state
- **SFTP sessions** — File browser state per SSH connection
- **SSH tunnels** — Tunnel definitions, status, and statistics
- **Connection types** — Registry of available `ConnectionTypeInfo` from the backend (schemas, capabilities)
- **Theme** — Active theme (dark/light/system), resolved theme for OS auto-detection
- **Credential store** — Storage mode (master password/none), lock state

`appStore.ts` is only the composition root (ARCH-001/FES-011, #2881). It spreads the domain slices
from `src/store/slices/` into one store, keeps `reclaimSession` inline (the takeover audit pins that
call site), and re-exports the shared helpers. The helpers live in their own modules:
`layoutHelpers.ts`, `tabQueries.ts`, `windowHelpers.ts`, `restoreHelpers.ts` and
`reconnectHelpers.ts`. The startup subscriptions live in `storeSubscriptions.ts`.

No slice imports `appStore.ts` at runtime, which `sliceImportCycle.test.ts` enforces. A helper
that needs the live store reads it through `appStoreHandle.ts`, which `appStore.ts` binds right
after `create`.

## Projection client identity (window binding)

Every projection intent and subscription carries a `clientId` — the fan-out / audit identity and
the key of client-scoped regions such as `layout@<clientId>` (see ADR-14). That field is asserted by
the webview, so on its own it proves nothing. Since multi-window (#1900), each window is a separate
JavaScript context, and nothing in the payload would stop window B from dispatching an intent as
window A's client or subscribing to A's private regions (audit finding TAURI-012, #3444).

The backend therefore **binds each `clientId` to the calling principal** in
`ClientIdentities` (`src-tauri/src/projection/identity.rs`). On desktop the principal is the invoking
`WebviewWindow` label (`main`, `win-N`), supplied server-side by Tauri and not forgeable by page
script; a future remote-client transport must supply the authenticated connection id instead.

```mermaid
flowchart LR
    W["window win-1<br/>(invokes command)"] -->|"label from Tauri,<br/>clientId from payload"| C{"ClientIdentities"}
    C -->|"unbound → bind to win-1"| OK["dispatch / subscribe"]
    C -->|"bound to win-1"| OK
    C -->|"bound to another window"| R["reject: client_identity_mismatch<br/>(logged)"]
```

- **Trust-on-first-use binding.** The frontend mints unguessable `client-<ulid>` ids per bridge; the
  first window to use an id owns it. A window may mint any number of ids, but can only ever act as
  its own.
- **Enforcement points** (`src-tauri/src/commands/projection.rs`): `intent_dispatch` rejects an
  intent whose `clientId` belongs to another window before any handler runs;
  `projection_subscribe` requires the asserted `clientId` and, for a client-scoped region
  (`<domain>@<clientId>`), the region's client to be the caller's; `projection_resync` and
  `projection_unsubscribe` apply the same region rule, and unsubscribe detaches only the caller's
  own subscriptions. A resubscribe with a reused subscription id replaces only the same client's
  subscription, so one window cannot evict another's diff stream.
- **Shared regions stay shared.** Regions without an `@` suffix (`connections`, `settings`,
  `tunnels`, …) are app-wide authority that every window legitimately reads and mutates; windows are
  the same trusted application code, so no per-window policy applies to them.
- **Lifecycle.** When a window is destroyed its bindings are released and its subscriptions
  detached.
- **Wire compatibility.** The frontend still sends `clientId`; it is validated, not trusted.
  Rejections surface as a rejected `IntentAck` or a `{ code, message }` command error.

**Threat model.** The webview is trusted application code — this is not a defence against a
compromised renderer, which could invoke any command. It guarantees that multiple windows cannot
impersonate each other through the projection substrate. Frontend plugins run sandboxed in a Web
Worker (#2136, default-off) with no Tauri IPC access; even code that reached IPC from inside a window
would act only under that window's label and could not assume another window's identity. Before a
remote-client transport ships, it must derive the principal from its authenticated session and add
an authorization policy for shared regions — the substrate does not authenticate transports itself.

## Incremental projection publish (PERF-006)

The default publish re-serializes a whole region and diffs it against the last emitted view
(`Projector::publish_with`) — O(region) per fold, so a per-entry stream over N entries is O(N²).
Regions with a hot per-entry fold instead publish through `Projector::publish_delta`: the store
tracks which entries each fold touched, the publish drains just those (inside the region lock,
the pattern from #3788) and diffs a **reduced** view. This is correct only because the reduced diff is
**byte-identical** to the whole-region diff: `json_patch` visits object keys in sorted order and each
key's ops depend only on that key's own subtrees, so dropping untouched keys from both sides drops
no ops and reorders none. Arrays are diffed index by index (an insert, remove or reorder shifts
every later index), so an ordered array is never reduced.

Every incremental region carries the same three-layer proof: a debug-build cross-check against the
whole-region diff (a mismatch is logged, resynced to the whole diff, and panics under `cfg(test)`),
equivalence tests over each fold shape, and the pre-existing projection tests.

| Region              | Publish                     | Why                                                            |
| ------------------- | --------------------------- | -------------------------------------------------------------- |
| `system-monitors`   | incremental                 | keyed maps; the history ring is append-only (#3204)            |
| `session-lifecycle` | incremental                 | one keyed map                                                  |
| `transfers`         | incremental                 | one keyed map + a scalar                                       |
| `agents`            | hybrid (#2888)              | keyed maps reduced per agent id; ordered `agents` list whole   |
| `connections`       | whole-snapshot, by decision | single whole-view writer from disk; ordered arrays (see below) |
| `plugin-sandbox`    | whole-snapshot, polled      | read-only; re-snapshots the plugin host every second (#4188)   |
| `tunnels`           | hybrid (#4574)              | 1 Hz stats tick patches `states.<id>.stats`; rest whole        |
| `services`          | whole-snapshot, by decision | a short list; 1 Hz only while a server runs (#6028)            |

- **`agents` (hybrid).** The view holds the ordered `agents` list plus the `sessions`,
  `definitions` and `folders` maps. The three maps are keyed by agent id, so a definition, folder
  or session fold re-serializes and diffs only that agent's entries. The ordered `agents` list is carried and diffed
  whole whenever a fold touches it (add, remove, reorder, status, settings), exactly as before.
  Cross-entry folds stay inside one agent id (`delete_folder` reparents that agent's definitions),
  and whole-list folds (`reflect_saved_agents`, `replace`) mark every old and new key.
- **`connections` (whole-snapshot).** The region's only writer refolds the manager's whole unified
  view from disk after every persist (#2831, #3960) and replaces the store. That fold never learns
  which rows changed, so finding the change means comparing every row — which is the whole-region
  diff. Both collections are ordered arrays, the `savedAs` echo map (#3961) is small and bounded,
  the disk re-read dominates the in-memory diff, and the fold runs once per user-driven persist
  rather than on a per-entry stream. Incrementalizing it would add risk for no measurable win.
- **`tunnels` (hybrid).** Status and config changes rebuild and diff the whole view
  (`publish_tunnels`). The 1 Hz live-stats tick (desktop stats emitter and agent `tunnel.status`
  poller) changes only per-tunnel counters, so `publish_tunnel_stats` reads the samples under the
  region lock and patches just `states.<id>.stats` for tunnels the view already shows as
  `connected` — the only status that carries live stats — leaving everything else to the next
  full publish.
- **`plugin-sandbox` (polled whole-snapshot).** Each native plugin's sandbox status (isolation,
  runner process state, recent bridge denials) lives in the plugin host and changes on runner
  threads (a crash, a respawn, an idle reap, a denial). A background publisher re-snapshots the host
  once a second and on every plugin command; the projector emits a diff only when the small view
  changed, so an idle app sends nothing. The region has no intents.
