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

### The one change: VirtualBox VRDP pointer shape updates kept whole ([#6284])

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

Drop the fork once an `ironrdp-session` release containing `6cdd9cc2` is adopted (together
with an `ironrdp-pdu` release containing its other half).

### Upstream review

Only `6cdd9cc2` was ported, so the delta stays minimal; the register's `reviewed_commit` is the
fork base. The other upstream `crates/ironrdp-session` commits after 0.13.0 (among them the RFX
geometry fix `56d691e3`) are reviewed in [#6289].

The registry-normalized `Cargo.toml` also gains a header comment and a
`[package.metadata.cargo-machete]` entry that ignores `qoicoubeh`: its library is named `qoi`,
so machete's name scan cannot see the `qoi::` uses behind the `qoi` feature.

Everything else is byte-for-byte upstream 0.13.0.

[#6284]: https://github.com/armaxri/termiHub/issues/6284
[#6289]: https://github.com/armaxri/termiHub/issues/6289

---

Abstract state machine to drive an RDP session.

This crate is part of the [IronRDP] project.

[IronRDP]: https://github.com/Devolutions/IronRDP
