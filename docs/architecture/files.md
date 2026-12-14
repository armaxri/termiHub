# files

## SSH File Transfer

```mermaid
sequenceDiagram
    participant UI as React UI
    participant Tauri as Tauri IPC
    participant FM as File Manager
    participant SFTP as SFTP Client
    participant Remote as SSH Server

    UI->>Tauri: sftp_download(session_id, remote_path)
    Tauri->>FM: download(session_id, remote_path)
    FM->>SFTP: open(remote_path)
    SFTP->>Remote: SSH_FXP_OPEN
    Remote-->>SFTP: File handle
    loop Read chunks
        SFTP->>Remote: SSH_FXP_READ
        Remote-->>SFTP: Data chunk
    end
    SFTP-->>FM: File contents
    FM-->>Tauri: Save to local path
    Tauri-->>UI: Download complete
```

## FTP Client Sessions and the Transfer Queue

termiHub ships a first-class **FTP/FTPS client** connection type (epic #1331, concept
`docs/concepts/implemented/ftp-client.html`, implements #518). It lets users connect to FTP servers for
remote file browsing and transfer and is **distinct** from the two pre-existing FTP-adjacent
features it must not be confused with: the **SFTP file browser** (an SSH subsystem,
`src-tauri/src/files/sftp.rs`) and the **embedded FTP _server_**
(`core/src/embedded_servers/ftp_server.rs`, `libunftp`, #728).

- **Backend** — `core/src/backends/ftp/` implements `ConnectionType` on top of the
  [`suppaftp`](https://crates.io/crates/suppaftp) crate. It handles plain FTP and FTPS
  (explicit `AUTH TLS` on 21, implicit TLS on 990), passive/active data connections, binary/ASCII
  transfer types, `MLSD`→`LIST` listing with multi-format parsers (`listing_parser.rs`), and
  robustness (`reconnect.rs`): `NOOP` keep-alive, auto-reconnect on control drop, and `EPSV`→`PASV`
  fallback. Because FTP has no interactive terminal, `write`/`resize` are no-ops and
  `file_browser()` returns the session's `FtpFileBrowser`. suppaftp runs on termiHub's native
  tokio runtime, and TLS uses **`tokio-rustls`** to match termiHub's rustls/russh stack (the
  concept originally proposed `async-native-tls`, and the first implementation used
  `async-rustls` on `async-std`; see the sync ledger in the concept).
- **Credentials** — FTP passwords resolve through the same credential-store path as SSH and are
  never written to `connections.json` or logs. Plain-FTP connections raise an **insecure-connection
  warning** (`src/utils/ftpSecurity.ts`, modal in `ConnectionList.tsx`) before the control channel
  opens, with a per-connection suppress option.
- **Transfer Queue** — a **connection-type-agnostic** subsystem (`src-tauri/src/files/transfer/`,
  frontend `src/components/TransferQueue/`) extends the pre-existing cancellable-transfer registry
  (#1245) with a queue, bounded per-session concurrency (2 by default), pause/resume, `REST`-based
  resume, and auto-retry (≤3, exponential backoff). It surfaces as a panel docked above the status
  bar with a minimized status-bar indicator, driven by `transfer-progress` events and generic
  `transfer_*` IPC commands. The panel is the one place transfers are listed: the file browser
  shows only a one-line summary that opens it, and the panel collapses into the indicator once
  every transfer has completed (#5625). That summary is the one report of a finished transfer
  (#5834): while it covers every queued transfer the indicator hides and the success toast stays
  away. A download's row records its local destination (`localPath` on the seed and row), so a
  finished download offers "Reveal in Finder" (per-platform wording), which opens the folder
  through `local_open_folder`. See
  [ADR-12](#adr-12-connection-type-agnostic-transfer-queue). SFTP, Docker and
  **local-disk copies** now use it too (PARITY-004, #3567): a local file copy
  above 8 MiB (`local_copy_start`, including local ↔ WSL copies over the
  `\\wsl$` UNC share) runs under the reserved `local` session through
  `core/src/files/transfer/local.rs`, writing a hidden temp file that is
  renamed over the destination only on completion. A local **folder** copy
  (#3605, `core/src/files/transfer/local_folder.rs`) is planned by one bounded
  walk (entries, depth, total size; refused up front beyond them), laid out
  directly — dirs, symlinks recreated not followed, small files; merging into an
  existing destination folder — and each large file queued as its own row in a
  cancel group (cancelling one cancels the folder's rest). Special files are
  skipped and reported. The group id is persisted with each row, so after an
  app restart the rehydrated rows keep it (#3613): a resumed row relaunches
  inside its rebuilt group, and cancelling any row — resumed or still waiting
  as a rehydrated paused row — cancels the folder's rest. The rows stay
  individual queue rows; the folder-level result the paste awaited does not
  survive the restart, so each row reports its own outcome afterwards.
  An **agent-hosted session** (local, SSH, Docker or WSL on a remote agent)
  uses the queue too (#3587), through `core/src/files/transfer/ranged.rs`. Its
  backend lives on the agent host, so the desktop moves the file in
  offset-addressed slices over `connection.files.read_range` /
  `write_range` (protocol 0.26.0), one 256 KiB request per chunk. A slice write
  names the offset it expects and the far side refuses it unless the file holds
  exactly that many bytes, so a retried or resumed upload can never splice at
  the wrong place. This was chosen over running the core executors on the agent:
  the local end of the copy is on the desktop, so the bytes cross the RPC
  either way, and stateless slices need no long-lived stream to pause, resume
  or abandon. `session_supports_transfer_queue` reports an agent session as
  queue-capable only when the agent advertises `fileRanges` and a zero-length
  probe read succeeds; a backend without ranged access, or a session
  started by an older session daemon, stays on the byte-based path.
  FTP serves slices too (#4113, `core/src/backends/ftp/file_browser.rs`):
  a read is `REST <offset>` + `RETR` with the data connection closed once the
  slice is in (not `ABOR`, whose extra reply varies by server and would
  desynchronise the control connection), a write is `STOR` at offset 0 and a
  `SIZE` that must equal the offset followed by `APPE` beyond it. It is offered
  only for binary transfers on a server that advertises `REST STREAM` (learned
  from `FEAT` on every connect); before the first connect the server is unknown,
  so the probe succeeds and a slice call on a server without it is refused.
  A **session folder paste** (local → session, session → session, session →
  local (#3912), or a byte-based backend) is still copied file by file from
  the frontend (`src/hooks/sessionFolderPaste.ts`), so it records a
  **folder-paste manifest** in `transfers.json` (`folderPastes`) before its
  first file and removes it once the whole folder landed (#3630). The session
  file browser's folder **Download** and dropped-folder **Upload** are recorded
  the same way, as a session → local and a local → session copy (#3983). A paste into
  the local disk records its destination with no session, and its Retry only
  needs the source's reconnected session. A manifest left at the next
  launch — a quit, crash or failure part-way — is shown as a notice whose
  Retry resolves both sides to their reconnected sessions (by saved connection
  id; session ids do not survive a restart) and continues the paste, skipping
  every file the destination already holds with the same size. Each tracked
  file transfer of such a paste is linked to its manifest (`folderPasteId` on
  the transfer record, #3643); at startup a record still linked to a recorded
  manifest is dropped instead of rehydrating as its own paused row, because
  its session id is gone and the notice's Retry re-copies the partly written
  file anyway — so the folder is reported as one unit. Drag-out
  staging downloads are never persisted: their directories are deleted at
  quit, and records under the staging root are pruned at startup (#3629).
  A rehydrated **FTP** transfer relaunches like an SFTP one (#3206): its
  session reference resolves to the live FTP session's connection settings,
  so the password comes from that session, never from `transfers.json`. Before
  every attempt the executor probes the server: `FEAT` says whether `REST
STREAM` and `MDTM` are supported, and `SIZE` + `MDTM` fingerprint the remote
  file. Without `REST STREAM` the transfer restarts from zero; without `MDTM`
  a resume is checked against the size only.
  A relaunch after a **crash** finds the destination partial past the last
  persisted checkpoint (the copy kept writing after it), and the resume gate
  restarts a partial longer than the checkpoint from zero. So every executor
  first trims the partial back to the checkpoint (#5609, #5611): a download's
  local file with `set_len`, an SFTP upload's remote file with a size-only
  `setstat` (re-checked with `stat`), a Docker upload's with `truncate` or
  `dd` in the container, and a ranged upload's through
  `RangedTransferTarget::truncate` — for an agent-hosted session the agent's
  `connection.files.truncate` (protocol 0.41.0, #5736), which shortens a
  regular file without following a symlink, never extends it and answers the
  size afterwards. FTP has no command to shorten a remote file, and an agent
  without `fileTruncate` (or a session started by an older agent) cannot
  either, so such an upload restarts from zero and the row says why ("remote
  partial is past the last checkpoint and cannot be trimmed"); a failed trim
  restarts the same way with the error.
  A **download** never writes the file it replaces (#7299): every executor
  (SFTP, FTP, Docker, ranged, and the local copy) writes a hidden sibling,
  `.<name>.<transfer id>.termihub-part` (`core/src/files/partial.rs`), and
  renames it over the destination only after the last byte and a sync. Until
  then the destination holds what the user had: a cancel removes only the
  partial, and a pause or a failure keeps it for the resume or retry (the
  relaunch finds it again through the transfer id). The rename keeps the
  replaced file's permission bits, and a symlink at the destination keeps
  pointing at the file that is replaced. An **upload**, and a remote-to-remote
  copy, does the same on the server where it can replace a file in one step
  (#7299): SFTP writes the hidden sibling and moves it over the destination
  with `posix-rename@openssh.com` (sent as a raw extended request,
  `core/src/backends/ssh/sftp_replace.rs`) after copying the replaced file's
  mode onto it; FTP uses `RNFR`/`RNTO` when the server lets `RNTO` replace an
  existing file (probed once per server, `core/src/backends/ftp/replace.rs`).
  An agent-hosted end does it through the agent (#7361): the ranged executor
  asks `RangedTransferTarget::plan_replace` before the first byte and
  `replace` after the last, which the desktop sends as
  `connection.files.rename` with `replace` (protocol 0.57.0, capability
  `fileReplace`); on its own host the agent answers from
  `core/src/files/replace.rs`, a `rename(2)` within the destination's folder
  that keeps the replaced file's mode. For an SSH session the agent itself
  opens to another machine (#7370) the agent forwards both calls to the
  session daemon (`replace_plan` / `replace` in
  `agent/src/daemon/files_rpc.rs`, advertised by the daemon's
  `CAP2_FILE_REPLACE` bit), where the session's SFTP browser answers them
  with the same posix-rename plan as a direct SFTP upload.
  A Docker container does it with two `docker exec` scripts (#7360,
  `core/src/backends/docker/transfer.rs`): one plans the upload before any
  byte is written (it creates the partial to prove the folder allows it), the
  other copies the replaced file's mode (and, where allowed, its owner) onto
  the partial and `mv -f`s it over the destination (`core/src/files/replace_sh.rs`).
  A Docker session an agent opens answers the session daemon with the same
  two scripts, and a WSL session runs them inside its distribution with
  `wsl.exe --exec sh` (#7375): the `\\wsl$` share the partial is written
  through reports no hard-link count, so only the distribution can tell a
  file with a second name apart.
  Where that is not possible — no posix-rename, a symlinked or hard-linked
  destination, a file that is not writable on an agent host, a folder that
  refuses the partial, an FTP server that will not rename over a file, an
  agent without `fileReplace`, an FTP session the agent itself opens to
  another machine, a WSL distribution that cannot be asked, or a session daemon started by an agent from
  before #7370 — the transfer writes in place as before, its row is
  flagged `inPlace`, and its Cancel control says the remote file may be left
  partly written. Either way a cancel removes only what the transfer created
  (the partial, or a destination that was not there), never the user's file.
  The embedded TFTP server receives an upload the same way (#7315), and the
  HTTP and TFTP servers serve a path only when it lies inside the shared folder
  after every symbolic link is followed (`core/src/embedded_servers/confine.rs`),
  as the FTP server's storage backend already does.
  A remote-to-remote copy does the same for its destination end (#5737): the
  per-attempt probe trims the destination partial through that end's truncate
  (SFTP `setstat`, the container's `truncate`/`dd`,
  `RangedTransferTarget::truncate`), then resumes reading the source from the
  checkpoint only while its size + mtime fingerprint is unchanged.
  A **remote-to-remote** copy
  streams between two sessions with no local staging file
  (`core/src/files/transfer/remote_copy.rs`); either end may be SFTP (a
  dedicated channel per attempt), Docker (a streaming `docker exec` per
  attempt, #3586) or an agent-hosted session that passes the ranged probe
  (one 256 KiB `read_range` / `write_range` request per chunk, each write
  stating the offset the destination must already hold, #4115), while an FTP
  end or an agent without `fileRanges` keeps the frontend's byte-based
  read/write fallback. It persists its source endpoint (`remoteSource`:
  session reference + path, plus `containerId` for a Docker source or `agent`
  for an agent-hosted one; a Docker destination keeps `docker`, an
  agent-hosted one `agent`) and relaunches by re-attaching both ends — a
  Docker end by its exact container id, an agent end by its session identity
  (see below); the source is checked against the persisted size and mtime
  like any other relaunch.
  After a restart the original session id is gone, so each SFTP/FTP record
  (and each end of a remote-to-remote copy) also keeps `savedConnectionId`: the
  id of the saved connection its session was opened for, which the frontend
  names in `create_connection` and the session manager binds to the session
  (#3876). A relaunch then prefers a live session — the original, or one the
  user reopened for the same saved connection — and otherwise resolves the
  connection's password or key passphrase from the **unlocked** credential
  store under its existing store key (the jump-host resolver's rule, so named
  credentials and per-file scopes apply) and connects unattended. It never
  prompts: a locked store or a secret that is not stored keeps the row
  **paused** with "Needs credentials — open the connection to resume". Such a
  row resumes by itself (#3883) when a session opens for its saved connection
  or the credential store is unlocked: it goes through the normal resume path
  inside the unattended scope, so it never prompts, and a secret that is still
  missing pauses it again. Only rows paused for this reason resume on their
  own; one the user pauses, resumes or cancels leaves the in-memory wait list
  (`files/transfer/relaunch_auto.rs`).
  The secret lives only in the relaunch's in-memory settings, never in
  `transfers.json`.
  An **agent-hosted** (ranged) transfer keeps `agent` instead (#4114): the
  agent id, the agent-side session id and the saved agent definition the
  session was opened from — ids only; the session's credentials stay with the
  agent. A relaunch looks for a live agent session by that identity: the same
  agent-side session, or one opened from the same definition on the same
  agent (never another agent's, never another definition's, so a partial is
  never resumed into a different file system), checks it with the zero-length
  ranged probe, and runs `run_ranged_transfer` from the persisted offset
  behind the usual resume gate. Before the agent is reconnected the row stays
  **paused** with "Agent session unavailable — reconnect the agent and open
  the connection to resume", and resumes by itself once a matching agent
  session opens (the same in-memory wait list, triggered from
  `create_connection`; `files/transfer/relaunch_agent.rs`).
- **Desktop and agent** — the `ftp` cargo feature (on by default) registers the backend in both
  `src-tauri/src/session/registry.rs::build_desktop_registry()` and the agent's
  `agent/src/registry.rs::build_registry()` (PARITY-003), so an agent-hosted FTP connection uses
  the same core backend.
- **Sidebar browsing** — FTP sessions browse in the sidebar file tree like every other remote
  type (#1335): an FTP tab puts the file browser in `session` mode, and listing, file operations
  and editing go through the connection-type-agnostic `session_*` commands, which resolve the
  session's `file_browser()` (`src-tauri/src/session/file_ops.rs`). SSH converged on the same
  path (#2421). Uploads and downloads run through the Transfer Queue.
