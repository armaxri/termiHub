# Files and Transfers

termiHub browses and transfers files for every connection type that has a file system: local
disk, SFTP (SSH), FTP/FTPS, Docker containers, WSL distributions and agent-hosted sessions. All
of them share one browser abstraction and one transfer queue. Decision record:
[ADR-12](../architecture.md#adr-12-connection-type-agnostic-transfer-queue).

## Browsing

- **One trait.** `FileBrowser` (`crates/core/src/files/browser.rs`) is the single file interface. A
  session exposes it through `ConnectionType::file_browser()`; the local disk uses
  `LocalFileBrowser`.
- **One command path.** The sidebar file browser and editor tabs go through the
  connection-agnostic `session_*` commands (`session_list_files`, `session_read_file`,
  `session_write_file`, …), which resolve the session's browser
  (`app/src-tauri/src/session/file_ops.rs`). One listing carries at most 50,000 entries;
  `session_list_files_page` answers a larger folder a page at a time with the cursor of the next
  page. The sidebar shows the first page and loads more on request, and folder copies follow
  every page. Local-disk commands (`commands/files.rs`) are async and
  run on the blocking pool with timeouts (`files/off_main.rs`).
- **Desktop extras** (`app/src-tauri/src/files/`): bookmarks, folder watching, local copies, drag-out
  to the OS (`drag_out.rs`), and opening folders.
- **Views.** The sidebar `FileBrowser` follows the active tab's session; the `TransferView` tab
  (`app/src/components/TransferView/`) shows two panes for copying between any two endpoints; the
  `file-browser@<clientId>` region holds per-window browser state.

## The transfer queue

```mermaid
flowchart LR
    UI[File browser /<br/>transfer view] -->|enqueue| Q[TransferRegistry<br/>crates/core/src/files/transfer/]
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
    Q <-->|transfers.json| PERSIST[persist + relaunch<br/>app/src-tauri/src/files/transfer/]
```

- **States** follow the [transfer state machine](#transfer-state-machine). Generic commands drive
  it: `transfer_pause`, `transfer_resume`, `transfer_cancel`, `transfer_retry`.
- **Scheduling.** Transfers queue per session in FIFO order, two active at a time by default
  (`DEFAULT_MAX_CONCURRENT`, `scheduler.rs`). Progress events are throttled to one per 100 ms and
  carry an ETA. An attempt that moves no bytes for 60 s (`STALL_TIMEOUT`) is abandoned as stalled
  and retried.
- **UI.** The `TransferQueue` panel (`app/src/components/TransferQueue/`), docked above the status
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
  (`app/src/hooks/sessionFolderPaste.ts`) record a folder-paste manifest in `transfers.json` until the
  whole folder lands. A manifest left over at launch becomes a notice whose Retry resumes the
  paste, skipping files the destination already holds with the same size.
- **Symbolic links to folders are never followed** by a folder copy between this computer and a
  session (upload, download, pane copy, folder paste; `app/src/services/folderWalkGuard.ts`).
  Following one would copy what it points at, which can lie outside the chosen folder, and a
  `loop -> .` link would never end. An upload recreates the link on a session that can hold
  links (SFTP, an agent); otherwise, and always on a download, the link is skipped and listed in
  one failure toast, and a move keeps its source. A file link is still copied as its file. As a
  backstop for a backend that cannot tell a link from a folder (FTP `MLSD`), the walk stops with
  an error past 32 folder levels or 1,000,000 entries, counted page by page in a paged folder so a
  peer that lists without end stops at the bound. Past 10,000 entries, one toast shows how many the
  copy has found so far. Drag-out staging and the server-side SFTP copy follow the same rule.

### Transfer state machine

The states and transitions are a pure module with no I/O (`crates/core/src/files/transfer/state.rs`), so
every valid and invalid transition is unit-tested without a server.

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Active: slot free
    Active --> Paused: pause
    Active --> Completed: done
    Active --> Failed: error
    Active --> Cancelled: cancel
    Paused --> Queued: resume
    Paused --> Cancelled: cancel
    Failed --> Queued: retry (auto or manual)
    Failed --> Cancelled: cancel
    Completed --> [*]
    Cancelled --> [*]
```

- **Resume re-queues.** A paused transfer releases its concurrency slot, so resuming returns it to
  `Queued` and the scheduler may start another queued transfer first.
- **Retry budget.** A transfer gets 3 attempts (`MAX_RETRIES`). After a failed attempt the executor
  waits 1 s, then 2 s (`retry.rs`, cancellable), and re-queues it; `Failed` carries the attempt
  count, so the row shows `failed (n/3)`. After the third failure only a manual Retry re-queues it.
- **Typed failure cause.** Each executor maps its errors to a `TransferFailure`
  (`crates/core/src/files/transfer/failure.rs`): the file browser's `FileErrorKind` plus the side
  that refused (`local` / `remote`). The `transfer-progress` event carries it as `code` (the
  `IpcErrorCode` slug) and `side`, and the row words it with the file browser's
  `describeFileOpFailure`, keeping the engine's text for the tooltip. No permission, a missing path
  and a full disk fail at once, without spending the retry budget. SFTP has no "disk full" status:
  OpenSSH answers a write that hits `ENOSPC` with the bare `SSH_FX_FAILURE`, so a bare failure on
  an upload's write or close counts as a full disk only when `statvfs@openssh.com` shows no space
  left. FTP replies 452 and 552 are a full disk.
- **Retrying reads as active.** The event of a failed attempt that is retried carries
  `state: active` with the error, its `code` and the attempt count, so the row says "Connection
  lost, retrying (2 of 3)…" with an amber bar; the next attempt's progress clears it.
- **A dropped session parks its transfers.** When a session (SFTP/FTP) transfer's last attempt
  fails with `connection_lost` while its session is gone and its tab can still bring it back
  (reconnecting, or dropped with Reconnect), the desktop sink pauses the row with "Waiting for
  the connection to come back" instead of failing it, keeps its record and offset, and puts it on
  the `relaunch_auto` wait list for that tab (`app/src-tauri/src/files/transfer/relaunch_link.rs`).
  A watch reads the tab's session lifecycle: once the tab runs a new session the record is pointed
  at it and relaunched from its checkpoint; once the session is given up (reconnect failed, the
  user disconnected, the session is lost or the tab closed) the row fails with `connection_lost`.
  The file browser's and the transfer view's lost-link line name the waiting transfers.
- `Completed` and `Cancelled` are terminal. The state crosses to the frontend as a lowercase string
  in the `transfer-progress` payload.

## SFTP sessions

An SSH session's file browser (`SftpFileBrowser`, `crates/core/src/backends/ssh/`) is the SFTP session:
there is no separate SFTP connection that could outlive its tab.

- **Browsing** shares one SFTP channel on the session's SSH connection.
- **Each transfer attempt** opens its own SFTP channel on that connection
  (`crates/core/src/files/transfer/sftp.rs`), so browsing stays responsive while a transfer runs, and a
  broken channel is replaced on the next attempt.
- **Open Connections** lists every open transfer (running, paused, waiting, queued and failed)
  with the Transfers panel's own rows and controls. Its header carries the panel footer's bulk
  controls, the one `TransferBulkControls` component: Pause all, Resume all and Cancel all, by the
  same rules, with the same confirm and the same partial-failure toast.
- **Every Cancel asks by one rule**: a row's, a folder row's and Cancel all go through the one
  `useCancelConfirm` hook (`cancelLoss` in `transferLeftover.ts`), which asks before discarding
  100 MB or more, or a started in-place upload, and offers Pause instead.
- **Quit** cancels every in-flight transfer before the sessions close
  (`TransferRegistry::cancel_all`), so no half-written file keeps a channel open during teardown.
  The quit sweep marks the queue as tearing down, so the persisted records stay resumable.

## Read-only files and sudo save

The editor detects a read-only remote file when it opens it, and can save it with `sudo` over the
same SSH connection.

- **Detection.** `FileEntry.writable` is a hint from the permission bits: `Some(false)` only when no
  write bit is set at all, because SFTP reports no uid/gid. The editor also runs
  `session_check_writable`, which opens the file for writing without truncating it and closes it
  again. A denied open marks the file read-only (badge and banner); an unknown result keeps the
  normal save, which offers **Retry with sudo** if the write fails.
- **Local files.** `local_stat` asks the OS whether the current user may write the file
  (`access(2)` with `W_OK` on Unix, the read-only attribute on Windows), so a local read-only file
  gets the same badge and banner before Save. Listings leave `writable` unset.
- **One route.** `readOnlyRoute` (`app/src/components/FileEditor/readOnly.ts`) decides the way on
  for a read-only file, and both the toolbar button and the banner read it: **Save with sudo…** when
  a shell can elevate, Save through sudo once elevated, else Save disabled and **Save a copy…**.
- **Capability.** `session_has_exec_capability` reports whether the connection can open an exec
  channel. SFTP-only and relayed connections cannot, so they get no sudo option. FTP has no
  elevated save.
- **Elevated save** (`session_write_file_elevated`, `crates/core/src/backends/ssh/sftp_ops.rs`): the
  content is written to a temporary file over SFTP. An exec channel then runs
  `env LC_ALL=C LANG=C LANGUAGE= sudo -k -S -p <unique prompt> /bin/sh -c <fixed script>`, with the
  temporary and destination paths passed as arguments, never interpolated. The script prints an
  authorization marker, rewrites the destination with `cat tmp > dest` (keeping its owner, mode
  and ACLs) and removes the temporary file, also on failure. The password goes to stdin only.
- **Result classification** is locale-independent: the marker plus exit 0 is success; the unique
  prompt appearing twice means a wrong password (re-promptable); once means the user may not run
  the command; exit 127 means `sudo` is missing; `requiretty` gets its own message.
- **Password reuse.** After a successful elevated save the editor stays in elevated mode and can
  keep the password in memory for that editor. With the credential store unlocked, the password
  can be saved as a `SudoPassword` credential keyed by the host label (`user@host:port`, see
  [Credentials](credentials.md#credential-types)). A stored password the host rejects is kept and
  the user is prompted.

## Safe replacement

A transfer never destroys the user's file before the new one is complete:

- **Downloads** write a hidden sibling, `.<name>.<transfer id>.termihub-part`
  (`crates/core/src/files/partial.rs`), and rename it over the destination after the last byte and a
  sync, keeping the replaced file's permissions and any symlink at the destination. Cancel removes
  only the partial; pause and failure keep it for the resume.
- **Uploads and remote copies** do the same on the far side where it can replace in one step:
  SFTP with `posix-rename@openssh.com` (`crates/core/src/backends/ssh/sftp_replace.rs`), FTP with
  `RNFR`/`RNTO` when the server allows replacing (`crates/core/src/backends/ftp/replace.rs`), an agent
  host with `connection.files.rename` + `replace` (capability `fileReplace`), Docker and WSL with
  two shell scripts run in the container or distribution (`crates/core/src/files/replace_sh.rs`).
- Where that is impossible (no posix-rename, a symlinked or hard-linked destination, a server that
  will not rename over a file, an agent without `fileReplace`), the transfer writes in place, its
  row is flagged `inPlace`, and its Cancel says the remote file may be left partly written. A
  cancel removes only what the transfer created.
- **Permission bits of a new file.** A file a transfer creates carries its source's `rwx` bits
  (`mode & 0o777`, never setuid, setgid or sticky), as OpenSSH `sftp` does: a `0600` secret stays
  `0600` and a `0755` script keeps `+x`. This holds for uploads, downloads, local copies and copies
  between sessions over SFTP, Docker and agent-hosted sessions (`crates/core/src/files/transfer/mode.rs`).
  While its bytes arrive the file (the partial, or a new in-place destination) is owner-only
  (`0600`); the source's bits are applied once it is complete, before the final rename. A file that
  replaces an existing one takes that file's bits instead. Where the source's bits are unknown (a
  Windows source, FTP, an agent without `connection.files.set_permissions`), the file gets the
  defaults. Setting the bits is best-effort and never fails a finished transfer.
- **Editor saves** (the whole-file `write_file` behind the editor, "New file" and the VS Code
  flow) do the same, so an interrupted save leaves the old file whole: the local host and an agent
  host through `write_replacing` (`crates/core/src/files/replace.rs`), SFTP through
  `save_replacing` (`sftp_replace.rs`), Docker through one `sh` script that decodes into the partial
  and swaps it (`write_file_script` in `replace_sh.rs`), FTP through `save`
  (`crates/core/src/backends/ftp/save.rs`) with `RNFR`/`RNTO`. The partial gets a random tag and
  takes the replaced file's mode and, where allowed, its owner. A symlink, a file with another hard
  link, a file we may not write, a folder that refuses the partial, or a server without
  posix-rename is written in place, as is a file whose final rename fails (it is still unchanged
  then). FTP reads the kind, mode and link count from `MLST` (`UNIX.mode`) and the `LIST` long
  name, sets the mode with `SITE CHMOD`, and tests write access with an empty `APPE`; a server that
  will not rename over a file, or whose mode cannot be read or set, gets the in-place `STOR`.
- The embedded TFTP server receives uploads the same way, and the HTTP and TFTP servers serve a
  path only when it lies inside the shared folder after following every symlink
  (`crates/core/src/embedded_servers/confine.rs`).
- **Names that one folder treats as one.** macOS and Windows folders compare names without case
  (and macOS without Unicode normalization), so `Readme.md` would replace `README.md`. The
  conflict prompts compare names that way for a local destination on those systems
  (`app/src/utils/fileDragMove.ts`), and a confirmed replacement is written under the existing
  spelling. The final rename of a download refuses a destination that exists only under another
  spelling, so a path that skipped the prompt cannot replace it either. In a folder copy onto
  such a folder, a sibling that differs from an earlier one only in case (`Makefile`, `makefile`)
  is skipped and listed in the failure toast instead of overwriting it
  (`app/src/services/remoteNameGuard.ts`).
- **Nothing is replaced without a confirmed Replace.** `session_upload` / `session_download` and
  their byte-based fallbacks take an `overwrite` flag that only the file browser's or the transfer
  view's confirmed Replace (or a Save dialog, which asks itself) sets. Without it the command
  refuses a destination that exists — as the destination's own lookup sees it, so also a name in
  another case on a case-insensitive folder or server — with an `already_exists` error, which
  re-opens the prompt. A queued transfer keeps the decision on its handle and in `transfers.json`:
  the final move of a download (a hard link, which the filesystem refuses over an existing name)
  and of a staged upload refuse a destination that appeared meanwhile, an in-place upload writes
  nothing over one, and the refusal fails the row at once, also after a Retry or a relaunch.
  Local copies (`local_copy_start`: a drop onto the local pane, a local paste) and
  session-to-session copies (`session_copy_remote` and the `session_write_file` byte fallback) take
  the same flag. A local copy refuses an existing destination file or folder before it writes
  anything; its direct copy goes through a partial moved in with a hard link, and its queued files
  carry the decision like a download. A session-to-session copy refuses before an in-place write
  and checks again before a staged copy's final move. An editor saving the file it opened writes
  with `overwrite` set.
- **Names that are not valid UTF-8.** A listing decodes them lossily (the bytes become U+FFFD),
  so the name and path it reports do not address the file. A folder copy skips and reports such a
  name in either direction, a picked entry is refused, and the local file operations refuse a
  path whose name has such a twin in its folder (`ensure_addressable` in
  `crates/core/src/files/local.rs`) instead of acting on another file. The local listing (on the
  desktop and on the agent) and the SFTP listing set `undecodableName` on such an entry; the file
  browser dims and marks the row and says why in its tooltip and menu
  (`app/src/utils/undecodableName.ts`). FTP, Docker and WSL listings cannot set the flag, so the
  copy engines still fall back to the U+FFFD in the name.
- **Acting by raw bytes.** On Unix the local listing and stat also send such an entry's path as
  raw bytes (`rawPath`, unpadded base64url; `crates/core/src/files/raw_path.rs`). So do the SFTP
  listing and stat on any desktop: `russh-sftp`'s `raw-string` feature keeps the bytes the server
  sent (`crates/core/src/backends/ssh/sftp_path.rs`). The file
  browser downloads, renames and deletes the entry by its **raw address**: a NUL, `raw:` and the
  `rawPath`, given in place of the path to the same commands and agent methods as any other path.
  No real path holds a NUL, so every layer passes it through as text, and only the local
  filesystem functions and the SFTP backend decode it into the path's bytes. A sudo save of such
  a file is refused: its script takes the path as shell text. The frontend makes the raw address the
  entry's `path` as the listing arrives (`addressedEntry` in `app/src/services/api.ts`), so the
  clipboard, the editor tab, navigation and every action reach the entry by its bytes.
- **Folders of such a name.** Opening one lists it by its raw address; every child's path is then
  not valid UTF-8 either, so it carries `rawPath` with `undecodableName` unset. A path is built
  on bytes (`app/src/utils/rawPath.ts`, `address_of_bytes` in core): a child is the parent's bytes,
  `/` and its name's bytes; a parent is the bytes up to the last `/`; and a result that is valid
  UTF-8 is always plain text, so one location has one spelling on both sides. The breadcrumb, the
  path bar, the editor header and the Transfer Queue show the lossy text, and each breadcrumb
  segment navigates by its bytes. A copy keeps a name's bytes, and the name-conflict check
  compares such a name by its bytes, never with a sibling named by its lossy text.
- **Typed paths.** The path bar's editor and the **Move to…** / **Copy to…** destination show such
  a folder's lossy text (`resolveTypedPath` in `app/src/utils/rawPath.ts`). Typed text that keeps
  the shown text of the current folder or of a raw ancestor, as whole segments, keeps that
  prefix's bytes, and the rest is joined onto them; so submitting it unchanged, or with `/sub`
  appended, reaches the raw folder. A relative destination is joined onto the raw folder's bytes.
  Any other typed text that holds U+FFFD is refused with an inline reason: it could name the raw
  folder or a folder whose name really holds U+FFFD (its lossy twin). Such a folder is still
  reached from the listing or the breadcrumbs.
- **Copies and the transfer queue.** A raw address travels through the transfer queue as text: the
  queue keeps, persists and relaunches it as such, the row shows its lossy text, and every local
  file a transfer opens (the local copy executor, and the local end of an SFTP, FTP, Docker or
  agent transfer) is decoded by `raw_path::fs_path`. Its partial is built on the destination's
  bytes. So a large file of such a path gets a queue row, progress and resume like any other. A
  name that is not valid UTF-8 is copied by its bytes wherever both sides hold names as bytes:
  within the filesystem it was listed on (the local disk, one session), and between this computer
  on Linux, an agent host and an SFTP server (`session_keeps_raw_names`,
  `FilesystemId::keeps_raw_names`). The
  destination is joined on the name's bytes (`joinEntryName`). Onto macOS (APFS refuses such a
  name), Windows (UTF-16 names) and an SFTP, FTP, Docker or WSL session it is still skipped and
  reported (`RemoteNameGuard`).
- **What stays disabled.** Actions that hand the path to another program as text (Copy path, Open
  in VS Code, the file manager, sharing a folder, a symlink to it) stay disabled for such an entry
  and below such a folder. Every action but **Copy name** stays disabled for an entry without
  `rawPath`: an SFTP listing, an older agent, and Windows, whose names are UTF-16 rather than
  bytes.

## Persistence and relaunch

Transfers survive an app restart (`app/src-tauri/src/files/transfer/`, `transfers.json`):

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

The `ftp` connection type (`crates/core/src/backends/ftp/`) is a file-only session: it reports the
capability `terminal: false`, `write`/`resize` are no-ops, and `file_browser()` returns its
`FtpFileBrowser`. A connection whose type reports `terminal: false` opens a file-browser tab
(`FileBrowserTab`) instead of a terminal; nothing in the frontend is specific to FTP. It is
distinct from the SFTP browser and from the embedded FTP **server** (see [Services](services.md)).

- Built on `suppaftp` on the tokio runtime, with FTPS through rustls: explicit (`AUTH TLS` on 21) or implicit (990), passive or active data connections, binary or ASCII mode.
- Listing tries `MLSD` and falls back to `LIST` with multi-format parsers (`listing_parser.rs`).
- Listing names decode as UTF-8 with a Latin-1 fallback, so no byte is lost.
- Robustness (`reconnect.rs`): a `NOOP` keep-alive (`keepAliveSecs`, default 60 s, `0` turns it
  off), control-channel reconnect with the per-operation retry override (see
  [Sessions](sessions.md#policy)), `EPSV` → `PASV` fallback.
- Anonymous login sends the user `anonymous` with the password `anonymous@termihub`; the editor
  then hides the username and password fields.
- Passwords resolve through the credential store like SSH and never reach `connections.json` or
  logs. The schema has the shared `savePassword` row (hidden for anonymous login): on, a typed
  password is kept in the store on Save and read back at connect; off, it is used for that
  connect only. A plain-FTP connection shows an insecure-connection warning first
  (`app/src/utils/ftpSecurity.ts`), with FTPS offered.
- Registered on the desktop and the agent, so an agent-hosted FTP connection uses the same
  backend.
