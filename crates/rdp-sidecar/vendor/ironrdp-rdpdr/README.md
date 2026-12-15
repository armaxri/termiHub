# IronRDP RDPDR (termiHub vendored fork)

## termiHub vendored fork

This is a vendored fork of `ironrdp-rdpdr` **0.9.1** for termiHub's RDP sidecar. It was first
forked from 0.7.0 for [`termiHub#4125`](https://github.com/armaxri/termiHub/issues/4125),
re-based onto 0.9.0 for [`termiHub#5117`](https://github.com/armaxri/termiHub/issues/5117) and
onto 0.9.1 for [`termiHub#5139`](https://github.com/armaxri/termiHub/issues/5139). It is patched
into the workspace-excluded `rdp-sidecar` crate via `[patch.crates-io]`; it is the sidecar's only
IronRDP fork since #5139 retired the `ironrdp-pdu`, `ironrdp-session` and `ironrdp-rdpsnd` forks.

**Fork base:** upstream tag `ironrdp-rdpdr-v0.9.1`, commit
[`e16c983308897170cb5f70053d9afa5122499753`](https://github.com/Devolutions/IronRDP/commit/e16c983308897170cb5f70053d9afa5122499753)
of [IronRDP](https://github.com/Devolutions/IronRDP), copied from the crates.io package
(without its registry-only `.cargo_vcs_info.json`, `Cargo.lock` and `Cargo.toml.orig`). The
fork is registered in [`crates/vendor/vendored-forks.json`](../../../vendor/vendored-forks.json), and
a weekly CI job reports upstream releases, commits and advisories that the fork does not have
yet. See `docs/supply-chain.md` → "Vendored forks". Update both when re-basing or reviewing
upstream again. The status, prepared upstream text and retirement steps are in
[`UPSTREAM.md`](UPSTREAM.md).

### Change 1: Device I/O Requests with an unknown MajorFunction are completed ([#5124])

**Fork-only; upstream master still fails such a request.** In 0.9.1 a Device I/O Request whose
MajorFunction is not one the crate knows fails to decode before the device is even looked up,
and `ironrdp-session` ends the whole RDP session. MS-RDPEFS 3.1.5.2 says such a request SHOULD
be completed with `STATUS_UNSUCCESSFUL`:

- `Rdpdr::process` decodes the header of a `PAKID_CORE_DEVICE_IOREQUEST` through the
  crate-private `DeviceIoRequest::decode_or_unknown`, which returns a well-formed header with an
  unknown MajorFunction as an `UnknownMajorFunctionRequest` instead of an error.
- `Rdpdr::handle_unknown_major_function` completes it with a header-only `STATUS_UNSUCCESSFUL`
  `DR_DEVICE_IOCOMPLETION` when the device was announced and not rejected, and ignores it
  otherwise, as 0.9.1 ignores any other IRP for such a device.

A header cut short is still a decode error, and the public `DeviceIoRequest::decode` still
rejects an unknown MajorFunction. Marked `termiHub fork delta (#5124)`; tests
`termihub_unknown_major_function_*`, `termihub_a_device_io_request_header_cut_short_*` and
`termihub_public_decode_still_rejects_an_unknown_major_function` in `src/lib.rs`, and the
sidecar's `rdp::tests::unknown_major_function_irp_is_completed_and_the_channel_keeps_serving`.
The crate's tests run with `cargo test -p ironrdp-rdpdr` from `crates/rdp-sidecar/`.

### Re-base onto 0.9.1 ([#5139])

0.9.1 (2026-12-11) contains the 0.9.0 fork's change 1, so the re-base dropped it: the drive
`DeviceData` as null-terminated 8-bit characters, with the characters MS-RDPEFS 2.2.1.3 forbids,
a colon before the end and a NUL replaced by `_`, and a name outside ASCII as its UTF-8 bytes
(upstream [`4cd9d4506`](https://github.com/Devolutions/IronRDP/commit/4cd9d45060df01c731f5d814537ecd86d425190d),
IronRDP#2342, for [#4923]; [`16866d127`](https://github.com/Devolutions/IronRDP/commit/16866d127221faa28605fd8e95592beea4e68cb7),
IronRDP#2383, for [#5809]). The fork's `termihub_fork_tests` for it went with it; the sidecar's
`rdp::tests::drive_announce_carries_the_drive_name_in_preferred_dos_name` and the live xrdp test
RDP-15 (`crates/core/tests/rdp.rs`) still cover the announce. The fork's change 2 (#5124) is change 1
now. The 0.9.0 re-base ([#5117]) had already dropped `PreferredDosName::for_drive` ([#4125]),
the unsupported drive IRPs (`0f9154d2`, [#5118]) and the flush and security MajorFunctions
(`d1c63ecd7b`).

### Upstream review

Reviewed upstream `crates/ironrdp-rdpdr` up to IronRDP master
[`0db28d5d`](https://github.com/Devolutions/IronRDP/commit/0db28d5d) (2026-12-11, [#5139]).
Everything up to 0.9.1 is in the base, including `cbaef504` (return drive request CompletionIds,
IronRDP#2645), a server-side API. After the release, master touches the crate only with the
release bookkeeping (`e54630c8`). No commit completes an unknown MajorFunction, so change 1 stays
fork-only.

Reviewed again up to master
[`8eb753d4`](https://github.com/Devolutions/IronRDP/commit/8eb753d4aa5e9fa9a8dbcca35707e92777788373)
(2026-12-15, [#7596]); nothing was ported:

- `d6a26476` (report drive requests that will never complete, IronRDP#2657) and `185dcd11`
  (report each drive request's CompletionId, IronRDP#2656) change only `src/server.rs`, the
  server side of the channel. The sidecar is an RDP client and does not use `RdpdrServer`.
- `8eb753d4` (RDPDR over a dynamic virtual channel, IronRDP#2731) adds the
  `Rdpdr::DVC_CHANNEL_NAME` constant and `PROTOCOL.md`, an opt-in client feature the sidecar
  does not use. It is not a fix.

None of them touches `DeviceIoRequest::decode`, so master still fails an unknown MajorFunction.

Retire the fork once an `ironrdp-rdpdr` release completes an unknown MajorFunction instead of
failing to decode it (steps in `UPSTREAM.md`). Apart from change 1, everything is byte-for-byte
upstream 0.9.1 (the manifest is the registry-normalized one with a header added).

[#4125]: https://github.com/armaxri/termiHub/issues/4125
[#4923]: https://github.com/armaxri/termiHub/issues/4923
[#5117]: https://github.com/armaxri/termiHub/issues/5117
[#5118]: https://github.com/armaxri/termiHub/issues/5118
[#5124]: https://github.com/armaxri/termiHub/issues/5124
[#5139]: https://github.com/armaxri/termiHub/issues/5139
[#5809]: https://github.com/armaxri/termiHub/issues/5809
[#7596]: https://github.com/armaxri/termiHub/issues/7596

---

Implements the RDPDR static virtual channel as described in
[\[MS-RDPEFS\]: Remote Desktop Protocol: File System Virtual Channel Extension][spec]

[spec]: https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpefs/34d9de58-b2b5-40b6-b970-f82d4603bdb5

This crate is part of the [IronRDP] project.

## Virtual Printers

`Rdpdr::with_printer` announces a PostScript virtual printer using
`MS Publisher Imagesetter` as the default server-side driver. This matches
FreeRDP's default CUPS printer driver for PostScript redirection and keeps the
client format-agnostic: printer IRPs deliver the raw job bytes to the backend.
Printer devices are advertised after the server sends `RDPDR_USER_LOGGEDON_PDU`;
pre-logon announces remain reserved for special devices such as smart cards.

Use `Rdpdr::with_printer_driver` when the target host needs a different
installed printer driver. The selected driver controls the document format the
server writes to the redirected printer, so consumers are responsible for any
PostScript-to-PDF or other conversion step before presenting the job to a user.

`Rdpdr::with_redirected_printer` announces an `RdpdrPrinter` with its own flags and cached configuration.
Call it once per printer: each one gets its own `PRN<n>` port name, and only the first printer marked default keeps the default flag, as MS-RDPEPC 2.2.2.1 requires.

## Printer Cache Data

Windows servers send `PAKID_PRN_CACHE_DATA` when a user changes printing preferences, installs a queue on the redirected port, or renames or deletes a redirected queue (MS-RDPEPC 3.2.5.1.3 to 3.2.5.1.6).
`Rdpdr::with_printer_cache_store` saves these through an embedder-supplied `RdpdrPrinterCacheStore` and sends the saved data back as `CachedPrinterConfigData` in the next announcement.
A driver saved from an add event replaces the announced driver unless the printer was created with `with_explicit_driver(true)`.
Cached configuration is driver-specific (MS-RDPEPC 3.1.1.1), so each entry records the driver it was produced for, and it is not sent with another driver.
The channel does no I/O itself: `InMemoryRdpdrPrinterCacheStore` keeps entries for the process lifetime, and `ironrdp-rdpdr-native` provides a file-backed store.
Store errors, oversized blobs (over 256 KiB), and messages for printers this client did not announce are logged and ignored; a malformed message fails the channel, as other malformed RDPDR packets do (MS-RDPEFS 3.1.5.2).
Entries are keyed by the local queue name and record the name the server gave the printer, from a rename event or a queue installed on the redirected port, so the next announcement uses that name (MS-RDPEPC 3.2.5.1.3, 3.2.5.1.6).
The redirected printer is renamed, not the local Windows queue: a server must not rename printers on the client machine.

`PAKID_PRN_USING_XPS` is decoded and ignored, because this crate never sets `RDPDR_PRINTER_ANNOUNCE_FLAG_XPSFORMAT`.

[IronRDP]: https://github.com/Devolutions/IronRDP
