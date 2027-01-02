# Workspaces, Settings and Backup

A **workspace** is a saved layout of tabs and splits (`app/src-tauri/src/workspace/`,
`app/src/components/WorkspaceSidebar/`). Launching one opens its tabs; the last session is restored the
same way from `last-session.json` according to the restore mode (`always`, `ask`, `never`). Settings
are one backend-owned document in the shared `settings` region (see
[Projection](projection.md)); the frontend never writes them as a whole except through the
settings intents.

## Workspace model

A `WorkspaceDefinition` (`app/src-tauri/src/workspace/config.rs`, stored in `workspaces.json`) holds:

- **`tabGroups`** (at least one): each a name, an optional accent colour, a layout tree of split
  and leaf nodes (leaves hold tabs, the tab that was showing and optional split sizes), the
  window it belongs to, whether it was the group shown and which panel had focus.
- **`windows`**: the windows the layout spans, in restore order, with their last position and
  size; restore clamps a window onto a monitor that is still connected. Without it everything
  restores into the main window.
- **Tabs** (`WorkspaceTabDef`) reference a saved connection, an agent definition or carry an inline
  connection config, plus an optional title and initial command. An imported command waits for
  confirmation on this machine before it runs (`app/src-tauri/src/workspace/import_trust.rs`).
- **`settings`**: the per-workspace overrides below.

**Importing from a file.** `import_workspaces` reads the portable JSON twice: first as a dry run
(`WorkspaceImportOptions.dryRun`), whose per-workspace entries (tabs, connections not on this
machine, held tabs, whether the name is taken) fill the import preview, then for real with one
`WorkspaceImportChoice` per workspace. A taken name is skipped unless the user picks Replace
(overwrites it in place, keeping its id) or Keep both (imported as "Name (2)"); either way the
entry reports it. The result's entries drive the one summary toast and its Undo, which deletes
what was added and saves back what was replaced.

**Launching from the command line.** `termihub --workspace <name>` (`-w`) opens a saved
workspace at startup (`get_cli_workspace`). `--workspace-file <path>` imports a definition from a
JSON file first, with its commands and inline configs held until confirmed; a name wins over a
file. A second launch forwards the same flags to the running instance
(`app/src-tauri/src/utils/single_instance.rs`), resolving a relative file path against its own working
directory. `--list-workspaces` prints the saved workspaces and exits.

## Last session and session history

- **Last session.** The open layout (tab groups, panel trees, active tabs, windows) is saved to
  `last-session.json` on every layout change, debounced by 500 ms
  (`LAST_SESSION_SAVE_DEBOUNCE_MS`, `app/src/store/restoreHelpers.ts`); closing a window flushes a
  pending save. A crash therefore loses at most the last half second. It reuses the workspace tab
  group shape (`app/src-tauri/src/workspace/last_session.rs`). Scrollback, shell state and running
  processes are not saved: restored tabs connect again with a fresh shell, and only background
  sessions on an agent reattach.
- **Restore mode** `restoreLastSessionMode`: `always`, `never` or `ask`. With `ask`,
  `SessionRestoreDialog` lists the tabs with a checkbox each under a select-all header; tabs whose
  target is unreachable start unchecked and carry a warning. "Don't ask again" stores `always`
  (Reopen) or `never` (Start fresh). `always` reopens every tab, so after a partial pick the line
  under the box says the next starts reopen all tabs, not only the ticked ones. After a crash
  `always` asks for that one start (`runStartupRestore`, `app/src/store/startupRestoreRun.ts`):
  startup checks for an unacknowledged crash report first (`detectCrashedLastTime`), whether or
  not the crash notice is shown, and acknowledges it itself when the notice is turned off. The
  prompt waits while the unlock or recovery dialog is open, then rebuilds its list from the
  connections loaded now (`refreshRestorePrompt`), so a tab whose connection is gone reads
  "connection deleted" and starts unchecked.
- **Session history** (`app/src-tauri/src/session_history/`, `session-history.json`) records every
  opened terminal session (`sessionHistoryEnabled`, on by default) for the Recent sessions view.
  Entries collapse on a key derived from the connection (`compute_dedup_key`), for example
  `ssh:<user>@<host>:<port>`, `serial:<device>:<baud>` or `wsl:<distribution>`; a repeat updates the
  last-used time and use count. At most `sessionHistoryLimit` entries (default 50) are kept, the
  least recently used unpinned one is evicted first. Entries hold connection settings only, never
  secrets, and are not part of connection export. The quick-connect bar parses
  `[user@]host[:port]` into an SSH connection (`app/src/utils/quickConnect.ts`); **Save as Connection**
  opens the connection editor prefilled from the entry (`app/src/utils/unsavedSessionPrefill.ts`)
  and marks the entry promoted once the editor saves; the entry is kept.

## Per-workspace settings

A saved workspace may override a curated subset of the global settings while it is
active: the **theme**, the terminal and editor **font family / size**, a **default working
directory** and extra **environment variables** for new local shells. Precedence is
`global < workspace < connection` — a connection's own starting directory, an env var of
the same name, or a per-connection terminal font always wins.

- **Storage.** The overrides live in the workspace record (`settings` on
  `WorkspaceDefinition`, `app/src-tauri/src/workspace/settings.rs`) inside `workspaces.json`,
  so export/import, duplicate and the unified backup carry them. Unknown override keys round-trip verbatim.
- **Active workspace.** Launching a workspace (or saving the current layout as one)
  marks it active on the backend (`set_active_workspace`). **Leave workspace** (the store's
  `leaveWorkspace`) clears it with `set_active_workspace(null)` and keeps the open tabs, so it
  needs no confirm. It offers the shared Undo toast (`showUndoToast`); Undo sets the same
  workspace active again and restores the `activeWorkspaceBaseline` it had, without a launch. The active workspace is not tied to its tabs: closing them does not
  clear it. The backend broadcasts
  `active-workspace-changed` to every window, including when the active workspace is
  edited or deleted; a newly opened window reads `get_active_workspace`.
- **Changed state.** The store keeps `activeWorkspaceBaseline`, the active workspace's saved
  layout as a `workspaceLayoutKey` (`app/src/utils/workspaceLayoutKey.ts`, the editors'
  `draftKey` over the captured groups without the shown tab, panel or group, split sizes and
  window stamps). Launch, Save as new / Update and the editor's Save of the active workspace
  set it; Leave clears it. `useActiveWorkspaceChanged()` keys the open layout the same way and
  compares: `changed`, `unchanged`, or `unknown` when this window has no baseline (the
  workspace was active before the app started), where Update stays enabled.
- **Active workspace across restarts.** The active workspace id is persisted in
  `last-session.json` (`activeWorkspaceId`). The
  backend stamps it on every `save_last_session` and patches the stored session when the
  active workspace is set or deleted. With restore mode `always` the backend re-activates
  it at boot, before the first window reads it, and the frontend reads it before its
  first theme apply (no flash of the global theme); with `ask` the frontend re-activates
  it when the user accepts the restore. A recorded workspace that no longer exists is
  logged and cleared. The frontend's `activeWorkspaceName` follows the broadcast.
- **Session defaults.** `create_connection` merges the active workspace's directory and
  env vars into the settings of a **new direct `local`** session only
  (`apply_session_defaults`). Running sessions, agent sessions and other connection
  types are never changed.
- **Display settings.** The frontend never writes overrides into the global settings
  document. `app/src/services/workspaceSettings.ts` layers them over it
  (`useEffectiveSettings`), re-applies the theme live on a switch, and Settings shows an
  "Overridden in workspace X" notice with a per-key **Reset to global**.

```mermaid
sequenceDiagram
    participant UI as Window (frontend)
    participant WM as WorkspaceManager
    participant SM as create_connection
    UI->>WM: set_active_workspace(id)
    WM-->>UI: active-workspace-changed {id, name, settings} (all windows)
    UI->>UI: apply theme / font overrides live
    UI->>SM: create_connection("local", settings)
    SM->>WM: active_settings()
    SM->>SM: fill startingDirectory / prepend envVars (connection wins)
```

## Unified backup and restore

Settings → **Backup & restore** backs up all app data to one file and restores it (`app/src-tauri/src/backup/`). Each persisted store is one **section** carrying the store's own schema
version; the registry in `backup/sections.rs` lists them — connections (with agents; passwords are
stripped as defence in depth), settings (including custom themes and keyboard shortcuts),
workspaces, automations, schedules, tunnels, embedded servers, Wake-on-LAN devices, HTTP
monitors and network-tool history (plus `macros.json` / `workflows.json` when present, which
no current store writes).
Session history, automation run history, the last session and transfer state
are deliberately not backed up. The optional **credentials** section is a sealed credential vault (see
[Credentials](credentials.md#credential-vault-format-and-import)), sealed with the backup passphrase and gated by re-authentication
(master-password re-authentication, or a fresh OS user verification in OS-keychain mode —
refused where that is unavailable, while the rest of the backup still works).

A restore never grants what may run on this machine: the settings section keeps this
machine's experimental, JavaScript-plugin and local-program switches, allowed programs and script files and confirmed
workspace commands (`LOCAL_PERMISSION_KEYS`), and the preview says so and what the backup would have
allowed. On a machine without them they stay off. A restored automation asks before its first local
program unless it is the one made here.

Nor does it start anything by itself (`backup/self_starting.rs`): an enabled schedule, an armed
trigger, a tunnel's `autoStart` and `startWithConnection` and a file
server's `autoStart` are restored off, and a workspace that is not the one here holds its commands back
like an imported one. What is on here stays on when it still does the same: the entry, the automations
it runs, the connections, agents and broadcast groups it uses are compared over the whole restore, so an
entry of a section that was not chosen is switched off too when the restore changes what it starts. A
schedule that stays on keeps when it ran here; a changed one has to be confirmed again, also when it is
off. The preview lists what arrives off and what would start it. The list travels with the staged
restore and becomes `restored-off.json` when it is applied; the next start asks once which entries to
turn on (`components/RestoredOff/`), once the lists it names and turns on have loaded (the stores'
`*Loaded` flags), and Settings ▸ Backup & restore offers it until it is dealt with.
HTTP monitors load stopped.

A saved connection runs nothing by itself either once it changed elsewhere
(`services/savedConnectionTrust.ts`): a restore, an import or a connection file another machine syncs can
change where it connects, the program it starts here, its initial or reconnect command, its forwarded
agent or display. What it runs is keyed (`saved:<sha256>` in `workspaceImportAllowlist`, a local
permission key no file can write); the connections this machine had are confirmed once
(`saved-baseline:1`), and a save in the editor or the user's Confirm adds one. Until then the last
session and a workspace hold its tab with what would run, a schedule skips it, and opening it by hand
shows what would run, or, when nothing runs by itself, is the confirmation.

```json
{
  "format": "termihub-backup",
  "formatVersion": 1,
  "createdAt": "2026-09-26T12:00:00+00:00",
  "appVersion": "0.1.0",
  "encrypted": true,
  "envelope": {
    "version": 1,
    "kdf": { "algorithm": "argon2id", "…": "…" },
    "nonce": "…",
    "data": "…"
  }
}
```

- **Encryption** (default on): the whole contents — sections plus the credentials section — are
  sealed in the standard Argon2id + AES-256-GCM envelope with the backup passphrase (at least 12
  characters, different from the master password). The header is repeated inside the ciphertext and must match. An
  unencrypted backup keeps the contents in a `contents` field; sections that hold secrets in their
  own store (embedded-server passwords) are refused there, and credentials stay sealed in their own
  vault envelope, so a secret never appears in plaintext.
- **The Back up dialog** asks for one secret per step: what to back up, then the backup
  passphrase that locks the whole file, then — only when credentials from the master-password
  vault are included — the master password. "Save without a passphrase" is offered on the
  passphrase step only while nothing locked-only (credentials, host keys, embedded servers,
  plugins) is chosen.
- **Restore preview** decrypts, runs each section through its store's typed model and
  `VersionedStore` gate (older schemas are read forward, newer ones and unknown sections are
  refused) and compares items by id with the current store (new / differ / unchanged).
- **Restore** is per section: **merge** (add new items; keep or overwrite items with the same id —
  connections merge by their path-based id) or **replace** (settings are replace-only and always
  keep this machine's credential-storage mode). It is all-or-nothing across the chosen sections:

```mermaid
sequenceDiagram
    participant UI as Settings → Backup & restore
    participant BE as backup::restore
    participant Cred as Credential store
    participant Boot as Next start (backup::pending)
    UI->>BE: apply(file, passphrase, choices)
    BE->>BE: compute every chosen store's new file (validate, migrate, merge/replace)
    BE->>BE: write them to .backup-restore-staging + manifest
    BE->>Cred: set_many (atomic)
    BE->>BE: rename staging → .backup-restore-pending (commit)
    Note over BE,Cred: any failure: discard staging, put the credentials back
    UI->>BE: restart_after_backup_restore
    Boot->>Boot: snapshot originals → .backup-restore-rollback
    Boot->>Boot: swap every staged file in before any store loads
    Note over Boot: a failed file rolls every file back and shows a startup warning
```

Store files are swapped at the next start rather than live, so no running store ever has its file
changed underneath it (and cannot overwrite the restored data with stale in-memory state). The
startup swap snapshots the originals before touching anything, so a crash mid-swap resumes from the
original snapshot, and the manifest may only name known store files.

Credentials are made restart-atomic too. A master-password store imports right away and the restore
keeps a copy of the vault from before the import, which a failed swap puts back. The OS
keychain keeps no single file to put back, so a restart-applied restore **defers** its import
instead: the credentials are sealed with AES-256-GCM under a random key that lives only in
the OS keychain, staged with the stores, and imported once the credential store is available after a
successful swap. A failed swap deletes them, so the keychain is exactly as before the restore. Each
sealed entry records a hash of the value it replaces, so a crash mid-import is finished without
writing anything twice and a credential changed after the restore is never overwritten; the sealed
file and its key are deleted on both paths.

### Embedded-server passwords

`embedded_servers.json` keeps no password (they live in the credential store), so the
embedded-servers section never carries one; the passwords travel in the sealed credentials section
like connection passwords. A section that still holds a plaintext password is stripped on export
(with a warning), and restore moves the passwords of the items it keeps into the credential store in
the same all-or-nothing batch as the credentials, refusing while the store is locked and dropping
them (the preview says so) when credential storage is off.

### Trusted host keys and plugins

- **Trust stores** — `ssh_known_hosts.json` and `rdp_known_hosts.json` are sections of shape
  `TrustMap` (`host:port` → trusted fingerprints). They are **integrity-sensitive**: only exported
  in an encrypted backup and only restored from one (AES-GCM authenticates the whole contents, so a
  hand-edited file cannot inject a key). A **merge** is a union by host, but a host already trusted
  here always keeps exactly its current keys — whatever conflict strategy is picked — and the
  preview lists those hosts; only **replace** adopts the backup's keys.
- **Key and certificate details** — the display-only `ssh_known_hosts.meta.json` (each SSH key's
  type and trusted-on date) and `rdp_known_hosts.meta.json` (each RDP certificate's subject and
  trusted-on date) ride **best-effort** in their section's optional `details` field
  (`app/src-tauri/src/backup/key_details.rs`). A missing or unreadable file is backed up as no details;
  unusable or missing details in a backup are ignored. On
  restore the details file is staged with the trust store and keeps only details of keys the
  restored store trusts (replace prefers the backup's details, merge this machine's), so it can
  never add or change a trusted key.
- **Trust-store versioning** — the files keep a flat on-disk format, so the format version lives
  in a **sidecar**, `<file>.version` (`app/src-tauri/src/session/trust_store_file.rs`); no sidecar means v1. On load, a newer or unreadable
  version is never interpreted (its entries are not trusted) and the file is never written — the
  guard re-reads the sidecar on every write. A corrupt file is copied to a non-clobbering backup
  (`<file>.bak`, `<file>.bak.1`, …) before anything may overwrite it, then salvaged per host and per
  fingerprint; if the backup fails, writes are refused. Each case becomes a startup recovery
  warning. The backup section records the on-disk format version (`TRUST_STORE_SCHEMA_VERSION` is
  the current one); a section with a newer version is refused, and a restore never overwrites a
  store whose sidecar records a newer format.
- **Plugins** (`backup/plugins/`) — one section with every installed plugin's files
  (base64), its `plugin-state.json` record (including the signer record, as-is), its settings and
  the pinned publisher keys (each must still hash to its `keyId`). Encrypted-only as well. Each
  restored plugin's manifest must validate and name its directory, and file paths must stay inside
  it. Plugins over 16 MB, or past 24 MB in total, are skipped with a warning at export time.
- **Plugin trust is never restored** — `native-plugin-trust.json` (the global "native plugins on"
  switch and the per-plugin, library-hash-bound acknowledgments) is neither backed up nor written by
  a restore, and every restored **native** plugin comes back turned off. It loads only after the
  user turns it on and acknowledges trust on this machine.
- **Swap** — plugin directories are staged whole and swapped at startup by renames (the original
  moves into the rollback directory; a replace removes plugins not in the backup the same way), so
  a failure or crash restores the original directories exactly. The manifest format that can name
  plugin paths is version 2.
