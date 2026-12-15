# Runbook: a yanked crate or fresh advisory reds the Security Audit

The `Security Audit` workflow goes red with no code change to point at in two
situations:

- A **yanked crate** in `Cargo.lock`. The gate is `cargo deny check advisories`
  with `yanked = "deny"` in [`.cargo/deny.toml`](../../.cargo/deny.toml), so a withdrawn
  dependency never ships silently. The RDP sidecar's own
  `crates/rdp-sidecar/Cargo.lock` has the same gate
  ([`crates/rdp-sidecar/deny.toml`](../../crates/rdp-sidecar/deny.toml)), run by the
  **Security Audit (RDP sidecar)** job.
- A **freshly published RUSTSEC advisory** against any dependency. `cargo audit`
  fetches a live advisory DB, so a vulnerability disclosed upstream turns the job
  red the moment it is published.

Security Audit runs on every push to `develop`/`main`, daily on both branches,
and on pull requests that change a dependency manifest, a lockfile or the gate's
own config. A yank or advisory therefore shows up on `develop` within a day, and
on any open PR that touches dependencies. That looks like a broken PR and is not
one.

Both are almost always fixed by a one-line lockfile bump (or, for a
directly declared crate, a compatible `Cargo.toml` minimum bump).

**Real, fixable advisories are bumped, not suppressed.** A RUSTSEC advisory with
an upstream fix is cleared by upgrading to the fixed version, never by adding it
to the `ignore` list in [`.cargo/audit.toml`](../../.cargo/audit.toml) /
[`.cargo/deny.toml`](../../.cargo/deny.toml). That ignore list is reserved for non-actionable
transitive `unmaintained`/`unsound` advisories with no fix available (the
documented
[accepted risks](../supply-chain.md#accepted-risks-rust-advisories-and-pre-release-crates));
putting a fixable vulnerability there would silently ship it.

## Weekly report (no automatic updates)

**No automated job updates dependencies.** No workflow or bot creates a
dependency-update branch or PR, pushes, or merges. Checks only _report_; the
maintainer decides what to update and lands it by hand with the manual path
below.

The [`Dependency Report`](../../.github/workflows/dependency-report.yml) workflow
runs **weekly** (Mondays 06:17 UTC, dispatched on `develop` by
`scheduled-dispatch.yml`) and on demand. With a read-only token, and without
writing anything, it puts into its job summary:

- the compatible updates `cargo update` _would_ make, for `Cargo.lock` and
  `crates/rdp-sidecar/Cargo.lock` (`cargo update --dry-run --verbose`), plus how many
  crates have a newer SemVer-incompatible version;
- `cargo deny check advisories bans licenses sources` for both lockfiles (each
  with its own `deny.toml`);
- outdated npm packages (`pnpm outdated`). npm advisories stay with the Security
  Audit workflow's `pnpm audit` gates.

The run **fails only when something is actionable**: a cargo-deny finding (a
yanked crate, an advisory not on the accepted ignore list, a ban, license or
source violation). Pending updates and outdated packages are information.
Security Audit still audits every `develop`/`main` push and runs daily, so a
yank or advisory surfaces there within a day; the weekly report adds the list
of updates that would clear it.

Run it on demand the moment a yank or advisory is spotted:

```bash
gh workflow run dependency-report.yml --repo armaxri/termiHub --ref develop
```

Notes for a hand-made lockfile update:

- **A pre-release bump reds the tripwire.** If `cargo update` moves a pre-release
  crate (e.g. `rsa 0.10.0-rc.18` → `rc.19`), Rust Code Quality (at "Check
  pre-release crates are reviewed") fails on
  `scripts/internal/check-prerelease-crates.mjs`. That is intended:
  review the bump, then update the exact version in
  `.github/prerelease-allowlist.json` on the same PR.

## Fast manual fix

When a yank or a fresh advisory reds the PRs (or the weekly report flags one),
do this — it is fast once you know the shape. **Do not** try to debug the failing
PR; the PR is fine.

1. **Identify the crate and whether it is a yank or an advisory.** Run both
   locally — the **full** `cargo deny check` (_not_ advisories-only; the local
   yank cache lags, so the full check refreshes the index) and `cargo audit`
   (which fetches a fresh advisory DB):

   ```bash
   cargo deny check
   cargo audit
   # the RDP sidecar has its own lockfile and configs; run from crates/rdp-sidecar/:
   (cd crates/rdp-sidecar && cargo deny check && cargo audit)
   ```

   `cargo deny` prints `error[yanked]` / "detected yanked crate" for a yank;
   `cargo audit` names the advisory ID, the crate/version, and the fixed version
   (e.g. `RUSTSEC-2026-0293  ringbuf 0.5.0  Upgrade to >=0.5.2`).

2. **Bump just that crate.** For most cases `cargo update` respects the
   `Cargo.toml` constraints, so this is a lockfile-only change — no dependency
   version in `Cargo.toml` moves:

   ```bash
   cargo update -p <crate>
   # e.g. cargo update -p libssh2-sys
   # advisory with a known fixed version:
   cargo update -p ringbuf --precise 0.5.2
   # the same crate in the sidecar lockfile:
   cargo update --manifest-path crates/rdp-sidecar/Cargo.toml -p <crate>
   ```

   If the fixed/non-yanked version is outside the allowed range, widen the
   constraint in the owning `Cargo.toml` (for a directly-declared crate, bump its
   minimum to the fixed version). If no compatible non-yanked/fixed version
   exists at all, it is a genuine upstream problem — file a tracker and raise it.
   **A real, fixable advisory is bumped, never added to the `ignore` list** — see
   the top of this runbook.

3. **Verify green locally, then land that fix first.** Re-run `cargo deny check`
   to confirm it passes, open a small PR with a lowercase conventional subject
   (`fix(deps): bump <crate> off yanked <version>` or
   `chore(deps): update lockfile off yanked <crate>`), and **merge it before**
   the other open PRs. It is the unblocker; everything else waits on it.

4. **Reconcile the other open PRs.** Once the fix is on `develop`, each open PR
   picks up the corrected lockfile by **merging `develop` in** (never rebase,
   per the repo git workflow):

   ```bash
   git fetch origin
   git merge origin/develop   # keep git's default "Merge branch ..." message
   ```

   Their `Security Audit` job then goes green with no per-PR change.

## Why the yanked check is a hard gate

`yanked = "deny"` is a hard, blocking gate, not a warning.

- A yank is a real supply-chain signal: the author withdrew that exact version,
  often for a soundness or security reason. For a safety-critical app, shipping
  a withdrawn dependency unnoticed is the worse failure mode.
- The cost is the timing, not the strictness: a finding appears upstream at an
  arbitrary moment. Security Audit runs post-merge, daily and only on PRs that
  change dependencies; the weekly Dependency Report lists the pending updates;
  and the manual path above makes a finding a ~5-minute fix.
- If that ever becomes intolerable, the proportionate step is to split the yanked
  check into its own non-fail-fast job (advisory on PRs, still blocking on the
  `develop`/`main` push and release lanes), not to weaken the release gate. Its
  trade-off: a yank could merge to `develop` before anyone notices.
