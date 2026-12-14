# build-and-ci

## Desktop Application

```mermaid
graph TB
    subgraph "Developer Machine"
        subgraph "termiHub Application"
            WV[WebView / React UI]
            RS[Rust Backend]
        end

        OS[Operating System]
        WV --> RS
        RS --> OS
    end

    subgraph "Build Artifacts"
        WIN[Windows: .msi / .exe<br/>x64]
        LINUX[Linux x64: .AppImage / .deb / .rpm]
        LINUXARM[Linux ARM64: .deb / .rpm]
        MAC[macOS: .dmg<br/>x64, ARM64]
    end
```

| Platform | Architectures                      | Installer Formats           | Min OS Version            |
| -------- | ---------------------------------- | --------------------------- | ------------------------- |
| Windows  | x64                                | `.msi`, `.exe`              | Windows 10 1809+ (ConPTY) |
| Linux    | x64                                | `.AppImage`, `.deb`, `.rpm` | WebKitGTK 4.1+            |
| Linux    | ARM64                              | `.deb`, `.rpm`              | WebKitGTK 4.1+            |
| macOS    | x64 (Intel), ARM64 (Apple Silicon) | `.dmg`                      | macOS 10.15+              |

No AppImage is built for Linux ARM64: `linuxdeploy`, the AppImage tool, is
x86_64-only, so the native ARM64 release runner produces `.deb` and `.rpm` only.

**Package metadata (#7184).** The installers carry the project's metadata, not
Tauri's template values. `bundle` in `src-tauri/tauri.conf.json` sets the
publisher (`termiHub`: the MSI Manufacturer and the Apps & features Publisher),
copyright, homepage, license, category and the short and long descriptions (the
`.deb` Description, the rpm Summary and Description, the launcher Comment). The
`.deb` Maintainer comes from `authors` in `src-tauri/Cargo.toml`: the project
and its URL, never a person or an e-mail address. Tauri names the Linux package
after the kebab-cased productName, so `src-tauri/tauri.linux.conf.json` sets
productName to `termihub` on Linux only (`apt remove termihub`); the `.deb`
conflicts with and replaces, and the rpm obsoletes, the old `termi-hub`. The
launcher entry comes from `src-tauri/packaging/linux/termihub.desktop.hbs`,
which keeps the menu name `termiHub` and sets
`Categories=System;TerminalEmulator;Network;`. `dev-build.yml` and `release.yml`
run `scripts/internal/verify-package-metadata.sh` on every built `.deb`, `.rpm`
and AppImage, and `release-windows-smoke.yml` checks the installed MSI's
Publisher.

**Windows ConPTY host (#4121).** The Windows installers ship Microsoft's
`conpty.dll` + `OpenConsole.exe` (from the `Microsoft.Windows.Console.ConPTY`
NuGet package, MIT) next to `termihub.exe`. `portable-pty` loads a `conpty.dll`
from the executable's directory in preference to the inbox `kernel32` ConPTY,
and that DLL starts the `OpenConsole.exe` beside it as the console host. The
inbox host re-renders the child's output and drops DCS strings such as SIXEL;
the packaged host forwards the child's VT verbatim, so inline images work in
local terminals. The files are never committed: `scripts/internal/fetch-conpty.sh`
(`.cmd`/`.ps1` twin) downloads the version pinned in
`src-tauri/packaging/windows/conpty.env`, refuses it unless the package and both
files match their SHA-256 pins, and stages them for the bundle-only config
fragment `src-tauri/tauri.conpty.conf.json`, which maps them to the install root.
`release.yml` / `dev-build.yml` then fail unless the built MSI (and dev NSIS)
carries both files next to `termihub.exe`, pinned and Microsoft-signed
(`scripts/internal/verify-conpty-bundle.ps1`). Builds without the fragment — `cargo`
test binaries, `scripts/dev.cmd` before a fetch, a portable copy that leaves the
files behind — fall back to the inbox host, so the PTY code
(`core/src/backends/local_shell.rs`, `conpty_cursor.rs`) supports both.

**Windows Visual C++ runtime (#4172).** Release builds link the Visual C++ runtime
statically, so the installers need no VC++ Redistributable; only the Universal CRT
(`ucrtbase.dll`, part of Windows 10+) stays dynamic. `termihub.exe` gets it from
tauri-build's static mode, enabled in `src-tauri/build.rs` for the release profile
only: that mode writes a stub `msvcrt.lib` into the crate's `OUT_DIR` and adds it
to the link search path, which cargo also hands to rustdoc for the doc tests of the
other workspace crates, where the stub breaks linking (#4170). Debug and test builds
therefore keep the dynamic runtime. The RDP helper and the plugin runner build with
`-C target-feature=+crt-static` (`scripts/build-rdp-sidecar.*` /
`scripts/build-plugin-runner.*` with a `*-windows-msvc` `--target`). `release.yml` /
`dev-build.yml` fail when any `.exe`/`.dll` in the MSI (and dev NSIS) imports
`VCRUNTIME*.dll` or `MSVCP*.dll`, or when `termihub.exe` or
`termihub-plugin-runner.exe` is missing from it
(`scripts/internal/verify-no-vcruntime.ps1`).

**Plugin runner sidecar (#4202).** The out-of-process plugin host
`termihub-plugin-runner` (#4182) ships like the RDP helper: the second Tauri
`externalBin` in `tauri.sidecar.conf.json`, staged as
`src-tauri/binaries/termihub-plugin-runner-<triple>[.exe]` by
`scripts/build-plugin-runner.* --tauri-externalbin` and installed next to the app
binary. `core/build.rs` embeds the staged file's SHA-256 (release profile only) as
`TERMIHUB_PLUGIN_RUNNER_SHA256`; before spawning the **bundled** runner the host
hashes it through a retained handle, spawns through that handle and re-hashes it
after the spawn (`core/src/plugin/sandbox/locate.rs`, reusing the runner loader's
`PinnedLibrary`), and refuses a missing or tampered one with "Plugin runner is
missing — reinstall termiHub". A runner picked explicitly (the debug-build and test override
`TERMIHUB_PLUGIN_RUNNER`) and debug builds, which resolve the cargo-built
runner, skip the check. On macOS the build script ad-hoc signs the staged runner
under its installed name, so the release's inside-out re-sign of the `.app` is
byte-identical and the digest still matches. `scripts/internal/verify-plugin-runner-bundle.sh`
checks that a bundle's runner starts and matches the digest the app embeds:
`build.yml` (PR), `dev-build.yml` / `release.yml` (target dir, AppImage, `.deb`,
re-signed `.app`), the release install smokes and `release-check`. Every build runs
native plugins only through the runner (ADR-19, #4189); there is no in-process load
path left to fall back to, and since #4373 the desktop's build does not even contain one
(the loader's `dlopen` half is behind the runner-only `runner` feature).

The Windows **agent** binaries (#4175: `termihub-agent-windows-x64.exe` /
`-arm64.exe`) link it statically too, because the desktop deploys them to remote hosts
that may lack the redistributable (Windows Server Core, a fresh VM). Their release
builds add `-C target-feature=+crt-static` to `RUSTFLAGS` with an explicit
`--target` (`release.yml`'s `agent-binaries-windows` job, `scripts/build-agents.*`
for `*-pc-windows-msvc` targets), so the flag reaches only the agent's own crates,
never build scripts or proc macros; the agent's `cargo test` builds stay dynamic.
`release.yml` and `agent.yml`'s `build-windows` job check the built `.exe` with
`verify-no-vcruntime.ps1 -Exe`, and the Windows SSH-host lane
(`scripts/internal/run-windows-ssh-host-suite.sh`) deploys a static build as well.

## CI/CD Pipeline

About 28 GitHub Actions workflows live in `.github/workflows/`. They form three lanes; the
authoritative, per-job description is [Contributing → CI lanes](contributing.md#ci-lanes-what-a-green-pr-proves-and-what-it-does-not).

| Lane                    | Trigger                                                                 | Main workflows                                                                                                                                                                                                                                                                                                             |
| ----------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Per-PR (lean)**       | PR to `develop` or `main`                                               | `code-quality.yml` and `build.yml` (plus the small path-filtered `security-audit.yml`, plugin and vendored-fork checks) — jobs gated on the changed areas (#5461), Linux only: the Rust tests in 2 shards and vitest in 2 (#5465)                                                                                          |
| **Post-merge (full)**   | Push to `develop` or `main`                                             | `code-quality.yml` (incl. its Windows tests, clippy and serial live-agent jobs, #5465), `agent.yml`, `dev-build.yml` and the other push-triggered checks run the full matrix; path-filtered `develop` pushes also run `integration-fixtures.yml`, `wsl-live.yml` and `windows-ssh-host.yml`; `coverage.yml` runs on `main` |
| **Nightly / scheduled** | Schedule (crons in `scripts/internal/scheduled-lanes.mjs`) and dispatch | `scheduled-dispatch.yml` fans out `code-quality.yml` (the full Windows/macOS grade, #5469), `system-integration.yml`, `integration-fixtures.yml`, `windows-ssh-host.yml`, `wsl-live.yml`, `plugin-sandbox-nightly.yml` and more                                                                                            |
| **Release**             | Tag `v*.*.*` (`release.yml`) and manual RC dispatch                     | `release.yml`, `release-candidate.yml` and the per-platform `release-*-smoke.yml` workflows                                                                                                                                                                                                                                |

See [Releasing](contributing.md#release-process) for the full release process.

## Development Scripts

The `scripts/` directory provides cross-platform helper scripts (`.sh` + `.cmd` variants) for common tasks: setup, dev server, build, test, format, quality checks, and clean. These mirror the CI checks locally. See [scripts/README.md](../scripts/README.md) for the full list.
