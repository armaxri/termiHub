#!/usr/bin/env bash
# Quick pre-push quality check script.
# Run from the repo root: ./scripts/check.sh
# Mirrors the CI Code Quality checks locally without modifying files.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

if [ ! -d node_modules ]; then
    echo "node_modules missing, running pnpm install..."
    pnpm install
    echo ""
fi

FAILED=0

echo "=== Frontend: Prettier ==="
if pnpm run format:check; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== Markdown: markdownlint ==="
if pnpm run markdownlint; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== Frontend: ESLint ==="
if pnpm run lint; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== Rust workspace: cargo fmt ==="
if cargo fmt --all -- --check; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== Rust workspace: clippy ==="
if cargo clippy --workspace --all-targets --all-features -- -D warnings; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== Tauri npm/crate version drift ==="
# Drift here aborts 'pnpm tauri build' before it starts (issue #1014).
if node scripts/internal/check-tauri-version-drift.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== App icons match app/public/termihub.svg ==="
# Every file in app/src-tauri/icons/ is generated from the master SVG (#7576).
if node scripts/internal/generate-app-icons.mjs --check; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== Rust toolchain pin / rust-version consistency ==="
# .github/rust-version vs workspace + rdp-sidecar rust-version.
if node scripts/internal/check-rust-version.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== First-party crate policy (release profile + no-panic lints) ==="
# rdp-sidecar release overflow-checks/strip mirror the root; every crate root
# denies unwrap/expect/panic (#4343).
if node scripts/internal/check-crate-policy.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== pnpm overrides documented and live ==="
# Every pnpm.overrides entry has a row in docs/supply-chain.md; none dead.
if node scripts/internal/check-pnpm-overrides.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== IPC invoke argument contract ==="
# invoke() arg keys vs #[tauri::command] param names (#3488), and no orphan
# registered commands without a production caller (#4344).
if node scripts/internal/check-invoke-contract.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== Typed IPC command map ==="
# app/src/types/commands.generated.ts follows every production invoke() call, so the
# tests' typed fake backend breaks when a command is renamed or retyped (#6151).
if node scripts/internal/gen-command-types.mjs --check; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== uv version pin consistency ==="
# .github/uv-version is the only uv pin; no direct astral-sh/setup-uv.
if node scripts/internal/check-uv-version.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== System-test harness: undefined names (ruff) ==="
# Pyflakes checks over tests/system with the ruff pinned in its uv.lock (#7396).
if command -v uv >/dev/null 2>&1; then
    if (cd tests/system && uv run --frozen --only-group lint ruff check --no-cache); then
        echo "PASS"
    else
        FAILED=1
    fi
else
    echo "SKIP: uv not installed (https://docs.astral.sh/uv/); CI runs this check"
fi

echo ""
echo "=== cross-rs pin consistency ==="
# .github/cross-version is the only cross-rs pin; CI installs via setup-cross (#4360).
if node scripts/internal/check-cross-version.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== cargo tool pin consistency ==="
# Every taiki-e/install-action tool pinned to its version in .github/cargo-tools.json (#4406).
if node scripts/internal/check-cargo-tool-pins.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== GitHub Actions pin consistency ==="
# Every third-party action pinned to ONE full commit SHA with a version comment (#4360).
if node scripts/internal/check-action-pins.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== GitHub Actions cache save gates ==="
# Every cache save in CI is gated to develop/main (#5328, #3328 reader/writer split).
if node scripts/internal/check-cache-save-gates.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== apt download retries ==="
# Every apt-get update/install in CI, Dockerfiles and scripts retries downloads (#5152).
if node scripts/internal/check-apt-retries.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== Doc code-reference drift ==="
# Symbol-based `file` -> `Symbol` references in reference docs resolve (#4369).
if node scripts/internal/check-doc-symbols.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== User docs / app parity ==="
# docs/user-guide.md's Activity Bar views and shortcut table and docs/ssh.md's auth methods
# match the code (#4924).
if node scripts/internal/check-readme-parity.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== Privacy notice ==="
# docs/privacy.md links resolve; the notice names every app endpoint (#5759).
if node scripts/internal/check-privacy-notice.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== Path references (workflow path filters, Markdown links) ==="
# Every workflow paths/paths-ignore pattern and ci-changes.mjs rule matches a
# tracked file, and every relative Markdown link resolves (#7645).
if node scripts/internal/check-path-refs.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== ADR-14 projection region list ==="
# Every registered projection region is named in ADR-14's status paragraph (#4586).
if node scripts/internal/check-adr14-regions.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== No cfg!(test) in non-test Rust code ==="
# The tested binary must be the shipped one: inject a flag/trait instead (#5163).
if node scripts/internal/check-no-cfg-test.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== User-facing Rust strings quote names with curly quotes ==="
# Names in backend messages use quote_name(): “name”, not 'name' (#8484).
if node scripts/internal/check-rust-curly-quotes.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== Every real-shell test runs in a scratch HOME ==="
# Tests must never read dotfiles or write shell history (#6759).
if node scripts/internal/check-shell-test-isolation.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
echo "=== Every #[ignore] is bound to a lane, manual id or issue ==="
# An ignored test must name what runs it; see docs/testing/rust.md (#5177).
if node scripts/internal/check-ignored-tests.mjs; then
    echo "PASS"
else
    FAILED=1
fi

echo ""
if [ "$FAILED" -ne 0 ]; then
    echo "SOME CHECKS FAILED. Run ./scripts/format.sh to auto-fix formatting."
    exit 1
else
    echo "ALL CHECKS PASSED."
fi
