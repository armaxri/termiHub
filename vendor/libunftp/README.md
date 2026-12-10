# libunftp (termiHub vendored fork)

Vendored fork of [`libunftp`](https://github.com/Cloudinvoke/libunftp) `0.25.1`, the
FTP server library behind termiHub's embedded FTP server. The upstream README is
kept as `README.upstream.md`. Upstream moved from `bolcom/libunftp` to
`https://github.com/Cloudinvoke/libunftp` on 2026-10-30 (libunftp#602); the old
`bolcom` links redirect.

**Fork base:** upstream `0.25.1`, commit
[`aacff4986f92e140502e7429e0dbc363cb62e55a`](https://github.com/Cloudinvoke/libunftp/commit/aacff4986f92e140502e7429e0dbc363cb62e55a)
(tag `libunftp-0.25.1`, the crates.io release; re-based from `0.24.0` on
2026-12-02, #5809, and from `0.23.1` on 2026-11-09, #5119). The fork is registered in
[`vendor/vendored-forks.json`](../vendored-forks.json), and a weekly CI job
reports upstream releases, commits and advisories that the fork does not have
yet. See `docs/supply-chain.md` → "Vendored forks". Update both when re-basing
or reviewing upstream again.

It is consumed through the root `Cargo.toml` `[patch.crates-io]` table and is
excluded from the workspace, so it keeps upstream's own `rustfmt.toml` and lint
table and its sources stay comparable with upstream.

## Why this is vendored

termiHub runs one libunftp server per FTP session on a loopback port in PROXY
protocol mode, behind its own front relay (#3996). That listener trusts the
PROXY header of any connection, so a local process could connect to it directly
and claim any client IP (access log, passive-data switchboard key) and skip the
relay's control-line cap. libunftp has no way to restrict who the listener
serves, and it always binds the address itself. The fork adds both, so the relay
binds the listener and libunftp only serves connections the relay opened. See
[armaxri/termiHub#4100](https://github.com/armaxri/termiHub/issues/4100).

Earlier deltas that are now upstream, and so dropped at the 0.24.0 re-base (#5119):

- The PROXY v1 header reader no longer spins on a connection closed before its
  header (#4099): merged upstream as `24e7e10a` (libunftp#582), released in
  0.24.0.
- `LIST` keeps the whole pathname, spaces included (#4923): upstream `7142d6c4`
  (#530) and `60ede984`, released in 0.24.0.

## What this fork changes

- `Server::listen_with_listener(tokio::net::TcpListener)` (#4100): runs the
  server like `listen`, on a listener the caller already bound. `listen` and it
  share one body (`listen_on`); every listener mode (legacy, pooled, proxy)
  takes its control listener from `bind_control_listener`, which uses the
  prebound listener if there is one and binds the address otherwise.
- `ServerBuilder::proxy_protocol_peer_filter(Fn(SocketAddr) -> bool)` (#4100):
  in PROXY protocol mode, each accepted connection's peer address is passed to
  the filter before anything is read; a refused connection is logged and
  closed, so its header is never parsed.
- `src/server/ftpserver.rs` tests: a prebound proxy-mode server answers a
  peer the filter allows and closes one it refuses without a byte.

- `src/server/controlchan/commands/size.rs` (#6869): upstream `4bac1621`
  (libunftp#627, released in 0.26.0), applied as is: `SIZE` replies
  `550 Not a plain file` for a path that is not a regular file (a directory, or
  a symlink, since the fs backend's metadata does not follow links) instead of
  `213` with its stat length (RFC 3659 4.2). Covered by
  `size_reports_regular_files_and_refuses_directories` in
  `core/src/embedded_servers/ftp_server/relay_tests.rs`.

The #4100 delta touches only `src/server/ftpserver.rs` and
`src/server/ftpserver/`; `size.rs` is upstream's file as of `4bac1621`; every
other file under `src/` is byte-identical to the 0.25.1 release.

All fork changes are marked `termiHub fork delta (armaxri/termiHub#…)`.

## Upstream review

Reviewed upstream up to
[`f5b7350e`](https://github.com/Cloudinvoke/libunftp/commit/f5b7350eb694529f6eab71f263400a24117456cd)
(2026-11-30, tip of `master`, #5809). Everything up to the 0.25.1 release is in
the base; the re-base (#5809) brought these fixes for the loopback listener the
relay feeds:

- `4eb3c57c` bounds the PROXY header read: a 5 s timeout, and a header whose
  newline sits one byte past the 108-byte buffer is refused instead of read.
  The fork's peer filter still runs first, so only relay-opened connections
  reach the header reader at all.
- `90c7c035` caps a buffered command line at 8 KiB (a longer one gets
  `500 Command line too long` and the connection closes). termiHub's relay already caps control lines at
  the same 8 KiB, so this is defence in depth behind it.
- `70a1f917` / `15fbdee2` / `0f288bd6` reject line breaks in custom `HELP`
  text (termiHub sets none).
- `0456ecc4` keeps the control connection open after a `501` reply (a
  malformed line used to end the session); covered by
  `invalid_parameter_gets_501_and_keeps_the_session_open` in
  `core/src/embedded_servers/ftp_server/relay_tests.rs`.
- `ed7c634a` / `f19fbc11` (TLS starts right after the `AUTH TLS` reply) and
  `3c02106c` (`SiteCommandContext` session context) are in 0.25.0 too;
  termiHub enables neither FTPS nor SITE commands.

Of the commits after 0.25.1, none is ported:

- `d91ddb3a` (PROXY header client address passed to auth and the failed-logins
  policy) and `559db61a` / `f5b7350e` (the same address in `STAT`): termiHub
  sets no libunftp failed-logins policy and its authenticator already uses
  the session's real client address (one authenticator per session, #3996),
  not `Credentials::source_ip`. It does not overlap libunftp#581: it changes
  what is done with a parsed header, the fork's delta decides which peers get
  their header parsed (see `UPSTREAM.md`).

Reviewed further up to
[`c8ede156`](https://github.com/Cloudinvoke/libunftp/commit/c8ede156372f9c2f1cc9d165c0f45f522b6ae685)
(2026-12-07, #6869). termiHub's server is passive-only (libunftp's default
`ActivePassiveMode::PassiveOnly`, so `PORT` gets `502` before its handler
runs), plain FTP (no `.ftps()`, so `AUTH TLS` / `PROT` get `502`), behind the
relay on a 127.0.0.1 listener, with the `unftp-sbe-fs` `Filesystem` backend.
`active_mode_and_ftps_are_refused` in `relay_tests.rs` pins that, and a
change that enables active mode or FTPS must port the commits marked so below
first. Only `4bac1621` is ported:

| Commit     | Subject                                                          | Decision                                                                                                                                                                                                                                  |
| ---------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `47357814` | Enable GitHub sponsorship                                        | Not applicable: `.github` only                                                                                                                                                                                                            |
| `ad5b9d78` | don't panic if send fails                                        | Not applicable: `unftp-sbe-fs`'s FreeBSD capsicum backend (`cap_fs.rs`); termiHub uses the plain `Filesystem` backend from crates.io                                                                                                      |
| `11903fb6` | add little comment                                               | Not applicable: comment in `cap_fs.rs`                                                                                                                                                                                                    |
| `8a7a023a` | Test canceled filesystem listings                                | Not applicable: test in `cap_fs.rs`                                                                                                                                                                                                       |
| `3822c8ec` | Compare the canonical addresses of the control and data channels | Not applicable: fixes active mode on a dual-stack (`[::]`) listener; termiHub's listener is IPv4 127.0.0.1 and the relay opens control and data connections from the same IPv4 loopback address. Port with active mode                    |
| `eaeefb03` | Log canonical data channel IP and link PR #616                   | Not applicable: log text of `3822c8ec`                                                                                                                                                                                                    |
| `e70c2f13` | Run workspace tests on Windows and macOS in CI                   | Not applicable: CI and tests; its `datachan.rs` part only moves `3822c8ec` into a helper                                                                                                                                                  |
| `75db4eda` | Use unique filenames in rename integration tests                 | Not applicable: tests (not vendored)                                                                                                                                                                                                      |
| `097fce9f` | Support extended active FTP connections                          | Not applicable: new `EPRT` command (active mode); termiHub is passive-only, `EPRT` gets `500`. Port with active mode                                                                                                                      |
| `b0f7af33` | Refuse a PORT that names another address or a port below 1024    | Not applicable: RFC 2577 bounce protection inside the `PORT` handler, which `PassiveOnly` never reaches (`502`, nothing connects; tested). Port with active mode                                                                          |
| `607bf44a` | Align data-channel peer IP check with PROXY header               | Not applicable: needs `Session::client_addr` from unported `d91ddb3a`; in the fork both sides of the check are the relay's loopback address, and the switchboard already matches a data connection by its PROXY-header client IP and port |
| `c026a514` | make Server::service take &self                                  | Not applicable: `Server::service` API, termiHub uses `listen_with_listener`                                                                                                                                                               |
| `90d5f1d9` | Share failed-login state across service calls                    | Not applicable: `Server::service` with a failed-logins policy; termiHub sets none and runs its own `LoginThrottle` shared across sessions (CORE2-003)                                                                                     |
| `673bbdf6` | Share configured Binder across connections                       | Not applicable: `Server::service` with a custom `Binder`; termiHub sets none                                                                                                                                                              |
| `4bac1621` | Return 550 from SIZE for non-regular files                       | **Ported** (see above)                                                                                                                                                                                                                    |
| `1e5900b3` | Document Metadata::is_file SIZE contract and update changelog    | Not applicable: docs in `unftp-core` (a crates.io dependency) and the changelog                                                                                                                                                           |
| `f1440dfb` | Enforce TLS session reuse on FTPS data channels                  | Not applicable: FTPS is not enabled. Port with FTPS                                                                                                                                                                                       |
| `4f838504` | Address co-author review feedback on FTPS session reuse          | Not applicable: FTPS is not enabled. Port with FTPS                                                                                                                                                                                       |
| `258a1366` | Enforce TLS policy for all data transfers                        | Not applicable: FTPS is not enabled (with no TLS configured there is no policy to enforce). Port with FTPS                                                                                                                                |
| `c8ede156` | Match allowed_ip_ranges for IPv4-mapped client addresses         | Not applicable: `unftp-auth-jsonfile`, which termiHub does not use                                                                                                                                                                        |

Upstream has since released 0.26.0 and 0.27.0, which add a prebound control
listener (`3d259de1`) and may let the #4100 delta shrink; re-basing on them is
a separate change.

The 0.24.0 breaking change `9cbe7219` / `60652e4e` (`DataEvent::Got` / `Put`
paths now include the working directory) does not affect termiHub: its
`StatsTracker` only counts `bytes`.

Packaging differences from the crates.io release (not code deltas):
`Cargo.toml` is the crates.io-normalised manifest with a fork note, without the
`[[test]]` targets of the upstream integration tests (`tests/` is not vendored,
so neither is the `rustls` dev-dependency only `tests/ftps.rs` uses) and with
the `unftp-sbe-fs` dev-dependency restored from crates.io (the
normalisation strips upstream's path dependency), plus a
`[package.metadata.cargo-machete]` ignore for `tracing` (used only through the
`#[tracing_attributes::instrument]` expansion) and `rustls-webpki` (never named
in source; upstream declares it as the minimum patched verifier for
RUSTSEC-2026-0382, and `rustls` uses it). Upstream's `CHANGELOG.md`,
`AGENTS.md`, `CONTRIBUTING.md`, `RELEASE-CHECKLIST.md`, `examples/`, `logo.png`,
`Makefile` and CI files are not vendored.

Tests: the unit tests above (plus upstream's own, including the PROXY header
EOF tests that came with `24e7e10a`); termiHub's
`core/src/embedded_servers/ftp_server/relay_tests.rs`:
`backend_header_reader_ends_when_a_connection_closes_without_a_header`
connects to a real session backend, closes without a header and checks that no
task is left behind, and
`direct_loopback_connection_with_a_forged_proxy_header_is_refused` checks that
direct loopback connections with forged headers are refused and logged while
relay-opened control and data connections work. Run the fork's own tests with `cargo test --lib` inside
this directory.

The delta is small and upstream-compatible (additive API, no behaviour change
for existing callers). The API proposal and patch (#4100), the history of the
merged #4099 fix, and the retirement steps are in [`UPSTREAM.md`](UPSTREAM.md).

Everything else is upstream `0.25.1`, under the original Apache-2.0 license
(`LICENSE`, `COPYRIGHT`).
