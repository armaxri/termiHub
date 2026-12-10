# IronRDP Session (termiHub vendored fork)

## termiHub vendored fork

This is a vendored fork of `ironrdp-session` **0.13.0** for termiHub's RDP sidecar, forked for
[`termiHub#6284`](https://github.com/armaxri/termiHub/issues/6284). It is patched into the
workspace-excluded `rdp-sidecar` crate via `[patch.crates-io]`, like
`rdp-sidecar/vendor/ironrdp-pdu`, `rdp-sidecar/vendor/ironrdp-rdpsnd` and
`rdp-sidecar/vendor/ironrdp-rdpdr`.

**Fork base:** upstream tag `ironrdp-session-v0.13.0`, commit
[`0bd400f97fe01ef417e94aab846af84474ad88fb`](https://github.com/Devolutions/IronRDP/commit/0bd400f97fe01ef417e94aab846af84474ad88fb)
of [IronRDP](https://github.com/Devolutions/IronRDP), copied from the crates.io package
(without its registry-only `.cargo_vcs_info.json`, `Cargo.lock` and `Cargo.toml.orig`). The
fork is registered in [`vendor/vendored-forks.json`](../../../vendor/vendored-forks.json), and
a weekly CI job reports upstream releases, commits and advisories that the fork does not have
yet. See `docs/supply-chain.md` → "Vendored forks". Update both when re-basing or reviewing
upstream again.

### Change 1: VirtualBox VRDP pointer shape updates kept whole ([#6284])

A port of the `crates/ironrdp-session` half of upstream
[`6cdd9cc2`](https://github.com/Devolutions/IronRDP/commit/6cdd9cc206e8753b8462e0d045639215cc1bfb91)
("fix(pdu): tolerate under-declared VRDP pointer PDU", IronRDP#1536), which landed on master
after the 0.13.0 release and is not released yet. VirtualBox's VRDP server declares
`totalLength` as 24 on a complete slow-path pointer shape update. 0.13.0's `x224::Processor`
walks the MCS user data as concatenated Share Control PDUs, so it cut the update at byte 24 and
the session ended on the first pointer shape. Now, when a PDU declares exactly
`VRDP_POINTER_DECLARED_LENGTH` and the rest of the frame decodes as one complete pointer shape
update, it is processed as that one PDU; a genuine 24-byte PDU followed by another one is still
split. The commit's `ironrdp-pdu` half (the `VRDP_POINTER_DECLARED_LENGTH` constant and the
header decode that accepts the declaration) is in `rdp-sidecar/vendor/ironrdp-pdu`, which this
fork needs. The `src/x224/mod.rs` part of the commit is applied as is, marked
`termiHub fork (#6284)`; upstream's tests live in `ironrdp-testsuite-core`, which the sidecar
does not build, so the sidecar's `src/session_fork_tests.rs` drives the same frames through
`ActiveStage`: `under_declared_vrdp_pointer_reaches_active_stage`,
`concatenated_pdu_before_vrdp_pointer_reaches_active_stage` and
`concatenated_24_byte_cached_pointer_still_splits`.

Drop the fork once an `ironrdp-session` release containing `6cdd9cc2`, `56d691e3` and
`325dcd6e` (change 2) is adopted, together with an `ironrdp-pdu` release containing the other
half of `6cdd9cc2`.

### Change 2: server-supplied geometry no longer wraps u16 ([#6289])

Ports of two `crates/ironrdp-session` robustness fixes that landed on upstream master after
0.13.0 and are not released yet, applied as is and marked `termiHub fork (#6289)`. The sidecar
builds with `overflow-checks = true` in release, so before them a hostile or buggy server ended
the session with an arithmetic-overflow panic.

- [`56d691e3`](https://github.com/Devolutions/IronRDP/commit/56d691e3ff4f38b2ddd3c72b504a339f116f01d4)
  ("fix(session): stop RFX geometry from wrapping u16", IronRDP#2096), `src/rfx.rs`: RemoteFX
  tile rectangles are placed with checked u16 arithmetic (a tile starting past 65535 is skipped,
  one crossing it is cut) and clip rectangles are computed in u32 with exclusive bounds (a
  zero-sized region rectangle or channel clips nothing).
- [`325dcd6e`](https://github.com/Devolutions/IronRDP/commit/325dcd6e80ac8d28df3fe2700ab4e2cb85d247b0)
  ("fix(session): place surface bits by their bitmap's size", IronRDP#2490), `src/fast_path.rs`:
  Set/Stream Surface Bits are placed at destLeft/destTop with the Extended Bitmap Data's size
  (MS-RDPBCGR 2.2.9.2.1.1) instead of `destRight - 1` / `destBottom - 1`, so a zero or inverted
  destination no longer underflows; a bitmap with no pixels or one running past 65535 is skipped.

Upstream's tests live in `ironrdp-testsuite-core`, so the sidecar's `src/session_fork_tests.rs`
carries the regressions (`rfx_geometry`, on the MS-RDPRFX 4.2 sample in
`src/testdata/rfx_sample_messages.bin`, and `surface_bits_geometry`, through `ActiveStage`);
they fail without the port.

### Upstream review

Reviewed up to upstream master
[`90d07834`](https://github.com/Devolutions/IronRDP/commit/90d07834c674981cb35b50ad3e8634cf978825cb)
(2026-12-01) in [#6289]. Every upstream `crates/ironrdp-session` commit after 0.13.0:

| Commit     | Subject                                                         | Decision                                                                                                             |
| ---------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `6cdd9cc2` | fix(pdu): tolerate under-declared VRDP pointer PDU (#1536)      | Ported (#6284), change 1                                                                                             |
| `56d691e3` | fix(session): stop RFX geometry from wrapping u16 (#2096)       | Ported (#6289), change 2: server-reachable overflow panic                                                            |
| `325dcd6e` | fix(session): place surface bits by their bitmap's size (#2490) | Ported (#6289), change 2: server-reachable underflow panic                                                           |
| `c3a782ff` | perf(session): copy RGBA32 updates a row at a time (#2297)      | Not needed: performance only; the per-pixel copy it replaces is bounds-checked and correct                           |
| `cd6c2243` | feat(ffi): encode fast-path input without the active stage      | Not needed: refactor for the .NET binding; `process_fastpath_input` output is unchanged                              |
| `851747a1` | feat(ffi): expose display control readiness and capabilities    | Not needed: FFI-only API change (`display_control_ready` takes `&self`)                                              |
| `bbd1b879` | feat: add the MS-RDPEMSC mouse cursor dynamic channel (#2321)   | Not needed: new, default-off feature the sidecar does not use                                                        |
| `fbf25998` | feat(client): add MS-RDPECI core input dynamic channel (#2319)  | Not needed: new opt-in feature (`core-input`) the sidecar does not use                                               |
| `b553ed43` | fix(displaycontrol)!: let the caller take monitor layouts       | Not needed: server-side `DisplayControlServer` API change; the session part is a one-line call-site update           |
| `f633ea7a` | docs(session): describe the crate as client-side (#2550)        | Not needed: documentation only                                                                                       |
| `1e527875` | feat: use zrip for QOIZ zstd compression and decompression      | Not needed: alternative QOIZ backend; the sidecar does not enable the `qoi`/`qoiz` features                          |
| `950b0b10` | feat(web): add display_updates session extension (#2366)        | Not needed: new `encode_suppress_output` API for the web client; `request_full_redraw` sends the same PDUs as before |

Reviewed further up to upstream master
[`b327c18c`](https://github.com/Devolutions/IronRDP/commit/b327c18c7bac00db8ab95397a067ff2608311e90)
(2026-12-07) in [#6869]:

| Commit     | Subject                                                              | Decision                                                                                                                                                                                                                                         |
| ---------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `5d3130bd` | feat(web): decode EGFX H.264 with WebCodecs (#2551)                  | Not needed: adds `ActiveStage::poll_graphics_pipeline` for an asynchronous EGFX H.264 decoder; the sidecar registers no graphics pipeline (`ironrdp-egfx`)                                                                                       |
| `b327c18c` | fix(svc): decompress static channel chunks before reassembly (#2602) | Not needed: static channel chunks are only compressed when the client negotiates bulk compression, and the sidecar connects with `compression_type: None` (`src/rdp.rs`); the fix also needs the matching `ironrdp-svc` API, which is not forked |

The registry-normalized `Cargo.toml` also gains a header comment and a
`[package.metadata.cargo-machete]` entry that ignores `qoicoubeh`: its library is named `qoi`,
so machete's name scan cannot see the `qoi::` uses behind the `qoi` feature.

Everything else is byte-for-byte upstream 0.13.0.

[#6284]: https://github.com/armaxri/termiHub/issues/6284
[#6289]: https://github.com/armaxri/termiHub/issues/6289
[#6869]: https://github.com/armaxri/termiHub/issues/6869

---

Abstract state machine to drive an RDP session.

This crate is part of the [IronRDP] project.

[IronRDP]: https://github.com/Devolutions/IronRDP
