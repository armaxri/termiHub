#!/usr/bin/env bash
#
# Clippy for the Windows target, hosted on Linux or macOS (#7321).
#
# No Windows runner is on the PR lane (#5465), so the code behind `cfg(windows)`
# (359 sites in 113 files at the 2026-12 audit) was first compiled after the
# merge. A function that is dead code on Windows only kept develop red for five
# runs and hid the other Windows results behind it. This compiles and lints
# termihub-core and termihub-agent for a Windows target without a Windows
# machine, in Rust Code Quality on every Rust PR.
#
# Target: x86_64-pc-windows-gnu, with the distribution's mingw-w64 gcc for the C
# dependencies (aws-lc-sys, ring). Not x86_64-pc-windows-msvc: that needs the
# MSVC CRT and Windows SDK headers (cargo-xwin downloads them, about 700 MB,
# under Microsoft's licence terms), and aws-lc-sys did not build against them
# from a non-Windows host. `cfg(windows)` and `cfg(target_os = "windows")` are
# the same on both targets; only the few `target_env = "msvc"` items are not
# seen here, and Rust Code Quality (Windows) still lints those after the merge.
#
# The desktop crate (src-tauri) is left out: its build needs WebView2 and a
# Windows resource compiler. It, too, is linted on Windows after the merge.
#
# Needs:
#   rustup target add x86_64-pc-windows-gnu
#   Ubuntu: sudo apt-get install -y gcc-mingw-w64-x86-64     macOS: brew install mingw-w64
#   (or CC_x86_64_pc_windows_gnu set to another compiler that targets mingw)
#
# Usage: scripts/internal/windows-target-clippy.sh [--print]
#   --print   print the cargo command and exit (no toolchain needed)
# Exit status: cargo's; 3 when the target or the cross compiler is missing.

set -euo pipefail

TARGET="x86_64-pc-windows-gnu"
CROSS_CC="x86_64-w64-mingw32-gcc"
CMD=(cargo clippy --locked --target "$TARGET" -p termihub-core -p termihub-agent
    --all-targets --all-features -- -D warnings)

if [ "${1:-}" = "--print" ]; then
    echo "${CMD[*]}"
    exit 0
fi
if [ "$#" -gt 0 ]; then
    echo "usage: $0 [--print]" >&2
    exit 2
fi

missing=()
if ! rustup target list --installed 2>/dev/null | grep -qx "$TARGET"; then
    missing+=("the Rust target (rustup target add $TARGET)")
fi
# cc-rs reads CC_x86_64_pc_windows_gnu: any compiler that targets mingw works
# (e.g. a clang wrapper with --target=x86_64-w64-mingw32 and the mingw headers).
CROSS_CC="${CC_x86_64_pc_windows_gnu:-$CROSS_CC}"
if ! "$CROSS_CC" --version >/dev/null 2>&1; then
    missing+=("$CROSS_CC (Ubuntu: apt-get install gcc-mingw-w64-x86-64; macOS: brew install mingw-w64)")
fi
if [ "${#missing[@]}" -gt 0 ]; then
    echo "windows-target-clippy: missing ${missing[*]}" >&2
    exit 3
fi

cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
echo "+ ${CMD[*]}"
exec "${CMD[@]}"
