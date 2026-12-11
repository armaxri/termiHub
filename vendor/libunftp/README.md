# libunftp (termiHub vendored fork)

Vendored fork of [`libunftp`](https://github.com/Cloudinvoke/libunftp) `0.27.0`, the
FTP server library behind termiHub's embedded FTP server. The upstream README is
kept as `README.upstream.md`. Upstream moved from `bolcom/libunftp` to
`https://github.com/Cloudinvoke/libunftp` on 2026-10-30 (libunftp#602); the old
`bolcom` links redirect.

**Fork base:** upstream `0.27.0`, commit
[`9284d325e7de3f7b367a5ccb90df45d9b595552a`](https://github.com/Cloudinvoke/libunftp/commit/9284d325e7de3f7b367a5ccb90df45d9b595552a)
(tag `libunftp-0.27.0`, the crates.io release; re-based from `0.25.1` on
2026-12-10, #7282, from `0.24.0` on 2026-12-02, #5809, and from `0.23.1` on
2026-11-09, #5119). The fork is registered in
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
and claim any client IP (access log, passive-data switchboard key, and since
0.26.0 the address the authenticator sees) and skip the relay's control-line
cap. libunftp has no way to restrict who the PROXY listener serves. The fork
adds a peer filter, so libunftp only serves connections the relay opened. See
[armaxri/termiHub#4100](https://github.com/armaxri/termiHub/issues/4100).

Earlier deltas that are now upstream, and so dropped at a re-base:

- The PROXY v1 header reader no longer spins on a connection closed before its
  header (#4099): merged upstream as `24e7e10a` (libunftp#582), released in
  0.24.0, dropped at the 0.24.0 re-base (#5119).
- `LIST` keeps the whole pathname, spaces included (#4923): upstream `7142d6c4`
  (#530) and `60ede984`, released in 0.24.0, dropped at the 0.24.0 re-base.
- `Server::listen_with_listener(tokio::net::TcpListener)` (#4100): the first
  half of libunftp#581, implemented upstream as `3d259de7` ("Accept a prebound
  FTP control listener") with the same signature and released in 0.26.0. Every
  listener mode (legacy, pooled, proxy) serves on the listener it is given, as
  the fork's version did. Dropped at the 0.27.0 re-base (#7282) together with
  the fork's `listen_on` and `bind_control_listener`; termiHub's relay
  (`start_backend` in `core/src/embedded_servers/ftp_server.rs`) now calls
  upstream's method, unchanged.
- `SIZE` replies `550 Not a plain file` for a path that is not a regular file
  (#6869): upstream `4bac1621` (libunftp#627), released in 0.26.0, dropped at the
  0.27.0 re-base. Still covered by
  `size_reports_regular_files_and_refuses_directories` in
  `core/src/embedded_servers/ftp_server/relay_tests.rs`.

## What this fork changes

- `ServerBuilder::proxy_protocol_peer_filter(Fn(SocketAddr) -> bool)` (#4100):
  in PROXY protocol mode, each accepted connection's peer address is passed to
  the filter before anything is read; a refused connection is logged and
  closed, so its header is never parsed.
- `src/server/ftpserver.rs` tests: a proxy-mode server on a prebound listener
  (upstream's `listen_with_listener`) answers a peer the filter allows and
  closes one it refuses without a byte.

The delta touches only `src/server/ftpserver.rs`,
`src/server/ftpserver/listen_prebound.rs` and
`src/server/ftpserver/mode/proxy.rs`; every other file under `src/` is
byte-identical to the 0.27.0 release.

All fork changes are marked `termiHub fork delta (armaxri/termiHub#…)`.

## Upstream review

Reviewed upstream up to
[`a2e96acc`](https://github.com/Cloudinvoke/libunftp/commit/a2e96acced45c681b9e18608fb7e5aa3db09c991)
(2026-12-10, tip of `master`, #7282). Everything up to the 0.27.0 release is in
the base; the only commit after it, `a2e96acc` ("Add badges"), changes READMEs.

termiHub's server is passive-only (libunftp's default
`ActivePassiveMode::PassiveOnly`, so `PORT` and `EPRT` get `502` before their
handlers run), plain FTP (no `.ftps()`, so `AUTH TLS`, `PROT` and `CCC` get
`502`), in PROXY protocol mode on a 127.0.0.1 listener behind the relay, with
the `unftp-sbe-fs` `Filesystem` backend and no SITE commands, failed-logins
policy or custom `Binder`. `active_mode_and_ftps_are_refused` in
`relay_tests.rs` pins the first two. What the 0.26.0 and 0.27.0 releases bring
for that setup:

- `3d259de7` prebound control listener: replaces the fork's own (see above).
- `4bac1621` `SIZE` 550 for non-regular files: replaces the fork's port.
- `c1a54ebe` refuses an IPv6 `PASV` before reserving a switchboard port, and
  `7cc52e51` / `1769c0da` canonicalise IPv4-mapped addresses for `PASV`. The
  relay talks IPv4 loopback to the listener and translates `EPSV` to `PASV`;
  the PASV/EPSV relay tests pass unchanged.
- `d91ddb3a` / `559db61a` / `607bf44a` (PROXY header client address passed to
  auth, `STAT` and the data-channel peer check): termiHub's authenticator uses
  the session's real client address (one authenticator per session, #3996),
  and the peer filter still decides which peers get their header parsed
  (see `UPSTREAM.md`).
- `bec23da0` replaces `chrono` with `time`; `f867c71c` / `b30f058c` answer
  `MDTM` for a modification time outside the representable range with a
  permanent error and keep it out of `MLST` facts instead of failing. No
  termiHub code names either crate's date types.
- `91e25ec4` leaves `EPSV` out of `FEAT` in pooled mode only; termiHub uses
  PROXY mode.
- `380d8120` stops setting `SO_REUSEADDR` on passive ports on Windows, so two
  sessions cannot share one; in PROXY mode libunftp binds no passive ports
  (the relay fronts them), so this is defence in depth.
- Not reachable in termiHub's setup: active mode (`b0f7af33` PORT bounce
  protection, `097fce9f` EPRT, `3822c8ec` canonical address comparison), FTPS
  (`13be30fb` CCC, `af7527cf`, `f1440dfb`, `4f838504`, `258a1366`), SITE
  (`0f557c85` moves the SITE API into `unftp-core`, `a6d8984f`, `9963c472`,
  `f023fd3f`), `Server::service` (`c026a514`, `90d5f1d9`, `673bbdf6`) and
  `unftp-auth-jsonfile` (`c8ede156`). A change that enables active mode,
  FTPS or SITE commands must re-check those.
- The rest is tests, CI, docs, dependency upgrades and the releases.

The full per-commit review up to `c8ede156` (#6869) and up to `f5b7350e`
(#5809) is in this file's git history and in `docs/supply-chain.md`.

Packaging differences from the crates.io release (not code deltas):
`Cargo.toml` is the crates.io-normalised manifest with a fork note, without the
`[[test]]` targets of the upstream integration tests (`tests/` is not vendored,
so neither is the `rustls` dev-dependency only `tests/ftps.rs` uses; only the
test certificate and key `tests/resources/ftps/server.{pem,key}` are, because
two `src/` unit tests in `ftpserver.rs` and `tls.rs` load them) and with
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
relay-opened control and data connections work. Run the fork's own tests with
`cargo test --lib` inside this directory (99 tests at 0.27.0).

The delta is small and upstream-compatible (additive API, no behaviour change
for existing callers). **Upstream status:** the peer filter is submitted as pull
request [libunftp#662](https://github.com/Cloudinvoke/libunftp/pull/662) ("Add a
peer filter for PROXY protocol mode", opened 2026-12-11, closes libunftp#581),
open and not merged yet. The fork can be retired on the first libunftp release
that carries the peer filter. The proposal and its patch against 0.27.0
(#4100), the history of the merged #4099 fix and of `listen_with_listener`, and
the retirement steps are in [`UPSTREAM.md`](UPSTREAM.md).

Everything else is upstream `0.27.0`, under the original Apache-2.0 license
(`LICENSE`, `COPYRIGHT`).
