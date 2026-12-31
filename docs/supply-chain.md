# Supply chain: overrides, audit gates, vendored forks and parser watchlist

This page is the tracked record for the `pnpm.overrides` block in
[`package.json`](../package.json), for how CI audits the dependency trees, for the in-tree
forks of third-party crates ([Vendored forks](#vendored-forks)) and for the crates that parse
untrusted remote input ([Untrusted-input parser watchlist](#untrusted-input-parser-watchlist)).

## Why overrides exist

An override force-resolves a **transitive** dependency to a version its parent's declared
range would not otherwise guarantee. Every entry here exists to pull in an advisory-patched
release before the direct dependency raises its own constraint. Overrides are a workaround for
upstream lag, so each one must say what it fixes and when it can go — otherwise a stale pin
silently holds a dependency back.

Rules:

1. **Every override has a row in the table below**, and every row has an override.
   [`scripts/internal/check-pnpm-overrides.mjs`](../scripts/internal/check-pnpm-overrides.mjs)
   enforces the parity and also fails on a **dead override** — one whose target package (or
   scoped parent) no longer appears in `pnpm-lock.yaml`, i.e. it constrains nothing.
2. **Bound the range below the next major** where the major changes the module shape
   (`js-yaml` 5 dropped its default export and broke markdownlint-cli2; `undici` 8 removed the
   handler jsdom needs). Bounding keeps the fix on the advisory-patched line.
3. **Retire an override with its advisory.** When the "Removal condition" holds — the parent's
   own declared range excludes every vulnerable version, or the parent left the tree — delete the
   entry, run `pnpm install`, and confirm the lockfile's resolved versions did not move backwards
   and `pnpm audit` did not regain the advisory.

Re-deriving whether an override is still load-bearing: look up the parent's declared range
(`pnpm why <pkg>` names the parent; its `package.json` has the range). If that range can still
resolve a version below the patched floor, the override is load-bearing.

## Override register

"Parent (declared range)" is what the override is overriding, measured when the entry was last
reviewed. Every overridden package below is dev/build-time only, except
`monaco-editor>dompurify` and `@radix-ui/react-tooltip>@radix-ui/react-dismissable-layer`, which
ship in the app bundle. The Radix row is not a security pin: it keeps every Radix layer on one
copy of the package, so tooltips, menus and dialogs share one Escape/outside-click stack (#6711).
`@radix-ui/react-popover` (the "?" help tips, #6902) is pinned exactly to `1.1.15` in
`package.json` for the same reason: it is the release that depends on dismissable-layer `1.1.11`.
Bump it only together with the other Radix layers.

| Override                                                    | Pin              | Parent (declared range)                                                                             | Advisory                                                                                                                                 | Removal condition                                                            |
| ----------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `markdown-it`                                               | `>=14.3.3 <15`   | markdownlint-cli2 0.22.1 (`14.1.1`, exact)                                                          | GHSA-gfr2-rv44-r23c, GHSA-6v5v-wf23-fmfq (smartquotes DoS), GHSA-253c-mchw-3w2r (linkify DoS)                                            | markdownlint-cli2 depends on markdown-it >=14.3.3                            |
| `js-yaml`                                                   | `>=4.3.2 <5`     | @eslint/eslintrc 3.3.7 (`^4.3.2`), cosmiconfig 9.0.1 (`^4.1.0`), markdownlint-cli2 0.22.1 (`4.1.1`) | GHSA-h67p-54hq-rp68, GHSA-5p4m-2wfm-xmqj, GHSA-2883-xcg3-v3hh                                                                            | every parent's range starts at or above the floor                            |
| `flatted`                                                   | `>=3.4.2`        | flat-cache 4.0.1 (`^3.2.9`), via eslint                                                             | GHSA-rf6f-7fwh-wjgh, GHSA-25h7-pfq9-p65f                                                                                                 | flat-cache requires flatted >=3.4.2                                          |
| `fast-uri`                                                  | `>=3.1.6 <4`     | ajv 8.18.0 (`^3.0.1`), via commitlint                                                               | GHSA-f65p-4m7j-42xc, GHSA-fph4-wmhf-6fwf, GHSA-jqff-g426-hqxp and earlier                                                                | ajv requires fast-uri >=3.1.6                                                |
| `rollup`                                                    | `>=4.59.0`       | vite 6.4.3 (`^4.34.9`)                                                                              | GHSA-mw96-cpmx-2vgc (path-traversal file write)                                                                                          | vite requires rollup >=4.59.0                                                |
| `postcss`                                                   | `>=8.5.23`       | vite 6.4.3 (`^8.5.3`)                                                                               | GHSA-qx2v-qp2m-jg93, GHSA-r28c-9q8g-f849, GHSA-fxqj-rqcc-2cmp                                                                            | vite requires postcss >=8.5.23                                               |
| `undici`                                                    | `>=7.30.1 <8`    | jsdom 28.1.0 (`^7.21.0`)                                                                            | GHSA-xjj6-f33q-929c, GHSA-4cwx-7wf7-3272, GHSA-8xcm-r25x-g524, GHSA-m8rv-5g2x-5cg5, GHSA-jr45-8vmc-qm54, GHSA-v3r7-h72x-cjcm and earlier | jsdom requires undici >=7.30.1                                               |
| `vite>picomatch`                                            | `>=4.0.4`        | vite 6.4.3 (`^4.0.2`)                                                                               | GHSA-c2c7-rcm5-vvqj (ReDoS), GHSA-3v7f-55p6-f55p                                                                                         | vite requires picomatch >=4.0.4                                              |
| `vitest>picomatch`                                          | `>=4.0.4`        | vitest 4.1.11 (`^4.0.3`)                                                                            | GHSA-c2c7-rcm5-vvqj, GHSA-3v7f-55p6-f55p                                                                                                 | vitest requires picomatch >=4.0.4                                            |
| `micromatch>picomatch`                                      | `2.3.2`          | micromatch 4.0.8 (`^2.3.1`)                                                                         | GHSA-c2c7-rcm5-vvqj, GHSA-3v7f-55p6-f55p                                                                                                 | micromatch requires picomatch >=2.3.2                                        |
| `minimatch@3>brace-expansion`                               | `>=1.1.18 <2`    | minimatch 3.1.5 (`^1.1.7`), via eslint                                                              | GHSA-f886-m6hf-6m8v, GHSA-3jxr-9vmj-r5cp, GHSA-mh99-v99m-4gvg, GHSA-rgw5-rvv9-x895                                                       | minimatch 3 requires brace-expansion >=1.1.18, or leaves tree                |
| `smol-toml`                                                 | `>=1.7.1 <2`     | markdownlint-cli2 0.22.1 (`1.6.1`, exact)                                                           | GHSA-7w5x-hrqm-74c2 (malformed-TOML DoS)                                                                                                 | markdownlint-cli2 depends on smol-toml >=1.7.1                               |
| `micromark-extension-math>katex`                            | `>=0.18.2 <0.19` | micromark-extension-math 3.1.0 (`^0.16.0`), via markdownlint 0.40.0                                 | GHSA-238p-pmpm-9mq7 (prototype pollution bypasses trust)                                                                                 | micromark-extension-math requires katex >=0.18.2, or leaves tree             |
| `tar`                                                       | `>=8.0.4 <9`     | cacache 19.0.1 and node-gyp 11.5.0 (`^7.4.3`), via @cyclonedx/cyclonedx-npm > libxmljs2             | GHSA-25mm-r35j-6hgm                                                                                                                      | node-gyp/cacache require tar >=8.0.4, or leave tree                          |
| `monaco-editor>dompurify`                                   | `>=3.5.0 <4`     | monaco-editor 0.57.0 (`3.4.15`, exact; 0.58.0 pins `3.4.17`)                                        | GHSA-hrxw-jjj6-2g2j (#6377)                                                                                                              | monaco-editor depends on dompurify >=3.5.0                                   |
| `@radix-ui/react-tooltip>@radix-ui/react-dismissable-layer` | `1.1.11`         | @radix-ui/react-tooltip 1.2.11 (`1.1.14`, exact); Menu, Dialog and Select pin `1.1.11`              | none (behaviour): two copies keep two layer stacks, so a lingering tooltip ate the Escape meant for a menu (#6711)                       | tooltip, menu, dialog and select all depend on one dismissable-layer version |

## Patched dependencies

`pnpm.patchedDependencies` in `package.json` applies a patch from `patches/` at install time.
pnpm fails the install when the patched version leaves the tree, so a Radix bump has to
revisit every patch here.

| Package                                    | Patch                                                     | Why                                                                                                                                                                                                                                                                                                                                              | Removal condition                                                                          |
| ------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `@radix-ui/react-dismissable-layer@1.1.11` | `patches/@radix-ui__react-dismissable-layer@1.1.11.patch` | The Escape handler compared the layer's index from its last render with the live stack size. Just after a layer opened, or after another layer (a tooltip) left, that index was stale until a later re-render, and the Escape went to no layer or to the dialog under the menu (#10004). The patch reads the live stack, as upstream 1.3.x does. | every Radix layer package depends on dismissable-layer 1.3.0 or later; then drop the patch |

## Audit gates

The npm audit runs in the **Security Audit** workflow
([`.github/workflows/security-audit.yml`](../.github/workflows/security-audit.yml)), which
runs on pull requests that change a dependency manifest or lockfile, on every push to
`develop`/`main` (post-merge), and daily.

- **Production tree — blocking.**
  [`scripts/internal/pnpm-audit-prod-gate.sh`](../scripts/internal/pnpm-audit-prod-gate.sh)
  runs `pnpm audit --prod` and fails on any high or critical advisory in the code that ships in
  the app. It soft-passes only when the registry is unreachable, never on a real
  advisory, and every soft-pass writes an **AUDIT SKIPPED — registry unreachable** marker to
  the job summary. On `main`, `release/*` branches and tags — and in the Release workflow,
  which sets `AUDIT_STRICT=1` — it runs in **strict mode**: an unreachable registry fails the
  job instead, so an unaudited tree never ships. Re-run the job once the registry
  is reachable.
- **Full tree (incl. devDependencies) — advisory, except when a fix exists.** Dev/build
  tooling does not ship, so a dev-only advisory with no patched version does not block
  unrelated PRs. The step still writes a per-severity count to the job summary and raises a
  warning annotation when any high or critical advisory is present, so it is visible without
  reading the log. A high or critical advisory that **already has a patched version** fails the
  step ([`scripts/internal/pnpm-audit-summary.mjs`](../scripts/internal/pnpm-audit-summary.mjs)):
  take the fix by bumping the tool, running `pnpm update <pkg>`, or adding/raising an
  override (with a row above). If the fix truly cannot be taken yet, add the advisory's GHSA id
  to `pnpm.auditConfig.ignoreGhsas` in `package.json` and list it here with the reason and
  what unblocks it.
- **Rust tree at release time — blocking.** The Release workflow's **Verify Rust
  Supply Chain** job runs `cargo audit` and `cargo deny check advisories bans licenses sources`
  on the tagged commit for the workspace, and `cargo deny` for the RDP sidecar's own lockfile,
  with pinned tool versions. RUSTSEC advisories and yanks are time-based, so this grades the
  advisory database as of the tag, not as of the merge: an advisory published after the merge
  blocks the release too. It also checks both lockfiles are fresh, and every release cargo
  build passes `--locked`. Every build job needs this job, so nothing is built or published
  until it passes. Accept an advisory the usual way (`.cargo/deny.toml` / `.cargo/audit.toml` with a
  row under _Accepted risks_ below), never by skipping the gate.

### Accepted advisories (`pnpm.auditConfig.ignoreGhsas`)

| GHSA                  | Package (path)                               | Severity | Why accepted                                                                                                    | Unblocked by                                         |
| --------------------- | -------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `GHSA-p98j-92pf-mc4p` | dompurify 3.4.15 (`monaco-editor>dompurify`) | low      | IN_PLACE-only; Monaco never sets `IN_PLACE`, and the shipped copy is vendored (see below)                       | a monaco-editor release vendoring DOMPurify >=3.4.16 |
| `GHSA-6688-9rhm-gjv2` | dompurify 3.4.15 (`monaco-editor>dompurify`) | low      | same as above                                                                                                   | a monaco-editor release vendoring DOMPurify >=3.4.16 |
| `GHSA-cg2g-xh64-v4q7` | dompurify 3.4.15 (`monaco-editor>dompurify`) | critical | SAFE_FOR_TEMPLATES-only; Monaco runs its own bundled copy and never sets it; accepted by the maintainer (#4917) | a monaco-editor release vendoring DOMPurify >=3.4.17 |
| `GHSA-mrv2-3pqr-j5jr` | dompurify 3.4.15 (`monaco-editor>dompurify`) | high     | IN_PLACE-only; Monaco runs its own bundled copy and never sets it; accepted by the maintainer (#4917)           | a monaco-editor release vendoring DOMPurify >=3.4.17 |

Why these are accepted rather than overridden: monaco-editor 0.57.0 declares
`dompurify: 3.4.15` but never imports the npm package. It ships a **vendored, pre-bundled copy**
at `monaco-editor/esm/vs/base/browser/dompurify/dompurify.js`, imported by `domSanitize.js`.
A `monaco-editor>dompurify` override only swaps the unused `node_modules` copy; `pnpm build`
still emits `@license DOMPurify 3.4.15` in the Monaco chunk. It would silence the audit without
changing a shipped byte. GHSA-p98j-92pf-mc4p, GHSA-6688-9rhm-gjv2 and GHSA-mrv2-3pqr-j5jr need
DOMPurify's `IN_PLACE` mode, and GHSA-cg2g-xh64-v4q7 needs `SAFE_FOR_TEMPLATES`. Monaco's
`domSanitize.js` calls `sanitize` only with `RETURN_DOM_FRAGMENT` / `RETURN_TRUSTED_TYPE`,
neither option is set anywhere in `monaco-editor/esm`, and `app/src/` does not use DOMPurify
directly, so the vendored copy is not reachable through them. Remove the first two ids when
Monaco ships a release pinning DOMPurify >=3.4.16 and the last two when it pins >=3.4.17, then
bump monaco-editor.

### Accepted risks (Rust advisories and pre-release crates)

The Rust side of the Security Audit workflow
([`security-audit.yml`](../.github/workflows/security-audit.yml)) runs `cargo audit` (config:
[`.cargo/audit.toml`](../.cargo/audit.toml)) and `cargo deny check` (config:
[`.cargo/deny.toml`](../.cargo/deny.toml)) on the root workspace. Its **Security Audit (RDP sidecar)** job
runs the same two tools from `crates/rdp-sidecar/` against the sidecar's own `Cargo.lock` (config:
[`crates/rdp-sidecar/.cargo/audit.toml`](../crates/rdp-sidecar/.cargo/audit.toml) and
[`crates/rdp-sidecar/deny.toml`](../crates/rdp-sidecar/deny.toml)), #4357. Both run on every push to
`develop`/`main`, daily over both branches, and on PRs that change a dependency manifest or
lockfile. A real vulnerability or a yanked crate fails the job; when that happens with no code
change to point at, follow the [yanked crate runbook](testing/ci-yanked-crate-runbook.md). The entries below are the only
exceptions. Each is a transitive crate pinned by an upstream dependency, with no fix we can take
today, and the maintainer accepted each as a documented risk (#3054, #3734, #5098) instead of
waiting on upstream. The ignore lists carry the same rationale next to each ID.

#### Advisories ignored in the root workspace

| Advisory                              | Crate (path)                                                                                                                                    | Kind          | Why it is not exploitable in termiHub                                                                                                                                                                                                                                                     | Leaves the tree when                                                     |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `RUSTSEC-2023-0071`                   | rsa 0.10.0-rc (`russh`, `ssh-key`)                                                                                                              | vulnerability | termiHub is an SSH client only. RSA client keys sign the server-chosen session hash once per login, and host-key checks are public-key verifications. There is no RSA decryption path, and a server sees one signature per connection, far from the timed sample the Marvin attack needs. | an rsa release with a constant-time fix                                  |
| `RUSTSEC-2026-0370`, `-0371`, `-0372` | zvariant, zbus_names, zvariant_derive (zbus 5 via `tauri-plugin-opener`/`tauri-plugin-single-instance` and `zbus-secret-service-keyring-store`) | unmaintained  | Folded into zbus 6.0 as its `wire` module, so no further standalone releases. No vulnerability is reported, only end of maintenance. zbus 5 is pinned by upstream crates, so no in-semver upgrade clears them. Accepted 2026-11-09 (#5098).                                               | the Tauri plugins, the keyring store and our own zbus dep move to zbus 6 |

cargo-deny lists only `RUSTSEC-2023-0071`. It never reports transitive `unsound` notices
(`unsound = "workspace"`) and does not gate unmaintained crates (`unmaintained = "none"`), so an
ignore entry for those would be stale. The rdp-sidecar keeps its own lists in
`crates/rdp-sidecar/.cargo/audit.toml` and `crates/rdp-sidecar/deny.toml`.

#### Unmaintained direct dependencies

| Crate         | Used for                                                                                                  | Why it is accepted                                                                                                                                                                                                                                                             | Leaves the tree when                                                       |
| ------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `trash` 5.4.2 | The local file browser's Delete, moved to the OS Trash (#8802), and its Undo on Windows and Linux (#8812) | Its author declared 5.4.2 the final release. No advisory exists. It is the one widely used library that covers all three OS Trash APIs, it is MIT-licensed, and it only ever moves a path the user chose to delete. A failure falls back to the permanent-delete confirmation. | a maintained fork or successor appears, or an advisory is filed against it |

#### Pre-release crates (#3734)

Most of the RustCrypto 0.7/0.10 and Dalek 3/5 lines that russh 0.65 uses are stable. A few
crates on them are only published as release candidates (`-rc.N`): `ssh-key` (pinned
exactly by russh), `rsa` and `pkcs1` (russh) and `picky`
(rdp-sidecar only). The full set is in
[`.github/prerelease-allowlist.json`](../.github/prerelease-allowlist.json). It is accepted
because:

- `Cargo.lock` pins every exact version, so nothing moves without a reviewed lockfile change.
- cargo-audit and cargo-deny cover these crates like any other crate. An advisory or a yank
  against one of them fails CI.
- We move to the stable releases when upstream publishes them, by bumping russh and IronRDP.

`bollard-stubs` is also on the allowlist, but it is not a risk: it uses the Docker Engine API
version as a permanent pre-release tag (#3735).

#### How entries leave

Removal is enforced, so this list cannot outlive the risk it describes:

- [`scripts/internal/check-prerelease-crates.mjs`](../scripts/internal/check-prerelease-crates.mjs)
  runs on every PR. It fails when a pre-release is locked without an allowlist entry, and when an
  entry no longer matches any locked crate.
- `cargo deny check` reports an `ignore` entry whose advisory no longer matches as
  `advisory-not-detected`.
- cargo-audit does not flag a stale ignore. When a crate leaves `Cargo.lock`, remove its ID from
  `.cargo/audit.toml` and its row above in the same PR. To check by hand whether an ID still
  fires, run cargo-audit outside the repo so the config is not picked up:
  `cd /tmp && cargo audit -f <repo>/Cargo.lock`.

## Vendored forks

Two third-party crates are carried as in-tree forks. A fork is consumed by **path** or
by **`[patch.crates-io]`**, so `cargo update`, the Dependency Report, `cargo audit` and `cargo deny` never
see the upstream crate again: an upstream security fix is not pulled in and a RustSec advisory
against the upstream crate is not reported. All forks sit on paths that handle bytes from outside
the app (remote servers or clients of the embedded servers), so the upstream crate is watched explicitly instead.

| Fork                                      | Upstream                                                                             | Base                           | Reviewed up to           | Why it is forked                                                                                                                                                                                                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------ | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crates/vendor/vnc-rs`                    | [HsuJv/vnc-rs](https://github.com/HsuJv/vnc-rs)                                      | 0.5.3 (`f8ac0ee`)              | 0.6.1 (`74c3887`, #5809) | VeNCrypt (#1714), bounded cut-text (#3474), hostile-server hardening (#3473), typed error event (#3479), upstream 0.6.0 fixes ported (#3499)                                                                                                                                                       |
| `crates/rdp-sidecar/vendor/ironrdp-rdpdr` | [Devolutions/IronRDP](https://github.com/Devolutions/IronRDP) `crates/ironrdp-rdpdr` | 0.9.1 (`ironrdp-rdpdr-v0.9.1`) | 0.9.1 (`8eb753d`, #7596) | Unknown MajorFunctions completed, never session-ending (#5124, fork-only). The 8-bit, UTF-8 drive DeviceData (#4923, #5809; upstream `4cd9d45`, `16866d1`) is in 0.9.1, and PreferredDosName (#4125), unsupported drive IRPs (#5118) and the flush/security MajorFunctions in 0.9.0 (#5117, #5139) |

The machine-readable register is [`crates/vendor/vendored-forks.json`](../crates/vendor/vendored-forks.json):
per fork the upstream repository and crate name, the fork base (version **and** commit), how far
upstream has been reviewed (`reviewed_version` / `reviewed_commit`), the local deltas with links,
and advisories checked and found not to apply (`acknowledged_advisories`, each with a reason).
Each fork's `README.md` also records its base version, commit and upstream URL.

**Upstream drift job (weekly).** The **Vendored Forks** workflow
([`.github/workflows/vendored-forks.yml`](../.github/workflows/vendored-forks.yml)) runs
[`scripts/internal/vendored-fork-drift.mjs`](../scripts/internal/vendored-fork-drift.mjs) every
Monday and on demand (`workflow_dispatch`). For every fork it asks:

1. **crates.io** — is there a stable upstream release newer than `reviewed_version`?
2. **GitHub** — which upstream commits touching the forked crate landed after
   `reviewed_commit`? This catches fixes before upstream releases them.
3. **OSV** — which advisories affect the upstream crate at `base_version`? OSV ingests the RustSec
   advisory database and GitHub advisories, so no build or synthetic lockfile is needed.

When anything is found it opens (or updates in place) **one** tracking issue labelled
`supply-chain`, titled "Vendored forks: upstream drift or advisories need review". When a later
run finds nothing left, it closes that issue. A failed upstream query fails the run rather than
reporting "all clear". The job is scheduled, not per-PR, and its token can
only read the repository and write issues.

**Resolving the tracking issue.** Advisories first: an advisory that reaches our fork is a
release blocker; port the fix or re-base. Then read the listed commits and releases, port every
security or robustness fix that reaches the fork, or re-base the fork on the new upstream
release (update `base_*` in the register, the fork's `Cargo.toml` version and its README). Finally
bump `reviewed_version` / `reviewed_commit` to the upstream state you reviewed, so the next run
reports only what is newer. The long-term fix is upstreaming the deltas so a fork can be retired
and the crate consumed by version range again.

**Watched upstream crates (not forked).** The register's `watched` array lists crates termiHub
does _not_ fork but whose upstream it watches the same way: every `ironrdp-*` crate
in `crates/rdp-sidecar/Cargo.lock` that is not forked (`ironrdp-async`, `-bulk`, `-cliprdr`, `-connector`,
`-core`, `-displaycontrol`, `-dvc`, `-egfx`, `-error`, `-graphics`, `-pdu`, `-rdpei`, `-rdpsnd`,
`-session`, `-svc`, `-tls`, `-tokio`). They come from crates.io, so `cargo audit` and `cargo deny`
already see their advisories, but `cargo update` stays on the locked semver line: nothing else says
when IronRDP lands a client-path fix on master or releases a breaking `0.y` minor. Each entry carries `crate`, `consumed_by`,
`lockfile`, `reason`, the upstream (`upstream_repo`, `upstream_branch`, `upstream_path`), the
reviewed state (`reviewed_version`, `reviewed_commit`) and `watch.crates_io`, and no path, base or
deltas. An optional `pending` list names known upstream fixes not yet in a release, with the
upstream commit (once merged) and links: `ironrdp-cliprdr` waits on IronRDP#2748 (see [Upstreaming status](#upstreaming-status)). The drift
job checks crates.io and the upstream commits under `upstream_path` for them, skips OSV, and
reports them in a separate **Watched upstream crates** section of the same report and tracking
issue.

To acknowledge a watched crate, read the listed releases and commits, adopt a fix that matters by
bumping the crate in `crates/rdp-sidecar/Cargo.toml` (a new `0.y` minor is breaking: port the sidecar
code), then bump the entry's `reviewed_version` / `reviewed_commit` to the upstream state you
reviewed and drop a `pending` fix once an adopted release contains it. When a fix cannot wait for a
release, fork the crate instead: move its entry from `watched` to `forks`.

**Consistency check (per change).**
[`scripts/internal/check-vendored-forks.mjs`](../scripts/internal/check-vendored-forks.mjs) runs
offline in the same workflow whenever `crates/vendor/**`, `crates/rdp-sidecar/vendor/**`, a lockfile or this page
changes. It fails when a vendored directory has no register entry (or an entry has no directory),
when an entry lacks its upstream, base, reviewed state or delta links, when the fork's
`Cargo.toml` name/version drifts from the register, or when a fork README does not record its base
version, base commit and upstream URL. For the watched crates it fails when an entry lacks a
required field or carries fork fields, when its `reviewed_version` is not on the semver line its
lockfile locks (a manifest bump must re-review the crate), or when an `ironrdp-*` crate in
`crates/rdp-sidecar/Cargo.lock` is neither forked nor watched. It also validates the watchlist below.

### Upstreaming status

Each fork is watched until its deltas are accepted upstream and it can be retired. A delta that is
ready to submit carries a prepared patch and pull-request description next to the fork; opening it
upstream is a maintainer action.

| Fork                                      | Upstream delta                                                                        | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Retire when                                                                                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `crates/vendor/vnc-rs`                    | Clipboard decoding, Tight byte order, VeNCrypt (#1714) and the rest of the fork delta | Three open pull requests against upstream `main` `74c3887` (`0.6.1`), not merged: [vnc-rs#37](https://github.com/HsuJv/vnc-rs/pull/37) (Tight pixels in the negotiated byte order, alpha in the gradient filter), [vnc-rs#38](https://github.com/HsuJv/vnc-rs/pull/38) (`ServerCutText` as Latin-1 when it is not UTF-8) and [vnc-rs#39](https://github.com/HsuJv/vnc-rs/pull/39) (VeNCrypt behind a `vencrypt` feature). Several other deltas (TRLE, Extended Clipboard, Tight quality hints, cut-text size and encoding) are open upstream as other contributors' pull requests. Patches, PR texts and the delta map are in [`crates/vendor/vnc-rs/UPSTREAM.md`](../crates/vendor/vnc-rs/UPSTREAM.md) | An upstream release carries the three pull requests and the overlapping open ones, and termiHub's VNC backend moves to upstream's resize and error API; steps in `UPSTREAM.md` |
| `crates/rdp-sidecar/vendor/ironrdp-rdpdr` | Completing unknown MajorFunctions (#5124)                                             | Fork-only: `ironrdp-rdpdr` 0.9.1 and upstream master (`8eb753d`) still fail to decode them; not submitted yet. Details in [`crates/rdp-sidecar/vendor/ironrdp-rdpdr/UPSTREAM.md`](../crates/rdp-sidecar/vendor/ironrdp-rdpdr/UPSTREAM.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                               | An `ironrdp-rdpdr` release completes unknown MajorFunctions; steps in `UPSTREAM.md`                                                                                            |

One fix for a **watched** crate is also open upstream. `ironrdp-cliprdr` 0.9.1 rejects a File
Contents Request whose `clipDataId` names no lock, even when clipboard locking was never
negotiated, so pasting a shared-folder file from an xrdp server reads as an empty file. The issue
is [IronRDP#2747](https://github.com/Devolutions/IronRDP/issues/2747) and the fix is the open pull
request [IronRDP#2748](https://github.com/Devolutions/IronRDP/pull/2748). Until a release carries
it, the sidecar drops the field itself (`SidecarCliprdr` in `crates/rdp-sidecar/src/cliprdr_channel.rs`);
the register lists it as `pending` on the `ironrdp-cliprdr` entry. Remove that fix-up and the
`pending` entry once the sidecar moves to a release with the fix.

When the Vendored Forks drift job reports new `vnc-rs` or `ironrdp-rdpdr` commits or a
release, check whether the delta landed before porting anything else: if it did, retire the fork
instead of re-basing it. Every upstream pull request is linked from its delta's `refs` in
[`crates/vendor/vendored-forks.json`](../crates/vendor/vendored-forks.json) and from the table above.

## Untrusted-input parser watchlist

The crates below parse bytes an attacker can control — a hostile or compromised server, a remote
client of an embedded server, or a network response. A parsing or soundness bug in them
is directly reachable, and most are pre-1.0, so they are the dependencies that most need to be
current. Treat an advisory against any of them as higher priority than a general dependency bump.

"Line" is the semver-compatible line in use (`0.y` before 1.0, `x` from 1.0). The consistency
check fails when the named lockfile has no locked version on that line, so a manifest bump cannot
leave this table stale. `cargo update` stays on the line, so a routine lockfile update never trips
it. The last three columns are prose.

| Crate               | Line  | Lockfile                                      | Parses (untrusted source)                                                                            | 1.0? | Our hardening / caps                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Tests / fuzzing                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | ----- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `russh`             | 0.65  | `Cargo.lock`                                  | SSH transport, key exchange, auth and channel data from SSH servers                                  | no   | Host key verified before auth; keyboard-interactive capped at 16 rounds (`crates/core/src/backends/ssh/keyboard_interactive.rs`)                                                                                                                                                                                                                                                                                                                                                                                                                                 | Unit tests; Docker SSH fixtures in the nightly integration lane; no fuzzing                                                                                                                                                                                                                                                                                                                          |
| `russh-sftp`        | 4     | `Cargo.lock`                                  | SFTP replies (directory listings, attributes, file data)                                             | yes  | Remote file reads capped at 256 MiB (`MAX_REMOTE_READ_BYTES`, `crates/core/src/files/mod.rs`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | SFTP Docker fixture in the nightly integration lane; no fuzzing                                                                                                                                                                                                                                                                                                                                      |
| `vnc-rs`            | 0.5.3 | `Cargo.lock`                                  | RFB server messages and framebuffer encodings from VNC servers                                       | no   | Vendored fork (see above): no server-reachable panics, 8192x8192 rect cap, bounded lengths, `catch_unwind` task boundary                                                                                                                                                                                                                                                                                                                                                                                                                                         | Hostile-server and seeded fuzz tests (`crates/vendor/vnc-rs/src/client/hostile_server_tests.rs`)                                                                                                                                                                                                                                                                                                     |
| `zune-jpeg`         | 0.4   | `Cargo.lock`                                  | Tight-encoded JPEG rectangles from VNC servers                                                       | no   | Decode errors drop the rectangle; output length checked against the reported size (`crates/core/src/backends/vnc/jpeg.rs`)                                                                                                                                                                                                                                                                                                                                                                                                                                       | Unit tests in `jpeg.rs`; no fuzzing                                                                                                                                                                                                                                                                                                                                                                  |
| `ironrdp-connector` | 0.13  | `crates/rdp-sidecar/Cargo.lock`               | RDP connection sequence (X.224, MCS/GCC, licensing, capability exchange) from RDP servers            | no   | Runs out of process in the RDP sidecar; sidecar IPC frames capped at 128 MiB; clipboard image size caps (#3474)                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Sidecar unit tests; no fuzzing                                                                                                                                                                                                                                                                                                                                                                       |
| `ironrdp-session`   | 0.14  | `crates/rdp-sidecar/Cargo.lock`               | RDP active-session output (fast-path/slow-path graphics, pointer, virtual channels) from RDP servers | no   | From crates.io; runs out of process in the RDP sidecar; static channel messages capped at 64 MiB and DRDYNVC carrier messages at 64 KiB before reassembly (`crates/rdp-sidecar/src/channel_limits.rs`, #7512); Display Control messages not yet capped (#7516); sidecar IPC frames capped at 128 MiB; clipboard image size caps (#3474)                                                                                                                                                                                                                          | Sidecar unit tests; no fuzzing                                                                                                                                                                                                                                                                                                                                                                       |
| `ironrdp-pdu`       | 0.11  | `crates/rdp-sidecar/Cargo.lock`               | RDP PDU decoding (the wire parser under the `ironrdp-*` crates)                                      | no   | From crates.io; as `ironrdp-session`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Sidecar Share Control Header unit tests (#3611); upstream tests                                                                                                                                                                                                                                                                                                                                      |
| `ironrdp-rdpdr`     | 0.9   | `crates/rdp-sidecar/Cargo.lock`               | RDP device-redirection (drive I/O request) PDUs                                                      | no   | Vendored fork (see above); opt-in per connection, serves only the one selected folder with symlink escapes refused (#1757); channel messages capped at 64 MiB (#7512)                                                                                                                                                                                                                                                                                                                                                                                            | Fork unit tests for the drive announce (#4125), unsupported drive IRPs (#5118) and unknown MajorFunctions (#5124); sidecar drive-backend unit tests; live xrdp RDP-15; no fuzzing                                                                                                                                                                                                                    |
| `ironrdp-rdpsnd`    | 0.11  | `crates/rdp-sidecar/Cargo.lock`               | RDP audio output channel PDUs                                                                        | no   | From crates.io; channel messages capped at 64 MiB (#7512)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Sidecar audio unit tests; no fuzzing                                                                                                                                                                                                                                                                                                                                                                 |
| `suppaftp`          | 11    | `Cargo.lock`                                  | FTP control replies and directory listings from FTP servers                                          | yes  | On the line that closes RUSTSEC-2025-0052 and RUSTSEC-2026-0271 (CRLF injection); FTPS via rustls                                                                                                                                                                                                                                                                                                                                                                                                                                                                | FTP Docker fixture in the nightly integration lane; no fuzzing                                                                                                                                                                                                                                                                                                                                       |
| `serial2`           | 0.2   | `Cargo.lock`                                  | Serial-port bytes and termios state from attached serial devices                                     | no   | From crates.io; the serial backend does no protocol parsing, it forwards bytes to the terminal                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `crates/core/src/backends/serial.rs` unit + macOS pty tests (guard standard rates on pseudo-terminals, #3701); upstream tests                                                                                                                                                                                                                                                                        |
| `serial2-tokio`     | 0.1   | `Cargo.lock`                                  | Serial-port bytes from attached serial devices (async reads/writes over `serial2`)                   | no   | From crates.io; bytes are forwarded to the terminal unparsed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `crates/core/src/backends/serial.rs` unit + macOS pty tests (`switch_baud_rate_*` guard the upstreamed `set_configuration(&self)`)                                                                                                                                                                                                                                                                   |
| `libunftp`          | 0.27  | `Cargo.lock`                                  | FTP commands from remote clients of the embedded FTP server (incl. MLSD/MLST/EPSV)                   | no   | From crates.io. Server is opt-in and bound to a configured host; reachable only through termiHub's front relay, which caps control lines at 8 KiB and fronts the passive ports (libunftp runs on loopback in PROXY mode, #3996); upstream's PROXY peer filter (libunftp#662) makes the loopback listener serve only relay-opened connections (#4100); upstream enforces a 5 s PROXY header timeout and an 8 KiB command-line cap; optional transfer-size cap; passive-only, plain FTP (no FTPS, so the X.509 client-cert parsing in `unftp-core` is unreachable) | Embedded FTP server tests incl. real socket sessions through the relay: overlong-line rejection, PASV/EPSV STOR/LIST/RETR, client-IP attribution, data-source rejection, a header-less backend connection leaves no task, a direct loopback connection with a forged PROXY header is refused and logged, a 501 keeps the session open (`crates/core/src/embedded_servers/ftp_server/relay_tests.rs`) |
| `unftp-sbe-fs`      | 0.4   | `Cargo.lock`                                  | Client-supplied paths mapped onto the served directory                                               | no   | Rooted at the configured directory through a `cap-std` directory handle; an unopenable root fails the session instead of panicking (#3975)                                                                                                                                                                                                                                                                                                                                                                                                                       | Embedded FTP server tests                                                                                                                                                                                                                                                                                                                                                                            |
| `axum`              | 0.7   | `Cargo.lock`                                  | HTTP requests from remote clients of the embedded HTTP server                                        | no   | Server is opt-in and bound to a configured host                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Embedded HTTP server tests (`crates/core/src/embedded_servers/http_server.rs`)                                                                                                                                                                                                                                                                                                                       |
| `tower-http`        | 0.5   | `Cargo.lock`                                  | Request paths resolved to served files (`ServeDir`)                                                  | no   | Directory listing rejects traversal outside the served root                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Embedded HTTP server tests                                                                                                                                                                                                                                                                                                                                                                           |
| `hyper`             | 1     | `Cargo.lock`, `crates/rdp-sidecar/Cargo.lock` | HTTP/1 and HTTP/2 framing (embedded HTTP server, HTTP client responses)                              | yes  | Upstream limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Upstream tests only                                                                                                                                                                                                                                                                                                                                                                                  |
| `jsonrpsee`         | 0.24  | `Cargo.lock`                                  | JSON-RPC requests received by the remote agent                                                       | no   | NDJSON framing with a 16 MiB line cap (`crates/core/src/ipc/ndjson.rs`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Agent dispatch and transport tests                                                                                                                                                                                                                                                                                                                                                                   |
| `hickory-resolver`  | 0.26  | `Cargo.lock`, `crates/rdp-sidecar/Cargo.lock` | DNS responses (DNS lookup network tool)                                                              | no   | Upstream limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Unit tests in `crates/core/src/network/dns.rs`                                                                                                                                                                                                                                                                                                                                                       |
| `surge-ping`        | 0.8   | `Cargo.lock`, `crates/rdp-sidecar/Cargo.lock` | ICMP echo replies (ping network tool)                                                                | no   | Upstream limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Unit tests in `crates/core/src/network/ping.rs`                                                                                                                                                                                                                                                                                                                                                      |
| `pnet_packet`       | 0.35  | `Cargo.lock`                                  | IP/ICMP packets (traceroute network tool)                                                            | no   | Upstream limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Unit tests in `crates/core/src/network/traceroute.rs`                                                                                                                                                                                                                                                                                                                                                |
| `rustls`            | 0.23  | `Cargo.lock`, `crates/rdp-sidecar/Cargo.lock` | TLS records and handshakes (FTPS, VeNCrypt, RDP TLS, HTTPS)                                          | no   | Upstream limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Upstream tests and fuzzing                                                                                                                                                                                                                                                                                                                                                                           |
| `rustls-webpki`     | 0.103 | `Cargo.lock`, `crates/rdp-sidecar/Cargo.lock` | X.509 certificate chains presented by servers                                                        | no   | Upstream limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Upstream tests and fuzzing                                                                                                                                                                                                                                                                                                                                                                           |

Keep the table current when adding a protocol, network tool or embedded server: a new crate that
decodes remote bytes gets a row. The pre-release review of this list is part of the
[release checklist](contributing.md#pre-release-checklist).
