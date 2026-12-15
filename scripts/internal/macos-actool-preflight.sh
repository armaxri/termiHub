#!/usr/bin/env bash
# Compile the layered macOS icon (app/src-tauri/icons/icon.icon, #7576) with actool
# before `tauri build`, so a broken toolchain or icon fails with actool's own
# message instead of the bundler's bare "failed to run actool" (#7609).
#
# The arguments match tauri-bundler's create_assets_car_file
# (crates/tauri-bundler/src/bundle/macos/icon.rs). actool runs with stdin from
# /dev/null: with a closed stdin, Xcode 26/27's actool and its ibtoold daemon
# fail to compile a .icon. That was the #7609 failure (tauri-apps/tauri#16538,
# fixed in @tauri-apps/cli 2.12.6).
#
# Usage: scripts/internal/macos-actool-preflight.sh [path/to/icon.icon]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ICON="${1:-$ROOT/app/src-tauri/icons/icon.icon}"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "macos-actool-preflight: macOS only, skipping" >&2
  exit 0
fi
if [ ! -d "$ICON" ]; then
  echo "macos-actool-preflight: $ICON is not a directory" >&2
  exit 1
fi

# The Node CLI before 2.12.6 runs actool with stdin closed, which fails the
# bundle however healthy actool is here, so refuse an older one up front.
cli="$(cd "$ROOT" && node -p "require('@tauri-apps/cli/package.json').version")"
echo "@tauri-apps/cli: $cli"
if [ "$(printf '%s\n' 2.12.6 "$cli" | sort -V | head -n 1)" != "2.12.6" ]; then
  echo "::error::@tauri-apps/cli $cli runs actool with stdin closed; 2.12.6 or later is required (#7609)"
  exit 1
fi

echo "Developer dir: $(xcode-select -p)"
xcodebuild -version
xcrun actool --version --output-format human-readable-text </dev/null

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp -R "$ICON" "$work/Icon.icon"
mkdir -p "$work/out"

status=0
xcrun actool "$work/Icon.icon" --compile "$work/out" \
  --output-format human-readable-text --notices --warnings \
  --output-partial-info-plist "$work/out/assetcatalog_generated_info.plist" \
  --app-icon Icon --include-all-app-icons --accent-color AccentColor \
  --enable-on-demand-resources NO --development-region en \
  --target-device mac --minimum-deployment-target 26.0 --platform macosx \
  </dev/null || status=$?

if [ "$status" -ne 0 ] || [ ! -s "$work/out/Assets.car" ]; then
  echo "::error::actool could not compile $ICON (exit $status); see its output above"
  exit 1
fi
echo "actool compiled $ICON into Assets.car ($(wc -c <"$work/out/Assets.car" | tr -d ' ') bytes)"
