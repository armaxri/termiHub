#!/usr/bin/env bash
# Build the desktop app the Python bridge system-test harness drives.
#
# This is the ONE place the system-test app's build recipe lives. The nightly
# system-integration workflow and scripts/test-system-py.sh both call it, so the
# recipe travels with the code being graded instead of being copied into the
# workflow file. That copy drifted: the scheduled nightly runs the workflow file
# on the DEFAULT branch (main) but builds develop, and main's copy still used
# the pre-SEC-005 command. It built a develop app without the test bridge, so
# every suite failed with "no app connected to the bridge" for two weeks (#3664).
#
# Usage: scripts/internal/build-system-test-app.sh [--debug | --release] [--no-bundle]
#                                                 [--print-agent-tag]
#   --debug     Debug profile (target/debug; faster build). What CI uses.
#   --release   Release profile (target/release). The default.
#   --no-bundle Build the binary only, no installer bundles (.deb, .rpm,
#               AppImage, .msi). For Linux and Windows, where the harness
#               launches target/<profile>/termihub itself; Dev Build's reusable
#               test app uses it (#7310). Not for macOS: the harness launches
#               the .app bundle there, so the flag is refused.
#   --print-agent-tag  Print the agent download tag this build would bake in,
#               then exit without building.
#
# Which remote agent the test app deploys (#7447): app/src-tauri/build.rs bakes in
#   TERMIHUB_BUILD_BRANCH, and a dev build downloads its remote agent from
#   `dev-develop-latest` only when that branch is `develop`. Any other branch
#   gets `dev-latest`, which is built from main and can be weeks old. A local
#   build used to take the branch from git, so a test app built on a feature
#   branch deployed main's stale agent. Outside CI this script therefore
#   defaults TERMIHUB_BUILD_BRANCH to `develop` when it is unset; set it to
#   override (e.g. TERMIHUB_BUILD_BRANCH=main). In CI (CI or GITHUB_ACTIONS
#   set) it is left alone, so CI keeps building with the checked-out branch.
#   The script prints the tag and writes it to
#   target/<profile>/termihub-agent-download-tag, where product-run.sh reads it
#   into the run report.
#
# What the recipe needs, and why:
#   --features test-bridge + VITE_TEST_BRIDGE=1: the WebSocket test
#       bridge and its runtime CSP relaxation are compiled out of normal builds.
#       The frontend also ignores the bridge activation signals unless it was
#       built with VITE_TEST_BRIDGE=1. The harness needs BOTH, or the app boots
#       fine and never dials the bridge. There is no --config CSP overlay
#       (#3628): the bridge adds its loopback ws:// connect-src at startup.
#   --features mock-remote-desktop: the mock graphical backend left
#       the crate's default features. The integration lane uses it to test the
#       remote-desktop layer without a real VNC/RDP server.
#   The RDP sidecar (termihub-rdp-helper, every OS, #5175): the app decodes
#       RDP in this separately built, workspace-excluded binary (debug), and
#       the RDP suites point the app at it via $TERMIHUB_RDP_HELPER. The Linux
#       xrdp suite (tests/system/tests/test_rdp.py) needs the Docker fixtures;
#       the sidecar suite (test_rdp_sidecar.py) runs everywhere against the
#       scripted server built next to it (the rdp_test_server example). On
#       Linux the sidecar links ALSA, so it is built only where
#       libasound2-dev is installed (without it the build only warns and the
#       RDP suites skip). Wherever it can be built, a failed sidecar build
#       fails this script, so the RDP suites cannot skip to a false green
#       (#4315). TERMIHUB_SKIP_RDP_HELPER=1 skips it.
#   The sidecar's SHA-256, embedded into the app: the app is built with
#       TERMIHUB_RDP_HELPER_SHA256 set to the built helper's digest (crates/core/build.rs
#       embeds it), as a release build embeds the staged externalBin's. So the
#       app's pre-spawn integrity check (#1762, #5098) is live in the test app:
#       a helper resolved without the $TERMIHUB_RDP_HELPER override must match
#       it, which the sidecar suite grades with a genuine and a tampered copy.
#   The sideloaded ConPTY host (Windows only, #4121): the inbox ConPTY strips
#       SIXEL/inline-image sequences, so the app bundles Microsoft's
#       conpty.dll + OpenConsole.exe (tauri.conpty.conf.json). tauri-build
#       copies them next to target/<profile>/termihub.exe, where portable-pty
#       looks, so the harness drives the same ConPTY host users get. Fetched at
#       the pinned version and SHA-256-verified; a failure stops the build.
set -euo pipefail

PROFILE_FLAGS=()
PROFILE=release
BUNDLE_FLAGS=()
PRINT_AGENT_TAG=0

while [ "$#" -gt 0 ]; do
    case "$1" in
    --debug) PROFILE_FLAGS=(--debug) PROFILE=debug ;;
    --release) PROFILE_FLAGS=() PROFILE=release ;;
    --print-agent-tag) PRINT_AGENT_TAG=1 ;;
    --no-bundle)
        if [ "$(uname -s)" = "Darwin" ]; then
            echo "--no-bundle is not for macOS: the harness launches the .app bundle" >&2
            exit 1
        fi
        BUNDLE_FLAGS=(--no-bundle)
        ;;
    --help | -h)
        # Print the contiguous comment header (skip the shebang, stop at the
        # first non-comment line) with the leading "# " stripped.
        awk 'NR==1{next} /^#/{sub(/^# ?/,""); print; next} {exit}' "$0"
        exit 0
        ;;
    *)
        echo "Unknown argument: $1 (see --help)" >&2
        exit 1
        ;;
    esac
    shift
done

cd "$(git rev-parse --show-toplevel)"

# --- the remote agent's download tag (#7447) ------------------------------------
# Mirrors app/src-tauri/build.rs (branch) and agent_binary::download_tag (tag).
if [ -z "${TERMIHUB_BUILD_BRANCH:-}" ] && [ -z "${CI:-}" ] && [ -z "${GITHUB_ACTIONS:-}" ]; then
    export TERMIHUB_BUILD_BRANCH=develop
fi
BUILD_BRANCH="${TERMIHUB_BUILD_BRANCH:-}"
if [ -z "$BUILD_BRANCH" ]; then
    BUILD_BRANCH="$(git branch --show-current 2>/dev/null || true)"
    BUILD_BRANCH="${BUILD_BRANCH:-unknown}"
fi
APP_VERSION="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' app/src-tauri/tauri.conf.json | head -1)"
IS_DEV=0
[ "$PROFILE" = debug ] && IS_DEV=1
case "${TERMIHUB_DEV_BUILD:-}" in 1 | true | True | TRUE) IS_DEV=1 ;; esac
case "$APP_VERSION" in *-dev) IS_DEV=1 ;; esac
if [ "$IS_DEV" -eq 0 ]; then
    AGENT_TAG="v$APP_VERSION"
elif [ "$BUILD_BRANCH" = develop ]; then
    AGENT_TAG="dev-develop-latest"
else
    AGENT_TAG="dev-latest"
fi
if [ "$PRINT_AGENT_TAG" -eq 1 ]; then
    echo "$AGENT_TAG"
    exit 0
fi
echo "test app agent download tag: $AGENT_TAG (build branch $BUILD_BRANCH;" \
    "override with TERMIHUB_BUILD_BRANCH)"

set -x
RDP_HELPER_SHA256=""
if [ "${TERMIHUB_SKIP_RDP_HELPER:-}" = "1" ]; then
    echo "TERMIHUB_SKIP_RDP_HELPER=1: RDP sidecar not built, the RDP suites will skip"
elif [ "$(uname -s)" = "Linux" ] && ! pkg-config --exists alsa 2>/dev/null; then
    echo "::warning::libasound2-dev missing: RDP sidecar not built, the RDP suites will skip"
else
    # Wherever the sidecar can be built, a failed build is a real regression,
    # not a missing dependency: fail instead of letting the RDP suites skip to
    # a false green (#4315). TERMIHUB_SKIP_RDP_HELPER=1 opts out on a host
    # that does not need the RDP suites.
    if ! ./scripts/build-rdp-sidecar.sh ||
        ! cargo build --manifest-path crates/rdp-sidecar/Cargo.toml --example rdp_test_server; then
        echo "::error::RDP sidecar build failed; set TERMIHUB_SKIP_RDP_HELPER=1 to skip it"
        exit 1
    fi
    RDP_HELPER="crates/rdp-sidecar/target/debug/termihub-rdp-helper"
    [ -f "$RDP_HELPER" ] || RDP_HELPER="$RDP_HELPER.exe"
    if command -v sha256sum >/dev/null 2>&1; then
        RDP_HELPER_SHA256="$(sha256sum "$RDP_HELPER" | cut -d' ' -f1)"
    else
        RDP_HELPER_SHA256="$(shasum -a 256 "$RDP_HELPER" | cut -d' ' -f1)"
    fi
fi
CONFIG_FLAGS=()
case "$(uname -s)" in
MINGW* | MSYS* | CYGWIN*)
    ./scripts/internal/fetch-conpty.sh
    CONFIG_FLAGS=(--config app/src-tauri/tauri.conpty.conf.json)
    ;;
esac
# An empty digest (no sidecar built) embeds none: crates/core/build.rs ignores it.
TERMIHUB_RDP_HELPER_SHA256="$RDP_HELPER_SHA256" VITE_TEST_BRIDGE=1 pnpm tauri build ${PROFILE_FLAGS[@]+"${PROFILE_FLAGS[@]}"} \
    ${BUNDLE_FLAGS[@]+"${BUNDLE_FLAGS[@]}"} ${CONFIG_FLAGS[@]+"${CONFIG_FLAGS[@]}"} --features "mock-remote-desktop test-bridge"
set +x
TAG_FILE="${CARGO_TARGET_DIR:-target}/$PROFILE/termihub-agent-download-tag"
mkdir -p "$(dirname "$TAG_FILE")"
echo "$AGENT_TAG" >"$TAG_FILE"
echo "test app agent download tag: $AGENT_TAG (recorded in $TAG_FILE)"
