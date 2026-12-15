# Files and Transfers

termiHub browses and transfers files for every connection type that has a file system: local
disk, SFTP (SSH), FTP/FTPS, Docker containers, WSL distributions and agent-hosted sessions. All
of them share one browser abstraction and one transfer queue. Decision record:
[ADR-12](../architecture.md#adr-12-connection-type-agnostic-transfer-queue).

## Browsing

- **One trait.** `FileBrowser` (`core/src/files/browser.rs`) is the single file interface. A
  session exposes it through `ConnectionType::file_browser()`; the local disk uses
  `LocalFileBrowser`.
- **One command path.** The sidebar file browser and editor tabs go through the
  connection-agnostic `session_*` commands (`session_list_files`, `session_read_file`,
  `session_write_file`, …), which resolve the session's browser
  (`src-tauri/src/session/file_ops.rs`). Local-disk commands (`commands/files.rs`) are async and
  run on the blocking pool with timeouts (`files/off_main.rs`).
- **Desktop extras** (`src-tauri/src/files/`): bookmarks, folder watching, local copies, drag-out
  to the OS (`drag_out.rs`), and opening folders.
- **Views.** The sidebar `FileBrowser` follows the active tab's session; the `TransferView` tab
  (`src/components/TransferView/`) shows two panes for copying between any two endpoints; the
  `file-browser@<clientId>` region holds per-window browser state.

## The transfer queue

```mermaid
flowchart LR
    UI[File browser /<br/>transfer view] -->|enqueue| Q[TransferRegistry<br/>core/src/files/transfer/]
    Q --> S[Per-session scheduler<br/>2 concurrent by default]
    S --> E{Executor}
    E --> SFTP[sftp.rs]
    E --> FTP[ftp.rs]
    E --> DOCK[docker.rs]
    E --> LOC[local.rs /<br/>local_folder.rs]
    E --> RNG[ranged.rs<br/>agent sessions]
    E --> RR[remote_copy.rs<br/>session to session]
    Q -->|transfer-progress| P[transfers region]
    P --> PANEL[TransferQueue panel<br/>+ status-bar indicator]
    Q <-->|transfers.json| PERSIST[persist + relaunch<br/>src-tauri/src/files/transfer/]
```

- **States**: queued, active, paused, completed, failed (auto-retry up to 3 times with exponential
  backoff), cancelled. Generic commands drive it: `transfer_pause`, `transfer_resume`,
  `transfer_cancel`, `transfer_retry`.
- **UI.** The `TransferQueue` panel (`src/components/TransferQueue/`), docked above the status
  bar, is the one list of transfers; it collapses into a status-bar indicator once everything has
  finished. A finished download offers "Reveal in Finder" (per-platform wording).
- **Local copies** above 8 MiB (`local_copy_start`, including local ↔ WSL over `\\wsl$`) run in
  the queue under the reserved `local` session. A local **folder** copy is planned by one bounded
  walk (entries, depth, size), creates directories and symlinks directly, and queues each large
  file as its own row in a cancel group; cancelling one row cancels the rest of the folder.
- **Agent-hosted sessions** use ranged transfers (`ranged.rs`): offset-addressed 256 KiB slices
  over `connection.files.read_range` / `write_range`. Each write names the offset the far side
  must already hold, so a retried or resumed upload can never splice in the wrong place. A
  session is queue-capable only when the agent advertises `fileRanges` and a zero-length probe
  read succeeds; otherwise it uses the frontend's byte-based copy.
- **FTP** serves slices too: `REST <offset>` + `RETR` (closing the data connection rather than
  `ABOR`), and `STOR` / `APPE` after a `SIZE` check, only on servers that advertise
  `REST STREAM`.
- **Remote-to-remote** copies (`remote_copy.rs`) stream between two sessions without a local
  staging file; either end may be SFTP, Docker or a ranged agent session. An FTP end uses the
  byte-based fallback.
- **Session folder pastes** that are copied file by file from the frontend
  (`src/hooks/sessionFolderPaste.ts`) record a folder-paste manifest in `transfers.json` until the
  whole folder lands. A manifest left over at launch becomes a notice whose Retry resumes the
  paste, skipping files the destination already holds with the same size.

## Safe replacement

A transfer never destroys the user's file before the new one is complete:

- **Downloads** write a hidden sibling, `.<name>.<transfer id>.termihub-part`
  (`core/src/files/partial.rs`), and rename it over the destination after the last byte and a
  sync, keeping the replaced file's permissions and any symlink at the destination. Cancel removes
  only the partial; pause and failure keep it for the resume.
- **Uploads and remote copies** do the same on the far side where it can replace in one step:
  SFTP with `posix-rename@openssh.com` (`core/src/backends/ssh/sftp_replace.rs`), FTP with
  `RNFR`/`RNTO` when the server allows replacing (`core/src/backends/ftp/replace.rs`), an agent
  host with `connection.files.rename` + `replace` (capability `fileReplace`), Docker and WSL with
  two shell scripts run in the container or distribution (`core/src/files/replace_sh.rs`).
- Where that is impossible (no posix-rename, a symlinked or hard-linked destination, a server that
  will not rename over a file, an agent without `fileReplace`), the transfer writes in place, its
  row is flagged `inPlace`, and its Cancel says the remote file may be left partly written. A
  cancel removes only what the transfer created.
- The embedded TFTP server receives uploads the same way, and the HTTP and TFTP servers serve a
  path only when it lies inside the shared folder after following every symlink
  (`core/src/embedded_servers/confine.rs`).

## Persistence and relaunch

Transfers survive an app restart (`src-tauri/src/files/transfer/`, `transfers.json`):

- **Resume gate.** Before every attempt the executor fingerprints the source (size + mtime; FTP
  via `SIZE` + `MDTM`) and resumes from the persisted checkpoint only when it is unchanged. A
  partial longer than the checkpoint (the copy kept writing after it, then crashed) is first
  trimmed back: `set_len` locally, a size-only `setstat` over SFTP, `truncate`/`dd` in a container,
  `connection.files.truncate` on an agent. FTP cannot shorten a remote file, so such an upload
  restarts from zero and the row says why.
- **Re-finding the session.** Session ids do not survive a restart, so each record keeps the
  `savedConnectionId` its session was opened for. A relaunch prefers a live session for that
  connection; otherwise it resolves the password or key passphrase from the **unlocked**
  credential store and connects unattended. It never prompts: a locked store or a missing secret
  keeps the row paused with "Needs credentials — open the connection to resume", and the row
  resumes by itself when a session opens for that connection or the store is unlocked
  (`relaunch_auto.rs`). Secrets are never written to `transfers.json`.
- **Agent transfers** keep the agent id, agent-side session id and saved agent definition (ids
  only). They resume only into the same agent session, or one opened from the same definition on
  the same agent, so a partial is never resumed into another file system (`relaunch_agent.rs`).
- **Docker** ends re-attach by exact container id; drag-out staging downloads are never persisted.

## FTP client

The `ftp` connection type (`core/src/backends/ftp/`, concept
[`ftp-client.html`](../concepts/implemented/ftp-client.html)) is a file-only session: no terminal,
`write`/`resize` are no-ops, and `file_browser()` returns its `FtpFileBrowser`. It is distinct
from the SFTP browser and from the embedded FTP **server** (see [Services](services.md)).

- Built on `suppaftp` on the tokio runtime, with FTPS through rustls: explicit (`AUTH TLS` on 21) or implicit (990), passive or active data connections, binary or ASCII mode.
- Listing tries `MLSD` and falls back to `LIST` with multi-format parsers (`listing_parser.rs`).
- Robustness (`reconnect.rs`): `NOOP` keep-alive, control-channel reconnect with the per-operation
  retry override, `EPSV` → `PASV` fallback.
- Passwords resolve through the credential store like SSH and never reach `connections.json` or
  logs. A plain-FTP connection shows an insecure-connection warning first
  (`src/utils/ftpSecurity.ts`), with FTPS offered.
- Registered on the desktop and the agent, so an agent-hosted FTP connection uses the same
  backend.
