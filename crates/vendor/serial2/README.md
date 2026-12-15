# serial2 (termiHub vendored fork)

Vendored fork of [`serial2`](https://github.com/de-vri-es/serial2-rs) `0.2.40`,
the cross-platform serial port crate that `serial2-tokio` (and termiHub's serial
backend) is built on. The upstream README is kept as `README.upstream.md`.

**Fork base:** upstream `0.2.40`, commit
[`6c6e66002a4a1d818f8e77acaff6e6bb2511955e`](https://github.com/de-vri-es/serial2-rs/commit/6c6e66002a4a1d818f8e77acaff6e6bb2511955e)
(tag `v0.2.40`). The fork is registered in
[`crates/vendor/vendored-forks.json`](../vendored-forks.json), and a weekly CI job
reports upstream releases, commits and advisories that the fork does not have
yet — see `docs/supply-chain.md` → "Vendored forks". Update both when re-basing or
reviewing upstream again.

It is consumed through the root `Cargo.toml` `[patch.crates-io]` table (so the
crates.io `serial2-tokio` uses it too) and is excluded from the workspace: its
`rustfmt.toml` uses unstable options and its `doc-cfg` feature needs nightly.

## Why this is vendored

On macOS and iOS, upstream sets **every** baud rate with the `IOSSIOSPEED`
ioctl. Pseudo-terminals (a `socat` pty pair, a serial emulator's `tty.*`) and
drivers without custom-speed support reject that ioctl with `ENOTTY`
("Inappropriate ioctl for device"), so such a port cannot be opened at all —
upstream's own `tests/pair.rs` fails on macOS for the same reason.
`serial2-tokio` offers no way to wrap a port opened by other means, so the fix
has to live in `serial2`.

See [armaxri/termiHub#3701](https://github.com/armaxri/termiHub/issues/3701).

## What this fork changes

The fork's code is upstream `main` (`v0.2.40`) plus the two commits of upstream pull request
[de-vri-es/serial2-rs#72](https://github.com/de-vri-es/serial2-rs/pull/72)
(`17fcde2` and `11fd454` on `armaxri/serial2-rs` branch `iossiospeed-fallback`), byte for
byte. The second commit reworked the design at the upstream maintainer's request:

- `src/sys/unix/apple.rs` `needs_iossiospeed`: standard input and output rates
  (`B50`..`B230400`, even if they differ) need no ioctl. Mismatched speeds where one is
  non-standard return `InvalidInput`. Only equal non-standard speeds need `IOSSIOSPEED`.
- `src/sys/unix/mod.rs` `SerialPort::set_configuration`: on Apple, standard rates are
  applied with a plain `tcsetattr`; non-standard rates first apply a dummy 9600 and then
  set the real speed with the `IOSSIOSPEED` ioctl, as upstream did before. A device that
  rejects the ioctl (a pseudo-terminal) still fails for a non-standard rate, so a rate is
  never silently dropped. Real USB-serial adapters at a custom rate take the same path as
  before.
- `CHANGELOG`: an `Unreleased` entry for the fix.

Tests: unit tests in `src/sys/unix/apple.rs`; upstream `tests/pair.rs` (`open_pair`,
and the new `configure_pair_with_standard_baud_rate`) passes on macOS; termiHub's
`crates/core/src/backends/serial.rs` `macos_pty` tests open an `openpty()` slave through the
serial backend. Run the fork's own tests with `cargo test --features unix` inside this
directory.

The delta is small and upstream-compatible; upstreaming it lets the fork be retired.
It was submitted on 2026-12-12 as
[de-vri-es/serial2-rs#72](https://github.com/de-vri-es/serial2-rs/pull/72). The patch,
pull-request text and retirement steps are in [`UPSTREAM.md`](UPSTREAM.md) (#3704).

Re-based from `0.2.38` onto `0.2.40` on 2026-12-10 (#6944), because `serial2-tokio`
0.1.27, which retired termiHub's `serial2-tokio` fork, requires `serial2` 0.2.40.
`0.2.39` adds a consuming `SerialPort::close()` that reports the OS close error and makes
`set_break` report `Unsupported` on Emscripten (reviewed earlier, #4923). `0.2.40` lets
`set_configuration` take `&self` (upstream de-vri-es/serial2-rs#71), which `serial2-tokio`
0.1.27 builds on. Neither release touches the `IOSSIOSPEED` path, so the fix is still not
upstream. Re-synced on 2026-12-14 to the reworked #72 (the earlier error-based fallback,
`can_fall_back_to_termios_speed`, is gone).

Everything else is upstream `0.2.40`, under the original BSD-2-Clause /
Apache-2.0 licenses (`LICENSE-BSD`, `LICENSE-APACHE`).
