# Vendored forks

Forks of third-party crates that termiHub carries in the tree, because it needs a fix or a
feature the upstream release does not have yet. Each fork is consumed by path or by
`[patch.crates-io]`.

Cargo, Dependabot, `cargo audit` and `cargo deny` no longer see the upstream crate, so
upstream fixes and advisories would go unnoticed. [`vendored-forks.json`](vendored-forks.json)
is the register that closes that gap. It records the upstream repository, the base the fork
was copied from, how far upstream has been reviewed and the local deltas. A weekly CI job
compares each entry with upstream, and `scripts/internal/check-vendored-forks.mjs` keeps the
register in sync with the fork folders. Each fork's `UPSTREAM.md` describes its own changes.

[`crates/rdp-sidecar/vendor/`](../rdp-sidecar/vendor/) is a second vendor root on purpose: the RDP
sidecar is a separate crate outside the Cargo workspace, with its own lockfile, so its fork
lives next to it. The same register covers both roots.

Details: [Supply chain → Vendored forks](../../docs/supply-chain.md#vendored-forks).
