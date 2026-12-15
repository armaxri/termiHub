#!/usr/bin/env bash
# Remove all build artifacts and caches for a fresh start.
# Run from anywhere: ./scripts/clean.sh
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

# Clean one Cargo target directory. A target/ that is a symlink (e.g. onto a
# separate build volume) keeps its link: only the contents behind it go, so
# the next build lands in the same place. `cargo clean` would delete the link
# itself and the next build would silently land in the checkout instead.
clean_cargo_target() {
    local manifest="$1" target="$2"
    if [ -L "$target" ]; then
        echo "$target is a symlink: emptying it, keeping the link"
        find "$target/" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
    else
        cargo clean --manifest-path "$manifest"
    fi
}

echo "=== Cleaning frontend ==="
rm -rf node_modules dist

echo "=== Cleaning Rust workspace ==="
clean_cargo_target Cargo.toml target

# The sidecar is outside the workspace and has its own target directory.
echo "=== Cleaning RDP sidecar ==="
clean_cargo_target crates/rdp-sidecar/Cargo.toml crates/rdp-sidecar/target

echo ""
echo "All build artifacts removed. Run ./scripts/setup.sh to reinstall."
