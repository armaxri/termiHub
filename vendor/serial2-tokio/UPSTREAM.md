# Upstreaming `set_configuration(&self)`

Prepared submission of this fork's only delta to
[de-vri-es/serial2-tokio-rs](https://github.com/de-vri-es/serial2-tokio-rs), so the fork can be
retired (#6944).

- **Status:** submitted 2026-12-10 as
  [de-vri-es/serial2-tokio-rs#26](https://github.com/de-vri-es/serial2-tokio-rs/pull/26)
  ("Let SerialPort::set_configuration() take &self"), open and awaiting upstream review.
- **Drop the fork** once a `serial2-tokio` release includes that change. Merging the pull
  request is not enough: the workspace consumes the crates.io release. The steps are in
  [Retiring the fork](#retiring-the-fork).

- **Base:** `main` at `3e3de635b1b25c19ba6969145bf4ab7b276d2aaf` (0.1.26). The patch also applies
  unchanged to `v0.1.25` (`03648bcb`), which termiHub vendors. Checked with `git apply --check`
  on both.
- **Patch:** [below](#the-patch) (4 files, +43/-5 including the test).
- **Upstream search (2026-12-09):** nothing on `main` after 0.1.26 touches `set_configuration`.
  Before opening, re-check open/closed issues and PRs for "set_configuration", "&self",
  "baud rate" and "IOCP" so this does not duplicate one.

## Title

`Let SerialPort::set_configuration() take &self`

## Description

> `SerialPort::set_configuration()` takes `&mut self`, while every other function that changes
> the state of the device (`set_rts()`, `set_dtr()`, `set_break()`, `set_rs4xx_mode()`) takes
> `&self`. Because reads and writes take `&self` too, the usual way to use the port is to share
> it between a reader and a writer task (for example in an `Arc`). Such a port cannot be
> reconfigured at all, for example to switch the baud rate of a running session.
>
> On Unix there is a workaround: `try_clone()` and call `set_configuration()` on the clone,
> since `tcsetattr()` acts on the terminal device, not on the descriptor. On Windows there is
> none: `try_clone()` wraps the duplicated handle in a new `NamedPipeClient`, which registers the
> same file object with the I/O completion port a second time, and Windows refuses that. The
> crate also exposes no raw handle, so a caller cannot call `SetCommState()` itself.
>
> This PR makes `set_configuration()` take `&self`:
>
> - On Windows, `inner::SerialPort::with_raw_mut()` already builds a
>   `ManuallyDrop<serial2::SerialPort>` from the raw handle, exactly like `with_raw()`, so only
>   its receiver changes. `SetCommState()` on a handle with an overlapped read pending is what
>   the current `&mut self` version already does, because mio keeps an overlapped read pending
>   on the handle anyway.
> - On Unix, `with_raw_mut()` builds the same `ManuallyDrop<serial2::SerialPort>` view from the
>   raw descriptor instead of going through `AsyncFd::get_mut()`. `tcsetattr()` does not affect
>   the epoll registration.
>
> Existing callers keep compiling: a method taking `&self` can be called through a `&mut`. (Only
> code that names the function as a `fn(&mut SerialPort, &Settings)` pointer would notice.)
>
> A new test in `tests/pair.rs` reconfigures one end of a pty pair through an `Arc` while another
> task has a read pending on it, and checks that the read still completes afterwards.
>
> Context: termiHub (a terminal app) switches the baud rate of an open serial port from its UI;
> on Windows that was impossible with the current API (armaxri/termiHub#6944). We carry this
> patch in a vendored copy until a release includes it.

A CHANGELOG line, if the maintainer wants one in the PR:

```text
- [change][minor] Take `&self` in `SerialPort::set_configuration()`, so a shared port can be reconfigured.
```

## How to submit

Done on 2026-12-10 ([#26](https://github.com/de-vri-es/serial2-tokio-rs/pull/26)). The steps stay
here in case the pull request has to be re-submitted.

1. Fork `de-vri-es/serial2-tokio-rs` and branch from `main`.
2. save the diff below as `set-configuration-shared.patch` and `git apply` it (if `main` moved, re-apply by hand: four small hunks).
3. `cargo test --features unix` on Linux (on macOS the pty tests need the `serial2` IOSSIOSPEED
   fallback from termiHub's other vendored fork, `vendor/serial2/UPSTREAM.md`; without it
   upstream's own `open_pair` already fails there). `cargo check --target x86_64-pc-windows-msvc
--features windows` passes. Format with `cargo +nightly fmt` (the repo's `rustfmt.toml` uses
   unstable options).
4. Open the pull request with the title and description above.
5. Record the link in termiHub's `vendor/vendored-forks.json` (the delta's `refs` and
   `upstream_status`) and `docs/supply-chain.md` → "Upstreaming status".

## The patch

Against `v0.1.25` (applies unchanged to `main` at 0.1.26). It is the fork's whole code delta;
the packaging differences listed in [`README.md`](README.md) are not part of it. Upstream's tab
indentation is kept, so it applies as-is.

<!-- markdownlint-disable MD010 -->

```diff
--- a/src/lib.rs
+++ b/src/lib.rs
@@ -131,7 +131,10 @@
 	}
 
 	/// Configure (or reconfigure) the serial port.
-	pub fn set_configuration(&mut self, settings: &Settings) -> std::io::Result<()> {
+	///
+	/// This function takes a const reference `&self`, like [`Self::set_rts()`] and [`Self::set_break()`].
+	/// That allows you to reconfigure a port (for example to change the baud rate) while other tasks are reading from or writing to it.
+	pub fn set_configuration(&self, settings: &Settings) -> std::io::Result<()> {
 		self.inner.with_raw_mut(|raw| raw.set_configuration(settings))
 	}
 
--- a/src/inner/unix.rs
+++ b/src/inner/unix.rs
@@ -1,5 +1,6 @@
 use std::io::{IoSliceMut, IoSlice};
-use std::os::fd::AsRawFd;
+use std::mem::ManuallyDrop;
+use std::os::fd::{AsRawFd, FromRawFd};
 use std::task::{ready, Poll};
 use tokio::io::Interest;
 use tokio::io::unix::AsyncFd;
@@ -26,11 +27,14 @@
 		function(self.io.get_ref())
 	}
 
-	pub fn with_raw_mut<F, R>(&mut self, function: F) -> R
+	pub fn with_raw_mut<F, R>(&self, function: F) -> R
 	where
 		F: FnOnce(&mut serial2::SerialPort) -> R
 	{
-		function(self.io.get_mut())
+		let mut serial_port = ManuallyDrop::new(unsafe {
+			serial2::SerialPort::from_raw_fd(self.io.as_raw_fd())
+		});
+		function(&mut serial_port)
 	}
 
 	pub async fn read(&self, buf: &mut [u8]) -> std::io::Result<usize> {
--- a/src/inner/windows.rs
+++ b/src/inner/windows.rs
@@ -40,7 +40,7 @@
 		function(&serial_port)
 	}
 
-	pub fn with_raw_mut<F, R>(&mut self, function: F) -> R
+	pub fn with_raw_mut<F, R>(&self, function: F) -> R
 	where
 		F: FnOnce(&mut serial2::SerialPort) -> R
 	{
--- a/tests/pair.rs
+++ b/tests/pair.rs
@@ -17,3 +17,34 @@
 	assert!(let Ok(8) = a.read_exact(&mut buffer).await);
 	assert!(&buffer == b"Goodbye!");
 }
+
+#[tokio::test]
+async fn reconfigure_while_reading() {
+	use std::sync::Arc;
+	assert!(let Ok((a, b)) = SerialPort::pair());
+	let a = Arc::new(a);
+
+	// Keep a read pending on `a` while it is reconfigured through a shared reference.
+	let reader = tokio::spawn({
+		let a = a.clone();
+		async move {
+			let mut buffer = [0; 6];
+			let mut read = 0;
+			while read < buffer.len() {
+				read += a.read(&mut buffer[read..]).await?;
+			}
+			Ok::<_, std::io::Error>(buffer)
+		}
+	});
+	tokio::task::yield_now().await;
+
+	assert!(let Ok(mut settings) = a.get_configuration());
+	assert!(let Ok(()) = settings.set_baud_rate(19200));
+	assert!(let Ok(()) = a.set_configuration(&settings));
+	assert!(let Ok(19200) = a.get_configuration().and_then(|settings| settings.get_baud_rate()));
+
+	// The pending read still completes after the reconfiguration.
+	assert!(let Ok(()) = b.write_all(b"Hello!").await);
+	assert!(let Ok(Ok(buffer)) = reader.await);
+	assert!(&buffer == b"Hello!");
+}
```

<!-- markdownlint-enable MD010 -->

## Retiring the fork

Once a `serial2-tokio` release contains the change:

1. Remove the `serial2-tokio` line from the root `Cargo.toml` `[patch.crates-io]` table (and its
   comment), bump the workspace `serial2-tokio` requirement to that release, drop
   `vendor/serial2-tokio` from the workspace `exclude` list, and run
   `cargo update -p serial2-tokio`.
2. Delete `vendor/serial2-tokio/`, its entry in `vendor/vendored-forks.json`, its rows in
   `docs/supply-chain.md` ("Vendored forks", "Upstreaming status", parser watchlist) and its
   line in `deny.toml`.
3. Keep the `switch_baud_rate_*` and `macos_pty` tests in `core/src/backends/serial.rs`: they
   then guard the upstream change.
