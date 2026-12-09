# serial2-tokio (termiHub vendored fork)

Vendored fork of [`serial2-tokio`](https://github.com/de-vri-es/serial2-tokio-rs) `0.1.25`,
the tokio wrapper around `serial2` that termiHub's serial backend
(`core/src/backends/serial.rs`) uses. The upstream README is kept as
`README.upstream.md`.

**Fork base:** upstream `0.1.25`, commit
[`03648bcbe2956c0eaff4287eaac3d43e293dbcf2`](https://github.com/de-vri-es/serial2-tokio-rs/commit/03648bcbe2956c0eaff4287eaac3d43e293dbcf2)
(tag `v0.1.25`). Upstream `0.1.26` (`3e3de635`) only bumps its `serial2` requirement to
`0.2.39`; its `src/` is identical. The fork is registered in
[`vendor/vendored-forks.json`](../vendored-forks.json), and a weekly CI job reports
upstream releases, commits and advisories that the fork does not have yet — see
`docs/supply-chain.md` → "Vendored forks".

It is consumed through the root `Cargo.toml` `[patch.crates-io]` table and is excluded
from the workspace: its `rustfmt.toml` uses unstable options and its `doc-cfg` feature
needs nightly. Its `serial2` dependency resolves to the `vendor/serial2` fork through the
same table.

## Why this is vendored

termiHub switches the baud rate of an open serial port from the tab's serial menu
(#6931, #6945). The port is shared by the reader task, the writer task and the line
controls, but upstream's `SerialPort::set_configuration` takes `&mut self`. On Unix
termiHub worked around that with `try_clone()` (a duplicated descriptor). On Windows
there was no way: `try_clone()` registers the duplicated handle with a second I/O
completion port, which Windows refuses, and the crate exposes no raw handle. So
Windows could not switch the rate of an open port. See
[armaxri/termiHub#6944](https://github.com/armaxri/termiHub/issues/6944).

## What this fork changes

The whole delta (code plus one test) is the patch in [`UPSTREAM.md`](UPSTREAM.md):

- `src/lib.rs` `SerialPort::set_configuration` takes `&self` instead of `&mut self`,
  like `set_rts`, `set_dtr`, `set_break` and `set_rs4xx_mode`, which also reconfigure
  the device through a shared reference. Callers holding a `&mut` still compile.
- `src/inner/windows.rs` `with_raw_mut` takes `&self`. Its body already built a
  `ManuallyDrop<serial2::SerialPort>` view from the raw handle, so it needed no
  `&mut`; on Windows the call is `SetCommState` on the open handle.
- `src/inner/unix.rs` `with_raw_mut` takes `&self` and builds the same
  `ManuallyDrop` view from the raw descriptor (instead of `AsyncFd::get_mut`); the
  call is `tcsetattr` (plus `IOSSIOSPEED` on macOS) on the open descriptor.
- `tests/pair.rs` `reconfigure_while_reading`: reconfigures a pty through an `Arc`
  while another task has a read pending, and checks the read still completes.

Packaging-only differences from upstream, not part of the delta: this `README.md`
(upstream's is `README.upstream.md`), `UPSTREAM.md`, `/Cargo.lock` in `.gitignore`;
upstream's `.github/`, `README.tpl` and `Cargo.lock` are not vendored.

Building the fork against the workspace's tokio prints one deprecation warning
(`AsyncFd::new`) from upstream's unchanged `src/inner/unix.rs`. It is upstream code
and left as is, so the sources stay byte-comparable with upstream.

Tests: `tests/pair.rs` (run `cargo test --features unix --config
'patch.crates-io.serial2.path="../serial2"'` inside this directory on macOS; on Linux
the `--config` is not needed); termiHub's `switch_baud_rate_*` unit tests and the
`macos_pty::pty_switches_baud_rate_while_open` /
`pty_refused_baud_switch_keeps_the_previous_rate` tests in
`core/src/backends/serial.rs`.

Retire the fork once an upstream release carries the change; the pull-request text and
retirement steps are in [`UPSTREAM.md`](UPSTREAM.md).

Everything else is upstream `0.1.25`, under the original BSD-2-Clause / Apache-2.0
licenses (`LICENSE-BSD`, `LICENSE-APACHE`).
