# vnc-rs (termiHub vendored fork)

Vendored fork of [`vnc-rs`](https://github.com/HsuJv/vnc-rs) `0.5.3`, an async
client-side implementation of the VNC/RFB protocol.

**Fork base:** upstream `0.5.3`, commit
[`f8ac0ee4915e8e1e1adb8880a0716761b91281f6`](https://github.com/HsuJv/vnc-rs/commit/f8ac0ee4915e8e1e1adb8880a0716761b91281f6)
(the version-bump commit; upstream publishes no tags). The fork is registered in
[`crates/vendor/vendored-forks.json`](../vendored-forks.json), and a weekly CI job
reports upstream releases, commits and advisories that the fork does not have
yet — see `docs/supply-chain.md` → "Vendored forks". Update both when re-basing or
reviewing upstream again (the reviewed state is below).

## Why this is vendored

Upstream `0.5.3` (and its `main`) cannot negotiate **VeNCrypt** (RFB security
type 19): the connector hard-errors on any security type other than
`None`/`VncAuth`, and `VncClient::new` is `pub(super)`, so a
manually-driven VeNCrypt+TLS handshake cannot be handed back to resume the
session. This is a crate-API limitation, not a crypto-stack conflict.

See [armaxri/termiHub#1714](https://github.com/armaxri/termiHub/issues/1714).

## What this fork changes

- Adds VeNCrypt 0.2 client negotiation over TLS behind the **`vencrypt`** feature
  (`src/client/vencrypt.rs`), reusing termiHub's in-tree rustls stack
  (`tokio-rustls`). Supported sub-types: `X509None`/`X509Vnc`/`X509Plain`
  (260–262) and `Plain` (256). The anonymous-TLS sub-types (257–259) require
  anonymous ciphers that rustls does not support and are not negotiated.
- Adds `VncConnector::set_vencrypt(...)` to opt a connection into VeNCrypt.
- Adds `VncError::Vencrypt` / `VncError::Tls` variants.
- Makes the standard RFB clipboard encoding-correct and bounded
  (`src/client/messages.rs`): `ServerCutText` is decoded as UTF-8 when valid and
  as Latin-1 (the RFB-specified encoding) otherwise, instead of
  `from_utf8_lossy`; `ClientCutText` is sent as Latin-1 when every character is
  representable and as UTF-8 otherwise; and a `ServerCutText` longer than
  `MAX_SERVER_CUT_TEXT_BYTES` (16 MiB) is skipped in bounded chunks rather than
  allocated (surfaced as `ServerMsg::ServerCutTextDropped`). The Extended
  Clipboard pseudo-encoding (UTF-8 / rich formats) is **not** implemented.
- Drops the GUI dev-dependency (`minifb`) and the doctest example that used it so
  the crate builds as a workspace member without system GUI libraries.

## Hardening against hostile servers (#3473)

A VNC server — buggy or hostile — must never be able to panic the client or make
it allocate unbounded memory. Upstream `0.5.3` did both; this fork changes:

- **`SetColorMapEntries`** (`src/client/messages.rs`): parsed and discarded
  (`ServerMsg::SetColorMapEntries`), consuming its `6 x number-of-colors` bytes
  through a fixed buffer, instead of `unimplemented!()`.
- **Pixel formats** (`src/codec/mod.rs`): the RGBA-emitting decoders share a
  checked `alpha_shift` / `pixel_mask` (no `<<` overflow for server shifts, no
  `unreachable!()` for non-32-bpp formats). Tight returns
  `VncError::WrongPixelFormat`; the cursor pseudo-encoding consumes its payload
  and skips the shape.
- **Encodings** (`src/config.rs`, `src/client/connection.rs`): an encoding number
  the client does not implement is `VncError::UnsupportedEncoding` instead of
  being silently decoded as Raw (which desynchronised the stream).
- **Geometry and lengths**: every pixel-carrying rectangle (and a CopyRect source)
  must fit the 16-bit coordinate space and stay within `MAX_RECT_PIXELS`
  (8192 x 8192); ZRLE length prefixes are bounded by `MAX_ENCODED_BYTES`;
  the `ServerInit` desktop name by 64 KiB; RFB/VeNCrypt failure reasons are read
  length-bounded (`auth::read_reason`) instead of `read_to_string` to EOF. All
  violations are `VncError::Protocol`.
- **Decoders**: Tight/ZRLE/TRLE palette indexes and RLE runs are bounds-checked
  (`VncError::InvalidImageData`), the TRLE/ZRLE tile cursor no longer overflows
  `u16` on 65535-row rectangles, a Tight one-colour palette is byte-indexed, a
  zlib stream slot emptied by an earlier failure is an error rather than an
  `unwrap()`, and the uninitialised-buffer helper and `unsafe` pixel copies were
  replaced with zeroed / bounds-checked equivalents.
- **Task boundary**: the internal decoder and connection tasks run behind a
  `catch_unwind` (`run_guarded`); a panic is logged and reported as
  `VncEvent::Error` (as `VncError::Internal`) so the consumer ends the session
  cleanly.
- **Typed error event** (#3479): `VncEvent::Error` carries the typed
  `Arc<VncError>` instead of its rendered text, so the consumer can tell a server
  protocol violation from a transport failure without parsing messages.
- Adds `VncError::Protocol` / `VncError::UnsupportedEncoding` /
  `VncError::Internal`. Regression and
  seeded fuzz tests live in `src/client/hostile_server_tests.rs`.

## Upstream fixes ported from vnc-rs 0.6.0 (#3499)

Reviewed upstream up to [`99ed1a2`](https://github.com/HsuJv/vnc-rs/commit/99ed1a28553c7594212adf30b9517d57fe46558d)
(release **0.6.0**, 2026-09-22). The fork base stays **0.5.3**
(`f8ac0ee4915e8e1e1adb8880a0716761b91281f6`): upstream's 20 commits rewrite the
same files as the #3473 hardening (connection loop, all codecs) and add a
~1000-line desktop-resize feature and a new public event, so re-basing would
mean re-porting all of our delta for no security gain. Ported instead, each
marked `#3499` in the source:

- **Handshake** (`b266a3f`, `6adeb0d`): `SecurityResult` is range-checked
  (upstream transmuted any `u32` into a two-variant enum — undefined behaviour);
  `SecurityType` uses an explicit match; an RFB 3.3 security type is checked
  _before_ narrowing to `u8` (`257` read as `1`, None); unknown offered types are
  skipped and an empty list is `VncError::Protocol` instead of an `assert!`; RFB
  3.8 None-auth reads and honours its `SecurityResult`; a failed VncAuth on 3.3
  no longer reads a reason 3.3 never sends. Reason and desktop-name bounds drop
  from 64 KiB to upstream's 4 KiB.
- **Pixel formats** (`1c07e2c`): wire booleans are normalised to 0/1 and
  `PixelFormat::validate` (2^n-1 maxima, shifts inside the pixel, no
  overlapping masks) runs in `VncConnector::build` and when the server's format
  is adopted. Tight also requires three 8-bit channels (`129e7c9`).
- **Geometry** (`623b894`): rectangles must use an encoding the client sent in
  `SetEncodings` (Raw always allowed) and lie inside the current framebuffer,
  tracked through `DesktopSize`; framebuffer sides are capped at 8192.
- **Tasks and queues** (`dea233d`, `6acf3da`): the stop signal cancels a
  decoder blocked mid-message and a blocked socket write; the network bridge
  reserves capacity inside the select, so it wakes when the decoder frees a slot
  (upstream could park forever with data pending); exit drops the bridge
  instead of awaiting an EOF send into a full queue; `VncClient::input` no longer
  holds the client mutex across backpressure (which could deadlock `close` and
  `poll_event`); decoder errors are delivered racing the stop signal.

Kept stricter or deliberately different from upstream: the 8192 x 8192 area
bound (`MAX_RECT_PIXELS`, upstream caps at 3840 x 2160 and would refuse 5K/8K
desktops), zero-sized rectangles stay legal, the 16 MiB skip-not-fail
`ServerCutText` bound, and `MAX_ENCODED_BYTES`. Upstream's run-length /
palette-index / zlib-slot fixes (`129e7c9`) were already covered by #3473.
The event-queue size stays 4096 (upstream: 2) because termiHub's driver drains
it on a 30 ms tick; it is bounded by memory as well since #3511 (below).

Not ported (features or tooling): desktop resizing (`cc4472d`, `6528704`,
`46934f4`), exposing the desktop name (`f2dcc3c`), the cargo-fuzz harness
(`ce7c4ee`; the seeded fuzz test in `hostile_server_tests.rs` covers the same
parsers), version/author/CI bumps and merge commits. Regression tests are in
`src/client/upstream_060_tests.rs`, `hostile_server_tests.rs`,
`connection.rs`, `config.rs` and `codec/mod.rs`.

Reviewed again up to
[`45f6d36`](https://github.com/HsuJv/vnc-rs/commit/45f6d3688ec77ec7f4976dc313ce28ed82a375a5)
(2026-11-09, #4923; no release after 0.6.0). The one fix, `bfd802b` ("accept server
layout announcements before pixels"), repairs upstream's own unreleased
ExtendedDesktopSize batching, which rejected a server layout followed by pixels in the
same update (wayvnc does this). The fork's own ExtendedDesktopSize handling (#3463)
applies each layout in wire order before the next rectangle is checked, so the bug never
existed here: `an_accepted_layout_resizes_the_framebuffer_for_later_rects`
(`desktop_size_tests.rs`) covers that order. Nothing was ported.

Reviewed again up to
[`74c3887`](https://github.com/HsuJv/vnc-rs/commit/74c388745b9ca22099277480c3c6f34522b2f1d4)
(2026-12-02, #5809), which matches the **0.6.1** crates.io release (its `src/` is identical).
Everything after `45f6d36` comes from the Apple Remote Desktop pull request (#23): the ARD
authentication module and connector negotiation (RFB security type 30, `b882651`, `6b48ad2`),
an `ard_probe` example, `ARD-VERIFICATION.md`, `afb6d6b` ("fix": refuse to raise a client
limited below RFB 3.8 for ARD, new `VncError::ArdVersionConflict`) and `6bccb19` ("build fix":
`as_chunks_mut` in the ARD credential cipher). All of it is ARD code that the fork does not
carry (no `security/ard`); none of it touches the framebuffer decoders, the RFB message parsers
or the VNC/VeNCrypt authentication the fork uses. Nothing was ported. ARD support itself is a
feature, not a fix; adopting it would be its own issue.

## Spec-conformant TRLE decoder (#3478)

Upstream decoded TRLE (encoding 15) as ZRLE without the zlib layer: it read a
`u32` length prefix and that many bytes before the tiles (ZRLE's framing, absent
from TRLE), used 64x64 tiles, and did not implement the palette-reuse
subencodings — so a real TRLE rectangle desynchronised the stream.
`src/codec/trle.rs` now follows RFC 6143 §7.7.5: 16x16 tiles read straight from
the stream, subencodings 0 (raw), 1 (solid), 2–16 (packed palette, rows
byte-padded), 127 (packed, previous palette), 128 (plain RLE), 129 (palette RLE,
previous palette) and 130–255 (palette RLE); 17–126 and a reuse before any
palette was sent are `VncError::InvalidImageData`. The reusable palette lives in
the decoder (so it spans rectangles) and is dropped when the pixel format
changes. Every read stays bounded by the tile geometry. termiHub still does not
advertise TRLE. Tests: `src/codec/trle.rs` and `hostile_server_tests.rs`.

## Decoded-event queue bounded by bytes (#3511)

The decoder-to-consumer queue was bounded only by count (4096 events), while a
single `VncEvent::RawImage` can be 256 MiB and Tight fill / ZRLE / TRLE
rectangles decode from a few wire bytes, so a hostile server could make the
client hold far more decoded memory than it sent. `src/client/event_queue.rs`
charges every queued event its payload size against a byte budget
(`MAX_QUEUED_EVENT_BYTES`, 256 MiB, one maximum-size image) until the consumer
takes it:

- Over budget, the decoder **waits** (it never drops an update, since later
  incremental rectangles depend on earlier ones). A parked decoder stops reading
  the network bridge, so the connection task stops reading the socket and TCP
  flow control pushes back on the server.
- An event larger than the whole budget is charged the whole budget and is
  delivered alone.
- `close()` closes the budget, so a decoder parked on it is released and the
  stop / input deadlock fixes above still hold.

Tests: `src/client/event_queue.rs` (accounting, backpressure, close) and
`src/client/event_budget_tests.rs` (a Tight-fill decompression flood through the
real client stays under budget, drains completely, and does not block `close`).

## 16-bit colour and Tight quality levels (#3464)

Upstream decoded only 32-bpp formats with three 8-bit channels: the cursor
decoder hit `unreachable!()` for anything else (skipped since #3473) and Tight
rejected every other format. termiHub can now negotiate 16-bit high colour:

- `PixelFormat::rgb565()` — little-endian RGB565 (maxima 31/63/31, shifts
  11/5/0).
- Tight (`src/codec/tight.rs`): a TPIXEL is 3 bytes only for 32 bpp with 8-bit
  channels (RFC-less Tight spec); for every other valid true-colour format it
  is the full PIXEL. Fill, copy, palette (incl. two-colour bit-packed) and
  gradient filters handle that case and emit `RawImage` pixels in the
  negotiated format; the gradient prediction runs per channel with the format's
  own shifts, maxima and byte order. Colour-map formats are
  `VncError::WrongPixelFormat`.
- Cursor (`src/codec/cursor.rs`): `VncEvent::SetCursor` pixels are now always
  RGBA8888 with the mask as alpha, converted from any valid true-colour format
  (either endianness, via `pixel_value` / `pixel_rgb` in `src/codec/mod.rs`).
  Colour-map or invalid formats still skip the shape without ending the session.
- ZRLE / TRLE / Raw already emitted negotiated-format pixels at 16 bpp; the
  consumer converts them (termiHub: `crates/core/src/backends/vnc/pixel.rs`).
- `VncEncoding` gains `TightJpegQuality(level)` (`-32 + level`) and
  `TightCompressLevel(level)` (`-256 + level`), levels clamped to `0..=9`. The
  enum lost its `#[repr(i32)]` discriminants; `VncEncoding::wire_value()` is the
  RFB encoding number.

Tests: `src/client/hostile_server_tests.rs` (16-bpp cursor incl. big-endian,
Tight fill/copy/palette/gradient, ZRLE), `src/codec/mod.rs` and `src/config.rs`.

## Tight 24-bit TPIXEL byte order and alpha (#3545)

Upstream's packed 24-bit TPIXEL path (32 bpp with 8-bit channels) always
serialised the expanded pixel little-endian, ignoring `big_endian_flag`, and
its gradient filter packed colours without the alpha lane that fill / copy /
palette set (alpha 0 instead of 255). Every Tight filter now unpacks and packs
channels through one pair of helpers in `src/codec/tight.rs`: the pixel honours
the format's shifts, maxima and byte order (`codec::push_pixel`), and the
24-bit case always carries an opaque alpha lane. The 24-bit and full-PIXEL
gradient decoders are one function. JPEG rects are self-describing and
unaffected.

Tests: `src/client/hostile_server_tests.rs` (fill / copy / palette / gradient
under little- and big-endian RGBA and big-endian BGRA, a hand-computed 2x2
gradient hitting both clamp ends, and all filters agreeing on alpha).

## ExtendedDesktopSize and SetDesktopSize (#3463)

Upstream `0.5.3` could only follow a server-dictated size (`DesktopSize`, -223);
upstream 0.6.0's desktop-resize work was not ported (see above). termiHub needs
client-requested sizes for its fixed and dynamic VNC resolution modes, so the
fork adds its own, hostile-server-hardened implementation of the community RFB
spec's ExtendedDesktopSize extension (`src/client/desktop_size.rs`):

- `VncEncoding::ExtendedDesktopSizePseudo` (-308). Only negotiated when the
  consumer adds it; termiHub does so for the fixed and dynamic modes only.
- The server's layout rectangle (`x` = reason, `y` = status, size, then
  `number-of-screens` 16-byte `SCREEN`s) is parsed with every length bounded
  first: more than `MAX_DESKTOP_SCREENS` (16) screens, or an accepted (status 0)
  size beyond 8192 per side, is `VncError::Protocol`. A refusal (non-zero
  status) never changes the framebuffer, whatever size it carries. It surfaces
  as `VncEvent::DesktopLayout(ExtendedDesktopSize)` (reason, status, size,
  screens); an accepted size change is also a `VncEvent::SetResolution`.
- If the extension was negotiated but the server's first `FramebufferUpdate`
  carries no layout rectangle, the server does not support it:
  `VncEvent::DesktopLayoutUnsupported` is emitted once.
- `X11Event::SetDesktopSize(DesktopSizeRequest)` sends RFB message 251. The
  request is validated in `input()` (non-empty size within 8192, 1..=16 screens
  that lie inside it), so an invalid one is an error to the caller and never
  reaches the socket or ends the session.
- The framebuffer size is shared between the decoder and the client handle
  (`ScreenCell`): upstream kept the `ServerInit` size forever, so after any
  resize `Refresh` / `FullRefresh` still requested the old geometry.

Tests: `src/client/desktop_size_tests.rs` (wire format, parser, read-loop
resize handling, unsupported inference, hostile inputs incl. a seeded fuzz of
layout rectangles, and SetDesktopSize / refresh through the real client).

## Extended Clipboard (#3472)

The standard `ServerCutText` / `ClientCutText` carry Latin-1 text only. The fork
implements the community RFB spec's Extended Clipboard pseudo-encoding
(`0xC0A1E5CE`, `src/client/ext_clipboard.rs`), opt-in via
`VncEncoding::ExtendedClipboardPseudo { images }`:

- The negative-length `ServerCutText` / `ClientCutText` forms are parsed and
  emitted with all five actions (`caps`, `request`, `peek`, `notify`,
  `provide`); `provide` payloads are zlib (flate2). A negative length is only
  interpreted when the consumer advertised the encoding.
- The client answers the server's `caps` with its own, requests notified
  formats it wants, answers `peek` / `request`, and sends local text (TigerVNC
  style: unsolicited `provide` when it fits the server's size, else `notify`).
  Until the server announces `caps` — a server without the extension never
  does — `X11Event::CopyText` keeps the legacy (#3469) message.
- Formats: `text` (UTF-8, CRLF, NUL-terminated — surfaced as `VncEvent::Text`)
  and, with `images`, `dib` (`VncEvent::ClipboardDib` raw bytes /
  `X11Event::CopyDib`). `VncEvent::ClipboardCapabilities` reports what the
  server announced. rtf / html / files are skipped; `files` has no specified
  payload layout, so it is not implemented (see the module docs).
- Bounds: the wire payload is capped at 64 MiB (larger is skipped unbuffered);
  each format's announced decompressed size is checked against its cap (text
  16 MiB, dib `MAX_CLIPBOARD_DIB_BYTES`) before anything is buffered, and one
  `provide` decompresses at most 64 MiB in total, skipped formats included. A
  malformed or over-cap message is consumed and dropped; the session continues.

Tests: `src/client/ext_clipboard_tests.rs` (round trips, caps, zlib bombs,
malformed / truncated input, the state machine, negotiation with and without
the extension through the real client).

## CA PEM parsing without rustls-pemfile (#3975)

The VeNCrypt `TlsVerify::CaPem` trust store (`src/client/vencrypt.rs`) parsed
its PEM bundle with `rustls-pemfile`, which is unmaintained
(RUSTSEC-2025-0134). It now uses `CertificateDer::pem_slice_iter` from
`rustls-pki-types` (the upstream-recommended successor, reached through
`tokio_rustls::rustls::pki_types`, so no new crate), and the `vencrypt` feature
no longer pulls `rustls-pemfile`. Behaviour is unchanged: every `CERTIFICATE`
block is added, other PEM sections are skipped, a malformed block is
`VncError::Tls("invalid CA PEM: ...")`, and a bundle without certificates is
still rejected. Tests: `src/client/vencrypt.rs`.

## Upstreaming

The plan for retiring this fork (a map of every delta to its upstream route, three
prepared patches against upstream `main` in [`upstream/`](upstream/), their pull-request
texts and the retirement steps) is in [`UPSTREAM.md`](UPSTREAM.md). Nothing has been
submitted upstream yet.

Everything else is upstream `0.5.3`, under the original MIT/Apache-2.0 licenses
(`LICENSE-MIT`, `LICENSE-APACHE`).
