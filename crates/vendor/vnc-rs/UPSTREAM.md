# Upstreaming the vnc-rs fork

Prepared submission of this fork's deltas to [HsuJv/vnc-rs](https://github.com/HsuJv/vnc-rs),
so the fork can eventually be retired and `vnc-rs` consumed from crates.io again.

- **Status:** all three patches are open upstream, not merged:
  [#37](https://github.com/HsuJv/vnc-rs/pull/37) (patch 2, Tight byte order and alpha),
  [#38](https://github.com/HsuJv/vnc-rs/pull/38) (patch 1, Latin-1 cut-text) and
  [#39](https://github.com/HsuJv/vnc-rs/pull/39) (patch 3, VeNCrypt). When they are merged and
  released, follow [Retiring the fork](#retiring-the-fork).

- **Base:** upstream `main` at
  [`74c3887`](https://github.com/HsuJv/vnc-rs/commit/74c388745b9ca22099277480c3c6f34522b2f1d4)
  (2026-11-12, the merge of upstream PR #23; its `src/` is the crates.io `0.6.1` release, although
  upstream's `Cargo.toml` still says `0.6.0`). Researched 2026-12-12.
- **Patches:** three, in [`upstream/`](upstream/), each made with `git diff` against `74c3887`.
  Each one passes `git apply --check` on `74c3887` on its own, and all three apply together.
- **Verified** on macOS (aarch64), with `CARGO_BUILD_JOBS=2`: `cargo fmt --check`,
  `cargo clippy --all-targets --all-features -- -D warnings`, `cargo clippy -- -D warnings`,
  `cargo test`, `cargo test --all-features` (lib, integration and doc tests) and
  `cargo doc --no-deps --all-features`. Upstream CI also builds `wasm32-unknown-unknown` with
  `--all-features`. That target is not installed here, so the wasm build was not run. The
  VeNCrypt code and its dependency are compiled out on wasm32 by `cfg` (see patch 3).

## Upstream state

### The maintainer

Upstream is maintained by Jovi Hsu (HsuJv) and accepts outside pull requests. From September to
November 2026 the maintainer merged seven outside PRs (#18 to #23, plus #14 in February), usually
within one to ten days, and cut two releases (`0.6.0` on 2026-09-21, `0.6.1` on 2026-11-12).
Reviews are light: PRs are merged as submitted, with little discussion.

On 2026-12-12 there had been no maintainer activity on the repository since 2026-11-12, and
**thirteen pull requests are open, none reviewed**:

| PR                                             | Author       | Opened     | Subject                                                               |
| ---------------------------------------------- | ------------ | ---------- | --------------------------------------------------------------------- |
| [#17](https://github.com/HsuJv/vnc-rs/pull/17) | Djamdev      | 2026-08-02 | ExtendedDesktopSize (superseded in effect by the merged #20)          |
| [#24](https://github.com/HsuJv/vnc-rs/pull/24) | michael-eddy | 2026-11-13 | TRLE per RFC 6143 §7.7.5                                              |
| [#25](https://github.com/HsuJv/vnc-rs/pull/25) | mentaljam    | 2026-11-27 | Cargo features for the codecs and capabilities (smaller wasm)         |
| [#26](https://github.com/HsuJv/vnc-rs/pull/26) | mishushakov  | 2026-12-08 | Event when a framebuffer update is complete                           |
| [#27](https://github.com/HsuJv/vnc-rs/pull/27) | mishushakov  | 2026-12-08 | Send `ClientCutText` as Latin-1                                       |
| [#28](https://github.com/HsuJv/vnc-rs/pull/28) | mishushakov  | 2026-12-08 | Restore the zlib stream after a failed Tight / ZRLE rectangle         |
| [#29](https://github.com/HsuJv/vnc-rs/pull/29) | mishushakov  | 2026-12-08 | Admit 5K/6K desktops, clip an oversized `ServerCutText`               |
| [#30](https://github.com/HsuJv/vnc-rs/pull/30) | mishushakov  | 2026-12-08 | `Rect: Eq`, `resolution()`, named unknown/unrequested-encoding errors |
| [#31](https://github.com/HsuJv/vnc-rs/pull/31) | mishushakov  | 2026-12-08 | QEMU LED state pseudo-encoding                                        |
| [#33](https://github.com/HsuJv/vnc-rs/pull/33) | mishushakov  | 2026-12-08 | Tight quality / compression hints in `SetEncodings`                   |
| [#34](https://github.com/HsuJv/vnc-rs/pull/34) | mishushakov  | 2026-12-08 | ContinuousUpdates and Fence                                           |
| [#35](https://github.com/HsuJv/vnc-rs/pull/35) | mishushakov  | 2026-12-08 | Extended Clipboard (text format)                                      |
| [#36](https://github.com/HsuJv/vnc-rs/pull/36) | mishushakov  | 2026-12-08 | Byte-level tests for the decoders, handshake and messages             |

Open issues of interest: [#32](https://github.com/HsuJv/vnc-rs/issues/32) (a reply to
`SetDesktopSize` is refused when other rectangles share its update). Closed
[#15](https://github.com/HsuJv/vnc-rs/issues/15) and [#16](https://github.com/HsuJv/vnc-rs/issues/16)
(unsound `transmute`, unchecked allocations) were fixed by #18 / #19 in `0.6.0`.

Several of these open PRs implement the same thing as a fork delta. termiHub should not submit
competing versions of those. If termiHub wants them merged, it can review or test them upstream.

### What upstream `main` already has (since the fork base `f8ac0ee`)

- The `0.6.0` hardening (#18, #19): checked `SecurityResult`/`SecurityType`, `PixelFormat`
  validation, bounded server-controlled allocations (`src/limits.rs`), rectangles checked against
  the negotiated encodings and the framebuffer, bounds-checked palette indexes and runs,
  cancellable I/O, and a fuzz harness. The fork ported these as #3499.
- Single-screen desktop resizing with ExtendedDesktopSize and `SetDesktopSize` (#20, #22), with a
  different API from the fork's #3463 implementation.
- The server's desktop name (#21) and Apple Remote Desktop authentication, security type 30 (#23).

### What upstream `main` does not have

- **VeNCrypt** (security type 19). It is listed in `SecurityType`, but the connector fails with
  "Security type apart from Vnc Auth has not been implemented". No issue or PR asks for it.
- **Encoding-correct `ServerCutText`.** Upstream decodes it with `String::from_utf8_lossy`, so
  Latin-1 text, the encoding RFC 6143 specifies, loses every character above U+007F to U+FFFD.
  #27 fixes only the sending side. #29 only changes the size limit.
- **A correct Tight 24-bit TPIXEL byte order.** `to_true_color` always serialises little-endian,
  even when `big_endian_flag` is set. The gradient filter also packs pixels without the alpha byte
  that fill, copy and palette set. Nobody has filed an issue or PR for this.
- 16-bit Tight and cursor decoding, typed error events, the byte-bounded event queue, the
  `catch_unwind` task boundary, and image formats in Extended Clipboard (see the delta map below).

## Delta map

Where each fork delta from [`crates/vendor/vendored-forks.json`](../vendored-forks.json) goes:

| Fork delta                                                        | Upstream route                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Encoding-correct, bounded cut text (#3474)                        | Receiving side: **patch 1**. Sending side: open #27; it substitutes `?` for characters above U+00FF where the fork sends UTF-8, see below. Size: open #29 clips at 1 MiB where the fork skips anything over 16 MiB.                                                                                              |
| Tight 24-bit TPIXEL byte order and alpha (#3545)                  | **Patch 2.**                                                                                                                                                                                                                                                                                                     |
| VeNCrypt behind `vencrypt` (#1714), CA PEM parsing (#3975)        | **Patch 3**, redesigned for upstream: the caller passes in a rustls `ClientConfig`. So no certificate-verification modes, no `webpki-roots` and no PEM parsing are added to the library; that part moves into termiHub.                                                                                          |
| Spec-conformant TRLE (#3478)                                      | Open #24, the same fix. One difference: #24 drops the reusable palette at the end of each rectangle (as libvncclient does), while the fork keeps it across rectangles. termiHub does not advertise TRLE, so this does not matter for termiHub.                                                                   |
| Extended Clipboard (#3472)                                        | Open #35 (text only). The fork also carries the `dib` image format; that could follow as a small PR once #35 is merged.                                                                                                                                                                                          |
| Tight JPEG quality / compression level (part of #3464)            | Open #33. Its API (`set_quality` / `set_compression`) differs from the fork's `VncEncoding::TightJpegQuality` / `TightCompressLevel`, so termiHub's backend would change its calls.                                                                                                                              |
| Hostile-server hardening (#3473), upstream 0.6.0 ports (#3499)    | Mostly upstream since `0.6.0`. The zlib slot restore is open as #28. Still fork-only: `SetColorMapEntries` is skipped where upstream fails the session (low value), and the `catch_unwind` task boundary (a robustness choice; offer it only if the maintainer wants it).                                        |
| 8192 x 8192 rectangle bound                                       | Upstream caps at 3840 x 2160 today; open #29 raises it to 7680 x 4320 with 16384 per side. That is enough for termiHub's fixed and dynamic modes, so no PR is needed.                                                                                                                                            |
| ExtendedDesktopSize / SetDesktopSize (#3463)                      | Not a PR. Upstream has its own implementation (#20, #22); termiHub's backend would move to upstream's API on re-base. Open issue #32 matters for that move.                                                                                                                                                      |
| Typed `VncEvent::Error(Arc<VncError>)` (#3479) and error variants | Candidate **patch 4** (not prepared). It changes a public type, and it overlaps open #30 (named encoding errors). Prepare it after #30 is decided. termiHub classifies failures with `Protocol`, `UnsupportedEncoding`, `Internal`, `UnsupportedSecurity` and `AuthRejected`; patch 3 adds `Vencrypt` and `Tls`. |
| 16-bit colour: RGB565, Tight full-PIXEL, cursor to RGBA (#3464)   | Candidate **patch 5** (not prepared). It is a feature, it touches the same Tight code as patch 2 and open #28, and the cursor change alters what `SetCursor` emits. Prepare it after patch 2 lands.                                                                                                              |
| Byte-bounded decoded-event queue (#3511)                          | Not upstream. The fork only needs it because it raised the event queue to 4096 entries; upstream's queue holds 2 events. Re-check termiHub's 30 ms drain tick against upstream's queue when re-basing.                                                                                                           |

## Not for upstream (termiHub-specific)

- The `termiHub fork (#NNNN)` comment markers, this file, `upstream/`, the fork `README.md`, and
  the `description` / comment changes in `Cargo.toml`.
- Dropping the `minifb` dev-dependency and its doctest example (termiHub builds the crate as a
  workspace member without GUI libraries).
- Pinning rustls to the aws-lc-rs provider, the `TlsVerify` modes (`Roots`, `CaPem`, `Insecure`)
  and `webpki-roots`. These are termiHub's TLS policy; with patch 3 they belong in
  `crates/core/src/backends/vnc/`.
- The 4096-entry event queue and its byte budget (#3511), and termiHub's own limits where they
  differ from upstream's (16 MiB cut text, 8192 x 8192 area).
- The 16 MiB skip-not-fail `ServerCutText` behaviour. Open #29 clips instead, which serves the
  same purpose.

## Proposed pull requests

Ordered smallest and least controversial first. They are independent of each other.

### Patch 1: decode `ServerCutText` as Latin-1 when it is not UTF-8

File: [`upstream/0001-cut-text-latin1.patch`](upstream/0001-cut-text-latin1.patch) (3 files,
+69/-5).

**Title:** `fix: decode ServerCutText as Latin-1 when it is not valid UTF-8`

**Description:**

> RFC 6143 §7.6.4 says `ServerCutText` is ISO 8859-1 (Latin-1). The client decodes it with
> `String::from_utf8_lossy`, so every Latin-1 character above U+007F becomes U+FFFD: a server
> that copies "café" delivers "caf\u{FFFD}", and the original character cannot be recovered.
>
> Many servers send UTF-8 instead of Latin-1, so the text is now decoded as UTF-8 when it is
> valid UTF-8 and as Latin-1 otherwise. Latin-1 maps each byte to the code point with the same
> value, so nothing is replaced or lost. Valid UTF-8 decodes exactly as before. A Latin-1 text
> that also happens to be valid UTF-8 needs two or more characters from U+00C0 to U+00FF
> followed by U+0080 to U+00BF, which is rare in real text.
>
> Only `ServerCutText` changes. The size limit and the other length-prefixed strings (failure
> reasons, desktop name) are untouched. A new `limits::bytes` helper returns the raw bytes, and
> `limits::string` now uses it.
>
> This is the receiving half; #27 handles the sending half (`ClientCutText`), and the two do not
> depend on each other. The patch touches the same `ServerCutText` arm as #29, and its tests sit at
> the end of `messages.rs` like the tests of #27, #33 and #35. Whichever lands second needs a small
> rebase, which I'm happy to do.
>
> Tests: unit tests for Latin-1 that is not UTF-8, for valid UTF-8, and two `ServerMsg::read`
> tests on the wire bytes. `cargo fmt`, `cargo clippy` (with and without `--all-features`) and
> `cargo test` pass.

**Rationale:** a correctness fix with no API change. It is the receiving half of the bounded cut-text fix.
It does not compete with #27 or #29.

**Verification:** applies to `74c3887` (`git apply --check`); `cargo test --lib` passes
(55 tests, 4 new); clippy is clean.

**Trade-off with #27:** the fork sends text that Latin-1 cannot carry as UTF-8. #27 replaces
those characters with `?`, which follows the spec more strictly. Once #27 is merged, a termiHub
user copying non-Latin-1 text to a server without Extended Clipboard would get `?`. With
Extended Clipboard (open #35), such text goes as UTF-8 anyway. This is acceptable, so do not push
back on #27.

### Patch 2: Tight pixels in the negotiated byte order, with alpha in the gradient filter

File: [`upstream/0002-tight-byte-order-and-alpha.patch`](upstream/0002-tight-byte-order-and-alpha.patch)
(2 files, +83/-8).

**Title:** `fix(tight): honour the pixel format's byte order and set alpha in the gradient filter`

**Description:**

> Tight's 24-bit TPIXELs (32 bpp, three 8-bit channels) are expanded into a pixel of the
> negotiated format, but two things are wrong:
>
> - `to_true_color` always writes the pixel with `to_le_bytes`, even when `big_endian_flag` is
>   set. With a big-endian pixel format, Tight fill, copy and palette rectangles come out
>   byte-swapped, while Raw, ZRLE and TRLE rectangles of the same session are correct.
> - The gradient filter packs its pixels itself, also always little-endian, and without the
>   alpha byte that fill, copy and palette set. Gradient rectangles are therefore fully
>   transparent (alpha 0) where every other filter is opaque (alpha 255), and a consumer that
>   uses the alpha byte draws them invisible.
>
> `to_true_color` now writes the format's byte order, and the gradient filter goes through it,
> so all four filters produce the same pixel layout. Nothing changes for little-endian formats,
> except that gradient pixels now carry an opaque alpha byte like the other filters.
>
> Tests: a gradient rectangle (one row and one column, so both prediction directions run)
> checked against hand-computed pixels with alpha 255; and fill, copy, palette and gradient
> under a big-endian RGBA format, plus a big-endian BGRA fill checked through the format's shifts.
> Both new tests fail before the change. `cargo fmt`, `cargo clippy` (with and without
> `--all-features`) and `cargo test` pass.

**Rationale:** a pure correctness fix with no API change. Nobody else has proposed it. It
touches only the Tight codec and its test file. It conflicts only with the neighbouring lines
of open #28 (`read_tight_data`), which is a trivial rebase.

**Verification:** applies to `74c3887`; `cargo test --lib` passes (53 tests, 2 new; both fail
without the `tight.rs` change); clippy is clean.

### Patch 3: VeNCrypt behind a `vencrypt` feature

File: [`upstream/0003-vencrypt.patch`](upstream/0003-vencrypt.patch) (7 files, +672, nothing
removed).

**Title:** `feat: VeNCrypt security type (19) behind the vencrypt feature`

**Description:**

> Many VNC servers offer TLS only through VeNCrypt (security type 19): TigerVNC/Xvnc with
> `-SecurityTypes X509Vnc` or `X509Plain`, QEMU with `tls-creds`, libvirt and Proxmox consoles.
> The connector cannot talk to them: it fails with "Security type apart from Vnc Auth has not
> been implemented". The crate also cannot be extended from outside, because
> `VncClient::new` is not public, so a caller cannot run the VeNCrypt handshake itself and
> hand the stream back.
>
> This adds a client for VeNCrypt 0.2 behind a new, off-by-default `vencrypt` feature:
>
> - `VncConnector::set_vencrypt(VencryptConfig)`. When the server offers type 19, it is chosen
>   ahead of None and VNC authentication, because it is the type that encrypts. A server that
>   does not offer it is handled exactly as before.
> - `VencryptConfig::new(Arc<rustls::ClientConfig>, ServerName)`, plus `.username(..)` and
>   `.allow_plaintext(..)`. The caller builds the TLS config, so the caller chooses the crypto
>   provider (ring or aws-lc-rs) and how the certificate is verified: web PKI roots, a private
>   CA or a pinned certificate. The crate does not pick a provider, add a root store or ship a
>   "skip verification" switch. `vnc::rustls` re-exports the rustls version the config must
>   come from.
> - Sub-types: `X509None`, `X509Vnc` and `X509Plain` (260 to 262) over TLS. With a username
>   the username/password variant is preferred, without one the VNC-authentication variant.
>   The plain-text `Plain` sub-type (256) sends the password unencrypted, so it is only chosen
>   when `allow_plaintext(true)` is set and no X509 sub-type is offered. The anonymous-TLS
>   sub-types (257 to 259) need anonymous Diffie-Hellman cipher suites, which rustls does not
>   implement, so they are never chosen. If no usable sub-type is offered, the client answers
>   with sub-type 0 and returns an error.
> - The password comes from the existing `set_auth_method` callback.
> - Two new error variants, `VncError::Vencrypt(String)` and `VncError::Tls(String)`. They
>   exist with or without the feature, so the enum does not change shape with features.
>
> Dependencies: only `tokio-rustls` with `default-features = false`, so no crypto provider is
> compiled in by the crate. That adds rustls, rustls-pki-types, rustls-webpki, untrusted,
> subtle, zeroize and once_cell, and only when the feature is on. The dependency is declared for
> non-wasm targets only, and the code is `cfg`'d out on wasm32, so
> `cargo build --target wasm32-unknown-unknown --all-features` builds what it builds today.
>
> Tests (`tests/vencrypt.rs`, feature-gated): a real TLS handshake against an in-process rustls
> server with a generated certificate (`rcgen` and the ring provider, dev-dependencies only). It
> covers X509Plain and X509Vnc end to end, a certificate for the wrong name, plain text refused
> by default and accepted when allowed, a refused sub-type, a failed `SecurityResult` with its
> reason, and a server without VeNCrypt. Unit tests cover sub-type selection. `cargo fmt`,
> `cargo clippy --all-targets --all-features -- -D warnings`, `cargo test` with and without
> `--all-features`, and `cargo doc` pass.

**Rationale:** VeNCrypt is the reason the fork exists (#1714), and nothing equivalent is open
upstream. The patch is redesigned for upstream rather than copied from the fork:

- The caller supplies the rustls `ClientConfig`. Upstream then does not have to choose between
  ring and aws-lc-rs, or ship `webpki-roots` and a dangerous verifier.
- Plain text is opt-in.
- Upstream's style (`AuthResult`, `limits::string`, `VncError::General` for a server's failure
  reason) replaces the fork's error types.

The feature gate matches the dependency question from the brief: the cost is about seven small
crates, compiled only when the feature is on. Open #25 adds Cargo features for other parts of
the crate. If #25 lands first, `vencrypt` simply joins its feature list. Expect a conflict in
`Cargo.toml`, `connector.rs` and `lib.rs`.

**Verification:** applies to `74c3887`; `cargo test --all-features` passes (56 lib, 8 VeNCrypt
integration, 6 auth, 3 doc tests). `cargo test` without features passes. Clippy is clean with
`-D warnings` in both configurations. termiHub's own interoperability evidence for the
handshake (TigerVNC X509Vnc/X509Plain) comes from the fork's VeNCrypt code, which uses the same
wire sequence.

**What termiHub changes to adopt it:** build the `ClientConfig` in
`crates/core/src/backends/vnc/mod.rs`, moving `TlsVerify` (`Roots`, `CaPem`, `Insecure`), the
aws-lc-rs provider and `webpki-roots` there from `crates/vendor/vnc-rs/src/client/vencrypt.rs`. Call
`.allow_plaintext(true)` only if termiHub wants to keep today's behaviour, where the fork falls
back to plain `Plain` when nothing else is offered. Recommendation: do not; show the security
failure instead. Map `VncError::General` from a failed `SecurityResult` to the auth-failure path
until patch 4 provides a typed rejection.

## How to submit

Needs the maintainer's OK first. Then, per patch, in the order above:

1. Fork `HsuJv/vnc-rs` on GitHub and branch from `main`. Check that `main` still has no
   equivalent change, and check the open PRs listed above for new overlap.
2. `git apply crates/vendor/vnc-rs/upstream/000N-*.patch` (from a termiHub checkout, with the upstream
   clone as the working directory: `git -C <clone> apply <termiHub>/vendor/vnc-rs/upstream/...`).
   If `main` moved, re-apply by hand; the patches are small apart from patch 3.
3. Run `cargo fmt --check`, `cargo clippy -- -D warnings`,
   `cargo clippy --all-features -- -D warnings`, `cargo test --all-features` and, for patch 3,
   `cargo build --target wasm32-unknown-unknown --all-features`.
4. Commit with the PR title as the subject, open the pull request with the title and
   description above, and mention the related open PRs it touches.
5. Record each pull request link in `crates/vendor/vendored-forks.json` (the matching delta's `refs`)
   and in `docs/supply-chain.md` → "Upstreaming status".

Submit patch 2 first, then patch 1 (re-check #27 and #29 at that point), then patch 3. Since
the maintainer has thirteen unreviewed PRs and has been quiet for a month, opening all three at
once adds little; one small, clearly correct fix first also shows whether review has resumed.

## Retiring the fork

The fork can go once an upstream release contains patches 1 to 3 and the open PRs it relies on
(#24 TRLE is optional because termiHub does not advertise TRLE; #28, #29, #33, #35), plus a
typed-error change (patch 4) or an equivalent that termiHub can classify on. Then:

1. Point `crates/core/Cargo.toml` at the crates.io release with `features = ["vencrypt"]`, and remove
   `crates/vendor/vnc-rs` from the workspace members.
2. Port `crates/core/src/backends/vnc/` to upstream's API: resizing (#20), quality hints (#33), Extended
   Clipboard (#35), errors, and the TLS config (above). termiHub's own VNC backend tests,
   together with the moved hostile-server tests, become the regression guard.
3. Delete `crates/vendor/vnc-rs/`, its entry in `crates/vendor/vendored-forks.json`, its row in the
   "Upstreaming status" table and the parser watchlist note in `docs/supply-chain.md`.
4. Decide what happens to the fork-only robustness pieces that did not go upstream (the
   `catch_unwind` boundary and the event byte budget). Wrap them in termiHub's backend, or
   accept upstream's behaviour.
