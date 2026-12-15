#!/usr/bin/env bash
# Quick pre-push formatting script.
# Run from the repo root: ./scripts/format.sh
# Fixes all auto-fixable formatting issues across the entire codebase.
#
# Prettier and markdownlint run through the package scripts `format` and
# `markdownlint:fix`, which use the same globs as the `format:check` and
# `markdownlint` checks in ./scripts/check.sh and CI (#7656).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

if [ ! -d node_modules ]; then
    echo "node_modules missing, running pnpm install..."
    pnpm install
    echo ""
fi

echo "=== Prettier (same globs as format:check) ==="
pnpm run format

echo ""
echo "=== Markdown: markdownlint ==="
pnpm run markdownlint:fix

echo ""
echo "=== Rust workspace: cargo fmt ==="
cargo fmt --all

echo ""
echo "=== RDP sidecar (outside the workspace): cargo fmt ==="
(cd crates/rdp-sidecar && cargo fmt)

echo ""
echo "All formatting applied."
