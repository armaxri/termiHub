# Upstreaming the macOS IOSSIOSPEED fix

Submission of this fork's only code delta to
[de-vri-es/serial2-rs](https://github.com/de-vri-es/serial2-rs), so the fork can be
retired (#3704).

- **Status:** open pull request
  [de-vri-es/serial2-rs#72](https://github.com/de-vri-es/serial2-rs/pull/72), not merged
  yet. Submitted on 2026-12-12 as an error-based fallback (`17fcde2`). On review the
  maintainer asked for a different design: skip `IOSSIOSPEED` whenever plain termios can
  express the speeds, reject mismatched non-standard speeds, and keep the ioctl only for
  equal non-standard speeds. The pull request was reworked to exactly that on
  2026-12-14 (`11fd454`, branch `iossiospeed-fallback` on `armaxri/serial2-rs`), and the
  vendored copy was re-synced to it the same day. When it is merged and released, follow
  [Retiring the fork](#retiring-the-fork).

- **Base:** upstream `v0.2.40`, commit `6c6e66002a4a1d818f8e77acaff6e6bb2511955e` (also the
  tip of upstream `main` on 2026-12-14). Prepared against `v0.2.38` on 2026-09-27 and re-based
  when termiHub retired its `serial2-tokio` fork (#6944).
- **Vendored code = upstream `main` + #72.** `src/`, `tests/` and `CHANGELOG` in this
  directory equal upstream `6c6e660` with `17fcde2` and `11fd454` applied, with no
  termiHub-specific markers, so retiring the fork is a pure version bump.
- **Upstream search:** no open or closed issue/PR covers `IOSSIOSPEED` failing on
  pseudo-terminals (the related history is upstream #39, which introduced the ioctl).
- **Verified:** the patch below applies cleanly to `v0.2.40` (`git apply --check`), and
  `cargo test --features unix` passes on macOS with it. Without it, upstream's own
  `tests/pair.rs` (`open_pair`) fails on macOS.

## Suggested pull request

**Title:** `Only use the IOSSIOSPEED ioctl for non-standard baud rates on Apple`

**Description:**

> On macOS and iOS, `SerialPort::set_configuration()` always sets the baud rate with the
> `IOSSIOSPEED` ioctl. Pseudo-terminals (a `socat` pty pair, serial-port emulators,
> `SerialPort::pair()`) and drivers without custom-speed support reject that ioctl with
> `ENOTTY` ("Inappropriate ioctl for device"), so such a port cannot be opened or
> configured at all, even at a standard rate like 9600 that `tcsetattr` handles fine.
> This is also why `tests/pair.rs` fails on macOS today.
>
> With this change, `set_configuration()` on Apple platforms works like this:
>
> - If both the input and output speed are standard baud rates (`B50` to `B230400`, even
>   different ones), the settings are applied with a plain `tcsetattr` and the
>   `IOSSIOSPEED` ioctl is skipped.
> - Otherwise, if the two speeds differ, an `InvalidInput` error is returned, since the
>   ioctl sets both at once.
> - Only for equal non-standard speeds is a dummy speed applied first and the real speed
>   then set with `IOSSIOSPEED`, as before.
>
> This makes standard rates work on devices without the ioctl, and saves a syscall for
> them everywhere. The existing `matches_requested()` check still verifies the result.
> Unit tests cover the decision, `tests/pair.rs` gains a test that configures a pty pair
> at 115200, and both pass on macOS (`cargo test --features unix`).

The pull request's title already matches; its original description still describes the
first design and should be replaced with the text above if the maintainer asks.

## Rationale for the design

- **The maintainer's preference.** `IOSSIOSPEED` is undocumented apart from Apple sample
  code, cannot set split speeds, and on Apple the `Bxxx` constants equal the numeric rate,
  so termios handles every standard rate directly. Avoiding the ioctl when it is not
  needed is simpler than catching its failure.
- **No silent rate change.** A non-standard rate still needs the ioctl. On a device that
  rejects it (a pseudo-terminal) the ioctl error is returned, never a different speed.
- **Explicit split-speed error.** Mismatched speeds with a non-standard rate are rejected
  up front with `InvalidInput` instead of letting the ioctl silently set one speed for
  both directions.
- **No behaviour change for real hardware at custom rates.** USB-serial adapters at a
  non-standard rate take the same dummy-speed + ioctl path as before. At standard rates
  they now get a plain `tcsetattr`, which every termios driver supports.

## The patch

Against `v0.2.40` (`git diff 6c6e660 11fd454` in `armaxri/serial2-rs`). It is exactly the
vendored copy's code delta. The vendored copy's other differences from upstream are
packaging only and are **not** part of the submission: `README.md` (fork notes; upstream's
is kept as `README.upstream.md`), this file, and `/Cargo.lock` in `.gitignore`; the
upstream `.github/`, `README.tpl` and `check-targets` are not vendored. The diff keeps
upstream's tab indentation, so it applies as-is.

<!-- markdownlint-disable MD010 -->

```diff
diff --git a/CHANGELOG b/CHANGELOG
index 76e56ae..a036413 100644
--- a/CHANGELOG
+++ b/CHANGELOG
@@ -1,3 +1,6 @@
+# Unreleased
+- [fix][minor] Only use the `IOSSIOSPEED` ioctl on Apple platforms for non-standard baud rates, so standard baud rates also work on devices that do not support it.
+
 # Version 0.2.40 - 2026-12-10
 - [change][minor] Allow configuring a `SerialPort` through a shared reference.

diff --git a/src/sys/unix/apple.rs b/src/sys/unix/apple.rs
index 2faaf68..5b2039a 100644
--- a/src/sys/unix/apple.rs
+++ b/src/sys/unix/apple.rs
@@ -31,6 +31,54 @@ pub fn ioctl_iossiospeed(fd: RawFd, baud_rate: libc::speed_t) -> Result<(), std:
 	}
 }

+/// The standard baud rates that can be set with `cfsetispeed` / `cfsetospeed` on Apple platforms.
+///
+/// On Apple platforms, the `B*` constants are equal to the baud rate they represent.
+const STANDARD_BAUD_RATES: &[libc::speed_t] = &[
+	libc::B50,
+	libc::B75,
+	libc::B110,
+	libc::B134,
+	libc::B150,
+	libc::B200,
+	libc::B300,
+	libc::B600,
+	libc::B1200,
+	libc::B1800,
+	libc::B2400,
+	libc::B4800,
+	libc::B7200,
+	libc::B9600,
+	libc::B14400,
+	libc::B19200,
+	libc::B28800,
+	libc::B38400,
+	libc::B57600,
+	libc::B76800,
+	libc::B115200,
+	libc::B230400,
+];
+
+/// Check if we need the `IOSSIOSPEED` ioctl to apply the given input and output speed.
+///
+/// If both speeds are standard baud rates (even if they are different),
+/// they can be applied with a regular `tcsetattr` call and the ioctl is not needed.
+/// This also avoids the ioctl on devices that do not support it, such as pseudo terminals.
+///
+/// Otherwise, the speeds must be equal, since the `IOSSIOSPEED` ioctl sets both the input and output speed.
+pub fn needs_iossiospeed(input_speed: libc::speed_t, output_speed: libc::speed_t) -> std::io::Result<bool> {
+	if STANDARD_BAUD_RATES.contains(&input_speed) && STANDARD_BAUD_RATES.contains(&output_speed) {
+		Ok(false)
+	} else if input_speed != output_speed {
+		Err(std::io::Error::new(
+			std::io::ErrorKind::InvalidInput,
+			"input and output baud rate must be the same when using a non-standard baud rate",
+		))
+	} else {
+		Ok(true)
+	}
+}
+
 pub fn enumerate() -> std::io::Result<Vec<PathBuf>> {
 	use std::os::unix::ffi::OsStrExt;
 	use std::os::unix::fs::FileTypeExt;
@@ -56,3 +104,33 @@ fn is_tty_name(name: &[u8]) -> bool {
 	// https://learn.adafruit.com/ftdi-friend/com-slash-serial-port-name
 	name.starts_with(b"tty.") || name.starts_with(b"cu.")
 }
+
+#[cfg(test)]
+mod tests {
+	use super::needs_iossiospeed;
+	use assert2::assert;
+
+	#[test]
+	fn standard_baud_rates_do_not_need_iossiospeed() {
+		assert!(let Ok(false) = needs_iossiospeed(9600, 9600));
+		assert!(let Ok(false) = needs_iossiospeed(115200, 115200));
+		assert!(let Ok(false) = needs_iossiospeed(230400, 230400));
+		assert!(let Ok(false) = needs_iossiospeed(9600, 115200));
+	}
+
+	#[test]
+	fn same_non_standard_baud_rates_need_iossiospeed() {
+		assert!(let Ok(true) = needs_iossiospeed(250000, 250000));
+		assert!(let Ok(true) = needs_iossiospeed(1_000_000, 1_000_000));
+	}
+
+	#[test]
+	fn different_non_standard_baud_rates_are_rejected() {
+		assert!(let Err(e) = needs_iossiospeed(250000, 500000));
+		assert!(e.kind() == std::io::ErrorKind::InvalidInput);
+		assert!(let Err(e) = needs_iossiospeed(9600, 250000));
+		assert!(e.kind() == std::io::ErrorKind::InvalidInput);
+		assert!(let Err(e) = needs_iossiospeed(250000, 9600));
+		assert!(e.kind() == std::io::ErrorKind::InvalidInput);
+	}
+}
diff --git a/src/sys/unix/mod.rs b/src/sys/unix/mod.rs
index 7020d16..9f706a1 100644
--- a/src/sys/unix/mod.rs
+++ b/src/sys/unix/mod.rs
@@ -197,26 +197,26 @@ impl SerialPort {
 	}

 	pub fn set_configuration(&self, settings: &Settings) -> std::io::Result<()> {
-		// On iOS and macOS we set the baud rate with the IOSSIOSPEED ioctl.
-		// But we also need to ensure the `set_on_file()` doesn't fail.
-		// So fill in a safe speed in the termios struct which we will override shortly after.
 		cfg_if! {
 			if #[cfg(any(target_os = "ios", target_os = "macos"))] {
-				let mut apply_settings = settings.clone();
-				apply_settings.termios.c_ispeed = 9600;
-				apply_settings.termios.c_ospeed = 9600;
-				let apply_settings = &apply_settings;
+				// On iOS and macOS, standard baud rates can be set with the termios struct directly.
+				// Non-standard baud rates must be set with the IOSSIOSPEED ioctl.
+				// But we also need to ensure the `set_on_file()` doesn't fail.
+				// So fill in a safe speed in the termios struct which we will override shortly after.
+				if needs_iossiospeed(settings.termios.c_ispeed, settings.termios.c_ospeed)? {
+					let mut apply_settings = settings.clone();
+					apply_settings.termios.c_ispeed = 9600;
+					apply_settings.termios.c_ospeed = 9600;
+					apply_settings.set_on_file(&self.file)?;
+					ioctl_iossiospeed(self.file.as_raw_fd(), settings.termios.c_ospeed)?;
+				} else {
+					settings.set_on_file(&self.file)?;
+				}
 			} else {
-				let apply_settings = settings;
+				settings.set_on_file(&self.file)?;
 			}
 		}

-		apply_settings.set_on_file(&self.file)?;
-
-		// On iOS and macOS, override the speed with the IOSSIOSPEED ioctl.
-		#[cfg(any(target_os = "ios", target_os = "macos"))]
-		ioctl_iossiospeed(self.file.as_raw_fd(), settings.termios.c_ospeed)?;
-
 		let applied_settings = self.get_configuration()?;
 		if !applied_settings.matches_requested(settings) {
 			Err(other_error("failed to apply some or all settings"))
diff --git a/tests/pair.rs b/tests/pair.rs
index bc8dcec..f808392 100644
--- a/tests/pair.rs
+++ b/tests/pair.rs
@@ -16,3 +16,13 @@ fn open_pair() {
 	assert!(let Ok(()) = a.read_exact(&mut buffer));
 	assert!(&buffer == b"Goodbye!");
 }
+
+#[test]
+fn configure_pair_with_standard_baud_rate() {
+	assert!(let Ok((a, _b)) = SerialPort::pair());
+	assert!(let Ok(mut settings) = a.get_configuration());
+	assert!(let Ok(()) = settings.set_baud_rate(115200));
+	assert!(let Ok(()) = a.set_configuration(&settings));
+	assert!(let Ok(settings) = a.get_configuration());
+	assert!(let Ok(115200) = settings.get_baud_rate());
+}
```

<!-- markdownlint-enable MD010 -->

## How to submit

Done on 2026-12-12 (#72) and reworked on 2026-12-14; kept as the record of how the pull
request was made, and for a re-submission if upstream asks for more changes.

1. Fork `de-vri-es/serial2-rs` and branch from `main` (check that `main` still has no
   equivalent fix; if upstream moved, re-apply by hand, since the delta is small).
2. Save the diff above as `iossiospeed.patch` and apply it with
   `git apply iossiospeed.patch`.
3. Run `cargo test --features unix` on macOS; `tests/pair.rs` and the new
   `sys::unix::apple::tests` must pass. Format with the repository's `rustfmt.toml`
   (`cargo +nightly fmt`), since it uses unstable options.
4. Open the pull request with the title and description above.
5. Record the pull request link in `crates/vendor/vendored-forks.json` (the delta's `refs`) and
   in `docs/supply-chain.md` → "Upstreaming status" (done for #72).
6. After any upstream-requested rework, copy the changed files from the pull-request
   branch into this directory unchanged, so the vendored code stays equal to upstream
   `main` plus the pull request.

## Retiring the fork

Once a `serial2` release contains the fix:

1. Remove the `[patch.crates-io]` entry for `serial2` from the root `Cargo.toml`, bump
   the workspace `serial2` requirement to that release, and run `cargo update -p serial2`.
2. Delete `crates/vendor/serial2/`, its entry in `crates/vendor/vendored-forks.json`, its row in the
   "Vendored forks" table of `docs/supply-chain.md`, and update the parser watchlist row.
3. Keep the `crates/core/src/backends/serial.rs` `macos_pty` tests: they then guard the upstream
   fix.
