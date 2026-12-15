#!/usr/bin/env bash
#
# Cross-platform script-parity gate (audit finding TOOL-012 / WA-CI-029).
#
# The repo ships paired entry points: a POSIX `scripts/<name>.sh` and a Windows
# `scripts/<name>.cmd` for the same task, so contributors on either OS get the
# same commands. Nothing enforced the pairing, so the two halves drifted -- a
# new `.sh` would ship with no `.cmd` counterpart (or vice-versa) and only a
# Windows (or Unix) user would discover the gap.
#
# This check fails when a tracked `scripts/**/*.sh` has no sibling `.cmd` (or a
# `.cmd` has no sibling `.sh`), minus the ALLOWLIST below of deliberately
# single-platform scripts. Add a new pair and it passes; add only one half and
# it fails until the other half (or an ALLOWLIST entry justifying the asymmetry)
# lands.
#
# Existence alone is not parity: build-agents.cmd once had both halves present
# while missing the .sh's --dev/--features/--sign-key flags and its .sha256
# sidecar (#3340). So for every pair the check ALSO compares the long options
# each half actually parses -- `--flag)` case labels / `[ "$1" = "--flag" ]`
# tests in the .sh, `"%~1"=="--flag"` tests in the .cmd -- and fails when one
# half accepts a flag the other does not. `--help` is exempt (spelled
# differently per platform). A .cmd that forwards all arguments to its .sh
# (`bash scripts/<name>.sh %*`) inherits the .sh's flags and is skipped. Known,
# tracked flag gaps live in FLAG_DRIFT_ALLOWLIST below.
#
# It is a pure filesystem/git check -- no build, no network -- and is wired into
# the `Shell Script Quality` CI job as a BLOCKING gate alongside shellcheck.
#
# Run it from anywhere:  scripts/internal/check-script-parity.sh

set -euo pipefail

# Resolve the repo root from this script's own location so it runs from any cwd.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

# Deliberately single-platform scripts, each with the reason it has no twin.
# A path here is EXEMPT from the parity requirement -- keep the list minimal and
# justified; an unjustified entry defeats the whole check.
ALLOWLIST=(
  # Per-OS system-test orchestrators. Each targets one platform's toolchain
  # (Docker/socat/serial quirks); there is intentionally no single `.sh` or
  # `.cmd` that covers all three. `test-system.cmd` is the Windows dispatcher
  # that shells out to `test-system-windows.sh` via Git Bash / WSL.
  "scripts/test-system-linux.sh"     # Linux-only orchestrator (E2E lives here, ADR-5)
  "scripts/test-system-mac.sh"       # macOS-only orchestrator (no E2E under WKWebView)
  "scripts/test-system.cmd"          # Windows dispatcher -> test-system-windows.sh
  # Unix-only internal helpers -- invoked by other Unix tooling / CI / hooks,
  # never run standalone on Windows, so a `.cmd` twin would be dead weight.
  "scripts/internal/autoformat.sh"          # Claude Code PostToolUse hook (bash)
  "scripts/internal/dev-local-env.sh"       # sourced-only shell env resolver
  "scripts/internal/pnpm-audit-prod-gate.sh" # CI-only security gate (Ubuntu runner)
  "scripts/internal/screenshot-mockup.sh"   # headless-Chrome concept renderer
  "scripts/internal/readme-screenshots.sh"  # maintainer README screenshot refresh (Playwright + Pillow, #7215)
  "scripts/internal/check-script-parity.sh"   # this parity checker (CI-only bash gate)
  "scripts/internal/check-script-headless.sh" # headless-exec checker (CI-only bash gate)
  "scripts/internal/ci-rust-tests.sh"         # CI test runner (bash on every runner, CI-013)
  "scripts/internal/fetch-github-release-asset.sh" # pinned-tool downloader for bash callers (CI + the .sh setup scripts, #5105)
  "scripts/internal/fetch-wsl-distro.sh"  # CI-only pinned WSL distro downloader (Git Bash on the wsl-live runner, #5317)
  "scripts/internal/build-system-test-app.sh" # test-app build recipe (bash on every runner; Windows via test-system-py.cmd -> Git Bash, #3664)
  "scripts/internal/build-system-test-agent.sh" # musl test agent for the Linux deployed-agent fixtures (harness/nightly, #4092)
  "scripts/internal/harness-coverage.sh"      # harness coverage env/report (nightly Linux leg, #3657)
  "scripts/internal/plugin-ipc-fuzz.sh"       # cargo-fuzz IPC run (nightly Linux leg; libFuzzer needs a Unix sanitizer runtime, #4190)
  # Agent update signing (AGT-005, #3213): OpenSSL-3 pipelines run by release CI
  # on Ubuntu, and a one-time maintainer tool (Git Bash works on Windows).
  "scripts/internal/agent-update-signing.sh"     # CI-only sign/verify/check-key helper
  "scripts/internal/setup-agent-signing-key.sh"  # one-time maintainer key setup
  # Plugin index signing (#3716): same shape -- an OpenSSL-3 sign/verify helper run
  # by the Plugin Index Signature workflow on Ubuntu, and a one-time maintainer tool.
  "scripts/internal/plugin-index-signing.sh"            # CI sign/verify/check-key helper
  "scripts/internal/setup-plugin-index-signing-key.sh"  # one-time maintainer key setup
  # First-party plugin publisher key (#3980): one-time maintainer tool around
  # OpenSSL 3 + `gh secret set`; Git Bash works on Windows, a .cmd adds nothing.
  "scripts/internal/setup-plugin-publisher-key.sh"  # one-time maintainer key setup
  # In-app updater signing key (#5758): one-time maintainer tool around the Tauri
  # CLI signer + `gh secret set`; Git Bash works on Windows, a .cmd adds nothing.
  "scripts/internal/setup-updater-signing-key.sh"  # one-time maintainer key setup
  # Its CI-only signing half (#5761): run by release.yml's sign-updater job on
  # Ubuntu (the only job holding the updater key); no Windows caller exists.
  "scripts/internal/updater-signing.sh"  # CI-only install-signer/sign helper
  # Windows-target clippy hosted on Linux/macOS (#7321): it exists because the
  # host is not Windows; on Windows the plain `cargo clippy` is the same check.
  "scripts/internal/windows-target-clippy.sh"  # cross-target clippy, non-Windows hosts
  # In-app update rehearsal (#6275, #6285): CI-only, run by update-rehearsal.yml
  # on Ubuntu (AppImage), macOS (.app) and Windows (MSI, under Git Bash; its
  # msiexec steps are update-rehearsal-msi.ps1, #6298). No .cmd caller exists.
  "scripts/internal/update-rehearsal.sh"  # CI-only throw-away-key update rehearsal
  # macOS signing identity (#5545): macOS-only by nature (security, codesign);
  # a one-time maintainer tool plus the release-CI keychain and codesign helpers.
  "scripts/internal/setup-macos-signing-identity.sh"  # one-time maintainer identity setup
  "scripts/internal/macos-signing-keychain.sh"  # temp keychain for the identity (release CI)
  "scripts/internal/macos-codesign.sh"          # sign/re-sign the .app (release CI, sidecar builds)
  "scripts/internal/macos-notarize.sh"          # Developer ID notarization (release CI, #7577)
  # Isolated macOS signing phases (#5781): run by release.yml's macOS-only
  # sign-macos-* jobs and build-app's macOS legs, plus its local macOS dry run.
  "scripts/internal/macos-release-signing.sh"       # CI-only helper/app signing phases (macOS)
  "scripts/internal/test-macos-release-signing.sh"  # macOS-only throwaway-identity dry run
  # Branch protection as code (CI-017, #3675): admin-only maintainer tool around
  # `gh api`; Git Bash works on Windows.
  "scripts/internal/apply-branch-protection.sh"  # maintainer applies .github/branch-protection.json
  # Release driver (#6274): maintainer tool around git + gh; Git Bash works on Windows.
  "scripts/internal/release-cut.sh"  # prepare / gate / watch a release cut
  "scripts/internal/release-channel.sh"  # stable/beta channel resolver (release.yml on Linux runners + release-cut.sh, #7211)
  # Native loopback sshd fixture (CI-020, TIN-007): bash on every runner; on
  # Windows it hands over to its PowerShell twin (native-sshd-fixture.ps1),
  # since Win32-OpenSSH provisioning needs PowerShell, not a .cmd.
  "scripts/internal/native-sshd-fixture.sh"   # fixture up/stop/start/down (-> .ps1 on Windows)
  "scripts/internal/run-native-sshd-suites.sh" # CI suite runner (bash on every runner)
  "scripts/internal/run-native-sshd-fish3-suite.sh" # Linux CI fish 3 login-shell leg (#5115)
  "scripts/internal/run-native-sshd-deploy-journey.sh" # agent deploy journey, bash on every runner (#5208)
  # Windows SSH-host agent lane (#3684): run by the nightly Windows leg under
  # Git Bash only (drives native-sshd-fixture.sh -> .ps1); a .cmd adds nothing.
  "scripts/internal/run-windows-ssh-host-suite.sh" # Windows CI suite runner (Git Bash)
  # Shell-integration CLI smoke (#4010): the Linux half; Windows registration
  # (HKCU Explorer keys) needs PowerShell, so its twin is a .ps1, not a .cmd.
  "scripts/internal/shell-integration-cli-smoke.sh" # Linux CI smoke (-> .ps1 on Windows)
  # Release app-lifecycle smoke (#4011): the Linux/macOS half; the Windows leg
  # drives the installed app via PowerShell, so its twin is a .ps1, not a .cmd.
  "scripts/internal/release-smoke-app-lifecycle.sh" # release CI smoke (-> .ps1 on Windows)
  # Release install-smoke extras (#4933): the bundle-icon check runs on the
  # macOS/Linux release smokes (the Windows exe icon is release-smoke-exe-icon.ps1),
  # and the Gatekeeper/quarantine check is inherently macOS-only.
  "scripts/internal/release-smoke-bundle-icon.sh" # release CI smoke, macOS/Linux (-> .ps1 on Windows)
  "scripts/internal/release-smoke-gatekeeper.sh"  # release CI smoke, macOS-only (Gatekeeper)
  # The .deb uninstall check (#6276) runs on the Linux release smokes only.
  "scripts/internal/release-smoke-deb-uninstall.sh" # release CI smoke, Linux-only (dpkg/apt)
  # Test-only signing-key guard (#4083): CI-only gate run by agent.yml on every
  # agent build (Windows leg via `shell: bash`, i.e. Git Bash) and by release.yml
  # on Ubuntu; never run by hand, so a `.cmd` twin would be dead weight.
  "scripts/internal/assert-no-test-signing-key.sh" # CI-only binary grep (bash on every runner)
  # Agent test-hook guard (#4362): CI-only gate run next to it by agent.yml and
  # release.yml; never run by hand.
  "scripts/internal/assert-no-agent-test-hooks.sh" # CI-only binary grep (bash on every runner)
  # Bundled RDP helper digest check (#4222): CI-only gate run inside the
  # re-signed macOS .app and the Linux packages (release.yml / dev-build.yml,
  # release install smokes, #4243).
  "scripts/internal/verify-rdp-helper-bundle.sh" # CI-only macOS/Linux bundle check (bash)
  "scripts/internal/verify-package-metadata.sh" # CI-only Linux package metadata check (bash, #7184)
  # Release test-bridge guard (#4122): CI-only gate run by release.yml on every
  # desktop build (Windows leg via `shell: bash`); never run by hand.
  "scripts/internal/assert-no-test-bridge.sh" # CI-only binary grep (bash on every runner)
  # Release crash-report symbol check (#4316): CI-only gate run by agent.yml on
  # Ubuntu; meaningless on Windows (MSVC keeps symbols in an unshipped .pdb).
  "scripts/internal/check-release-crash-symbols.sh" # CI-only release-probe check (bash)
  "scripts/internal/verify-plugin-runner-bundle.sh" # CI bundle check (bash on every runner; release-check.cmd inlines it)
  # Dev release publisher (#4471): CI-only `gh` helper run by dev-build.yml's
  # Ubuntu publish job; never run by hand, so a `.cmd` twin would be dead weight.
  "scripts/internal/dev-release-publish.sh" # CI-only staged dev release swap (Ubuntu)
  # Tag release draft/publish (#4361): CI-only `gh` helper run by release.yml's
  # Ubuntu create-release and publish-release jobs; never run by hand.
  "scripts/internal/release-draft.sh" # CI-only draft-then-publish tag release (Ubuntu)
  # DMG layout keeper (#4361): wraps hdiutil, which exists only on macOS; run by
  # the macOS re-sign step and the macOS install smoke.
  "scripts/internal/macos-dmg-layout.sh" # CI-only macOS DMG swap/check (hdiutil)
  # Docker Hub resilience (#4614): configures the Linux runner's Docker/Podman
  # registry mirror (writes /etc, systemctl) and retries image pulls for the
  # fixture jobs and tests/docker/polkit/run.sh; a .cmd twin has no runner to serve.
  "scripts/internal/registry-mirror.sh" # CI-only mirror config + retried pulls (bash)
)

in_allowlist() {
  local needle="$1" entry
  for entry in "${ALLOWLIST[@]}"; do
    [ "$entry" = "$needle" ] && return 0
  done
  return 1
}

missing=0
report_missing() {
  local have="$1" want="$2"
  echo "::error file=${have}::${have} has no counterpart ${want} (cross-platform parity, TOOL-012)"
  echo "  missing: ${want}"
  missing=$((missing + 1))
}

# Enumerate tracked scripts under scripts/ (any depth) by extension. `git
# ls-files -- scripts` walks the whole subtree; grep filters the extension. Only
# tracked files are considered, so a stray local script never trips the gate.
all_scripts="$(git ls-files -- scripts)"

# Every tracked shell script must have a matching .cmd (unless allowlisted).
while IFS= read -r sh; do
  [ -n "$sh" ] || continue
  in_allowlist "$sh" && continue
  cmd="${sh%.sh}.cmd"
  [ -f "$cmd" ] || report_missing "$sh" "$cmd"
done < <(printf '%s\n' "$all_scripts" | grep -E '\.sh$' || true)

# ...and vice-versa: every tracked .cmd must have a matching .sh.
while IFS= read -r cmd; do
  [ -n "$cmd" ] || continue
  in_allowlist "$cmd" && continue
  sh="${cmd%.cmd}.sh"
  [ -f "$sh" ] || report_missing "$cmd" "$sh"
done < <(printf '%s\n' "$all_scripts" | grep -E '\.cmd$' || true)

if [ "$missing" -gt 0 ]; then
  echo ""
  echo "Script parity check FAILED: ${missing} script(s) lack a cross-platform counterpart."
  echo "Add the missing .sh/.cmd, or -- if the script is genuinely single-platform --"
  echo "add it to ALLOWLIST in scripts/internal/check-script-parity.sh with a reason."
  exit 1
fi

# --- Flag parity -------------------------------------------------------------
#
# Known flag gaps, as "<script path without extension>|<flag>". Each entry must
# name the tracking issue; remove it when the gap is closed. An entry that no
# longer matches a real gap fails the check, so the list cannot rot.
# The `${arr[@]+"${arr[@]}"}` loops below keep an empty list safe under `set -u`
# on bash 3.2 (macOS /bin/bash), which treats "${empty[@]}" as unbound.
FLAG_DRIFT_ALLOWLIST=(
  # (none -- build-rdp-sidecar.cmd gained --target/--out in #3475)
)

flag_drift_allowed() {
  local needle="$1" entry
  for entry in ${FLAG_DRIFT_ALLOWLIST[@]+"${FLAG_DRIFT_ALLOWLIST[@]}"}; do
    [ "$entry" = "$needle" ] && return 0
  done
  return 1
}

# Long options a .sh parses: `case` labels such as `--dev)` or `-h | --help)`,
# plus `[ "$1" = "--x" ]` / `[[ "${1:-}" == "--x" ]]` tests. Prints one per line.
sh_flags() {
  {
    grep -E '^[[:space:]]*(-{1,2}[A-Za-z][A-Za-z0-9-]*|"")([[:space:]]*\|[[:space:]]*(-{1,2}[A-Za-z][A-Za-z0-9-]*|""))*[[:space:]]*\)' "$1" || true
    grep -E '\[\[?[^]]*=[[:space:]]*"--[A-Za-z][A-Za-z0-9-]*"' "$1" || true
  } | { grep -oE -- '--[A-Za-z][A-Za-z0-9-]*' || true; } | { grep -vx -- '--help' || true; } | sort -u
}

# Long options a .cmd parses: `if [/i] "%~1"=="--x"` style comparisons.
cmd_flags() {
  { grep -oiE '=="--[A-Za-z][A-Za-z0-9-]*"' "$1" || true; } \
    | { grep -oE -- '--[A-Za-z][A-Za-z0-9-]*' || true; } | { grep -vx -- '--help' || true; } | sort -u
}

# True if the .cmd just forwards every argument to its .sh twin.
cmd_forwards_to_sh() {
  local cmd="$1" base
  base="$(basename "${cmd%.cmd}")"
  grep -qE "${base}\.sh\"?[[:space:]]+%\*" "$cmd"
}

drift=0
stale=0
checked=0
seen_allow=" " # space-separated allowlist entries that matched a real gap
while IFS= read -r sh; do
  [ -n "$sh" ] || continue
  cmd="${sh%.sh}.cmd"
  [ -f "$cmd" ] || continue
  cmd_forwards_to_sh "$cmd" && continue
  stem="${sh%.sh}"
  checked=$((checked + 1))
  sh_set="$(sh_flags "$sh")"
  cmd_set="$(cmd_flags "$cmd")"
  # comm needs sorted input (sh_flags/cmd_flags sort); -23 = only in first.
  while IFS= read -r flag; do
    [ -n "$flag" ] || continue
    if flag_drift_allowed "${stem}|${flag}"; then
      seen_allow="${seen_allow}${stem}|${flag} "
      continue
    fi
    echo "::error file=${cmd}::${cmd} does not accept ${flag}, which ${sh} does (flag parity, #3340)"
    drift=$((drift + 1))
  done < <(comm -23 <(printf '%s\n' "$sh_set") <(printf '%s\n' "$cmd_set"))
  while IFS= read -r flag; do
    [ -n "$flag" ] || continue
    if flag_drift_allowed "${stem}|${flag}"; then
      seen_allow="${seen_allow}${stem}|${flag} "
      continue
    fi
    echo "::error file=${sh}::${sh} does not accept ${flag}, which ${cmd} does (flag parity, #3340)"
    drift=$((drift + 1))
  done < <(comm -13 <(printf '%s\n' "$sh_set") <(printf '%s\n' "$cmd_set"))
done < <(printf '%s\n' "$all_scripts" | grep -E '\.sh$' || true)

for entry in ${FLAG_DRIFT_ALLOWLIST[@]+"${FLAG_DRIFT_ALLOWLIST[@]}"}; do
  if [[ "$seen_allow" != *" ${entry} "* ]]; then
    echo "::error file=scripts/internal/check-script-parity.sh::FLAG_DRIFT_ALLOWLIST entry '${entry}' matches no real gap -- remove it"
    stale=$((stale + 1))
  fi
done

if [ $((drift + stale)) -gt 0 ]; then
  echo ""
  echo "Script parity check FAILED: ${drift} flag mismatch(es), ${stale} stale allowlist entr(y/ies)."
  echo "Implement the flag in the other half, or -- if the gap is deliberate and"
  echo "tracked -- add \"<script stem>|<flag>\" to FLAG_DRIFT_ALLOWLIST with its issue."
  exit 1
fi

echo "Script parity OK: every scripts/**/*.sh <-> .cmd pair is present"
echo "(${#ALLOWLIST[@]} documented single-platform exception(s) skipped),"
echo "and ${checked} pair(s) accept the same flags (${#FLAG_DRIFT_ALLOWLIST[@]} tracked gap(s))."
