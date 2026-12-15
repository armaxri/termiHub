#!/usr/bin/env bash
# Reproduce the per-PR CI gate locally with ONE command.
#
# Run from anywhere:
#   ./scripts/ci-local.sh            # full gate — the per-PR CI it can reproduce
#   ./scripts/ci-local.sh --quick    # quality-only subset (no tests/audits/builds)
#   ./scripts/ci-local.sh --help
#
# --quick runs scripts/check.sh (format/lint/clippy/fmt) + tsc + commitlint and
# skips the slow gates (cargo test, coverage, cargo audit/deny, machinery,
# plugin packaging). It mirrors the repo's long-standing "run check.sh before you
# push" guidance and is what the pre-push hook uses; run the full gate before a PR.
#
# This mirrors .github/workflows/code-quality.yml (the per-PR "Code Quality"
# workflow) job by job. It composes the existing scripts/check.sh
# (formatting/linting/clippy) and adds the steps that gate CI but check.sh does
# not cover: tsc, per-feature core builds, the ts-rs/wire-fixture staleness
# diffs, cargo-machete, the rdp-sidecar and fuzz-crate checks, bundle size,
# rustdoc, shellcheck/parity/headless, actionlint, tests, the machinery suite,
# the testid drift guard, plugin packaging, audits and commitlint.
# scripts/internal/ci-local.mjs maps every code-quality.yml job to its gates
# here (or to why it is not reproduced, e.g. the Windows-only jobs), and the
# closing summary prints that list; ci-local.test.mjs keeps the map in sync
# with the workflow (#4358).
#
# Like CI (fail-fast: false) every gate runs to completion and its own verdict
# is recorded, so one red gate never hides another — the full list is printed at
# the end. Optional external tools (cargo-audit, cargo-deny, cargo-machete, uv,
# actionlint and ShellCheck) are SKIPPED with a warning when absent rather than
# failing the run; a skipped gate means the run did not fully reproduce CI and
# the summary says so.
#
# NOTE: the integration/system E2E lanes and the per-platform test matrix are NOT
# reproduced here — they need Docker fixtures / other OSes and are release-cadence
# lanes, not the per-PR gate. See docs/testing.md.
set -uo pipefail

# Not `set -e`: gates run under `|| status=$?` so one failure never aborts the
# run (CI fail-fast: false), hence the explicit `|| exit` here.
cd "$(git rev-parse --show-toplevel)" || exit 1

MODE="full"
case "${1:-}" in
  --quick) MODE="quick" ;;
  --full | "") MODE="full" ;;
  -h | --help)
    cat <<'EOF'
Reproduce the per-PR CI gate locally (mirrors .github/workflows/code-quality.yml).

Usage:
  ./scripts/ci-local.sh            Full gate — every per-PR CI check this host can run.
  ./scripts/ci-local.sh --quick    Quality-only subset (check.sh + tsc + commitlint);
                                   skips tests, coverage, audits, and plugin packaging.
                                   This is what the pre-push git hook runs.
  ./scripts/ci-local.sh --help     Show this help.

Every gate runs to completion (CI fail-fast: false); failures are listed at the end.
Optional tools absent (cargo-audit, cargo-deny, cargo-machete, uv, shellcheck,
actionlint) are skipped with a warning. The summary lists the CI jobs that are
deliberately not reproduced (Windows-only jobs, other OS test legs).
EOF
    exit 0
    ;;
  *)
    echo "Unknown argument: $1 (use --quick, --full, or --help)" >&2
    exit 2
    ;;
esac

# Install, or reinstall when pnpm-lock.yaml changed since the last install
# (#7142): a stale node_modules after develop added a dependency used to fail
# tsc with a confusing TS2688 instead. ci-local.mjs compares the lockfile with
# the hash it stored in node_modules after the previous install.
if ! node scripts/internal/ci-local.mjs deps-check; then
  install_status=0
  pnpm install --frozen-lockfile || install_status=$?
  if [ "$install_status" -ne 0 ]; then
    echo "" >&2
    echo "ci-local: 'pnpm install --frozen-lockfile' failed (exit ${install_status}); no gate ran." >&2
    echo "  node_modules does not match pnpm-lock.yaml, so the gates would fail on a stale" >&2
    echo "  install. The pnpm error above names the cause. Usually package.json changed" >&2
    echo "  without pnpm-lock.yaml (run pnpm install and commit the lockfile), or the" >&2
    echo "  package registry is unreachable." >&2
    exit 1
  fi
  node scripts/internal/ci-local.mjs deps-record ||
    echo "ci-local: could not record the install marker; the next run reinstalls." >&2
  echo ""
fi

FAILED=0
FAILED_GATES=""
INCOMPLETE=0

# Run a gate (single command or function), record its verdict, and continue on
# failure so every gate reports its own true result (CI fail-fast: false).
run_gate() {
  local name="$1"
  shift
  echo ""
  echo "=== ${name} ==="
  local status=0
  "$@" || status=$?
  if [ "$status" -eq 0 ]; then
    echo "PASS: ${name}"
  else
    echo "FAIL: ${name} (exit ${status})"
    FAILED=1
    FAILED_GATES="${FAILED_GATES}  - ${name} (exit ${status})"$'\n'
  fi
}

skip_gate() {
  local name="$1" reason="$2"
  echo ""
  echo "=== ${name} ==="
  echo "SKIPPED: ${reason}"
  INCOMPLETE=1
}

# --- gate bodies (compound steps wrapped so run_gate sees one exit code) ------

# The root tsconfig covers only app/src/; the visual specs and harness have their
# own (#7116), checked in the same gate so the gate list stays as CI maps it.
gate_tsc() { pnpm exec tsc -p app/tsconfig.json --noEmit && pnpm run typecheck:visual; }
gate_markdownlint() { pnpm run markdownlint; }

# rust-quality: clippy termihub-core with each opt-in feature in isolation
# (#3318). The list comes from `cargo metadata` via the shared helper, exactly
# as the CI step derives it, so a new core feature is linted without an edit
# here (#4358: the old hand-kept list had fallen six features behind).
gate_core_features() {
  local features feature
  features="$(node scripts/internal/ci-local.mjs core-features)" || return 1
  cargo clippy -p termihub-core --no-default-features --all-targets -- -D warnings || return 1
  for feature in $features; do
    cargo clippy -p termihub-core --no-default-features --features "$feature" \
      --all-targets -- -D warnings || return 1
  done
}

gate_prerelease_crates() { node scripts/internal/check-prerelease-crates.mjs; }

# rust-quality: ts-rs + IPC wire-fixture staleness. Regenerating rewrites the
# files in place, so like CI this fails when they differ from the index — a
# stale binding is then left regenerated in your tree, ready to commit.
gate_tsrs_stale() {
  cargo test -p termihub --lib export_bindings &&
    cargo test -p termihub-core --lib --features ssh,docker,embedded-servers,plugin,http-monitor \
      export_bindings &&
    git diff --exit-code -- app/src/types/generated
}
gate_wire_fixtures_stale() {
  local stale
  cargo test -p termihub --lib ipc_wire_fixtures || return 1
  stale="$(git status --porcelain -- app/src/test/fixtures/wire tests/visual/harness/builtinConnectionTypes.json)"
  if [ -n "$stale" ]; then
    echo "IPC wire fixtures are stale; commit the regenerated files:"
    echo "$stale"
    return 1
  fi
}

gate_cargo_machete() { cargo machete; }

# rdp-sidecar-quality: the workspace-excluded sidecar has its own lockfile.
gate_rdp_sidecar() {
  (cd crates/rdp-sidecar && cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings &&
    cargo test --locked)
}
# The sidecar's intra-doc link gate (#5140): workspace-excluded, so `gate_rustdoc` misses it.
gate_rdp_sidecar_rustdoc() {
  (cd crates/rdp-sidecar && RUSTDOCFLAGS="-D warnings" cargo doc --locked --no-deps --document-private-items)
}
gate_rdp_sidecar_deny() { (cd crates/rdp-sidecar && cargo deny check advisories bans licenses sources); }

gate_versions() { ./scripts/release-check.sh --versions-only; }
gate_bundle_size() { pnpm build && pnpm size; }
# Rendered visual checks (#4712): headless Chromium against the IPC mock.
gate_visual_checks() { pnpm exec playwright install chromium && pnpm test:visual; }

# rustdoc: default + --all-features, then each opt-in core feature alone (#4561)
# so a link to an item gated behind another feature fails here, as in CI.
gate_rustdoc() {
  local features feature
  RUSTDOCFLAGS="-D warnings" cargo doc --no-deps -p termihub-core || return 1
  RUSTDOCFLAGS="-D warnings" cargo doc --no-deps --all-features \
    -p termihub -p termihub-core -p termihub-agent || return 1
  features="$(node scripts/internal/ci-local.mjs core-features)" || return 1
  for feature in $features; do
    RUSTDOCFLAGS="-D warnings" cargo doc --no-deps -p termihub-core --features "$feature" ||
      return 1
  done
}

# plugin-fuzz-check: the workspace-excluded fuzz crate, seeded from the
# workspace lockfile like CI (its own Cargo.lock is gitignored).
gate_plugin_fuzz() {
  cp Cargo.lock crates/plugin-runner/fuzz/Cargo.lock &&
    (cd crates/plugin-runner/fuzz && cargo fmt -- --check && cargo clippy --all-targets -- -D warnings)
}

# agent-fuzz-check: the same for the agent wire fuzz crate (#7665).
gate_agent_fuzz() {
  cp Cargo.lock crates/agent/fuzz/Cargo.lock &&
    (cd crates/agent/fuzz && cargo fmt -- --check && cargo clippy --all-targets -- -D warnings)
}

gate_shellcheck() { node scripts/internal/ci-local.mjs shellcheck; }
gate_script_parity() { ./scripts/internal/check-script-parity.sh; }
gate_script_headless() { ./scripts/internal/check-script-headless.sh; }
gate_actionlint() { actionlint; }
gate_test_inventory() { python3 scripts/internal/build-test-inventory.py --check-baseline; }
gate_testid_drift() { python3 scripts/internal/check-testid-drift.py; }

gate_rust_tests() { cargo test --workspace --all-features; }
gate_frontend_coverage() { pnpm test:coverage; }
gate_cargo_audit() { cargo audit; }
gate_cargo_deny() { cargo deny check advisories bans licenses sources; }
gate_pnpm_audit_prod() { ./scripts/internal/pnpm-audit-prod-gate.sh; }
gate_machinery() { ./tests/system/pytest.sh -m "not integration" -q; }

gate_package_plugins() {
  ./scripts/package-plugin.sh examples/plugins/solarized-night-theme --out target/plugin-dist --no-build &&
    ./scripts/package-plugin.sh examples/plugins/echo-backend --out target/plugin-dist &&
    ./scripts/package-plugin.sh examples/plugins/log-highlighter --out target/plugin-dist --no-build &&
    ./scripts/package-plugin.sh examples/plugins/clock-widget --out target/plugin-dist --no-build &&
    test -f target/plugin-dist/log-highlighter-1.0.0.termihub-plugin &&
    test -f target/plugin-dist/clock-widget-1.0.0.termihub-plugin &&
    test -f target/plugin-dist/solarized-night-1.0.0.termihub-plugin &&
    test -f target/plugin-dist/echo-backend-1.0.0.termihub-plugin
}

# commit-lint job: lint every commit on this branch since it forked develop.
gate_commitlint() {
  local base=""
  if git rev-parse --verify --quiet origin/develop >/dev/null; then
    base="$(git merge-base HEAD origin/develop 2>/dev/null || true)"
  fi
  if [ -z "$base" ] && git rev-parse --verify --quiet develop >/dev/null; then
    base="$(git merge-base HEAD develop 2>/dev/null || true)"
  fi
  if [ -z "$base" ]; then
    echo "no develop base found to lint against; linting HEAD only"
    pnpm exec commitlint --config .config/commitlint.config.js --from "HEAD~1" --to HEAD --verbose
    return
  fi
  if [ "$base" = "$(git rev-parse HEAD)" ]; then
    echo "no commits ahead of develop; nothing to lint"
    return 0
  fi
  pnpm exec commitlint --config .config/commitlint.config.js --from "$base" --to HEAD --verbose
}

# --- the gate itself ----------------------------------------------------------

echo "Reproducing the per-PR CI gate locally (mode: ${MODE})"

# check.sh covers: Prettier, markdownlint, ESLint, cargo fmt, clippy, tauri drift.
# Reused wholesale in both modes so those checks are defined in exactly one place.
run_gate "Quality checks (scripts/check.sh)" ./scripts/check.sh

# The one frontend-quality step check.sh omits.
run_gate "Frontend: TypeScript (tsc --noEmit)" gate_tsc

# commitlint (both modes): cheap and catches the header-length/case failures the
# team repeatedly hits.
run_gate "Commit messages (commitlint)" gate_commitlint

# An optional external tool: present on PATH or as a cargo subcommand.
have() { command -v "$1" >/dev/null 2>&1; }
have_cargo() { have "cargo-$1" || cargo "$1" --version >/dev/null 2>&1; }

# Full mode follows code-quality.yml job by job; scripts/internal/ci-local.mjs
# (CI_LOCAL_JOBS) maps each job to these gate titles, and ci-local.test.mjs
# fails when a job or a gate title drifts. Keep ci-local.cmd in step.
if [ "$MODE" = "full" ]; then
  # Rust Code Quality (fmt/clippy/toolchain pin ran in check.sh above).
  run_gate "Rust: pre-release crates reviewed" gate_prerelease_crates
  run_gate "Rust: core opt-in features in isolation" gate_core_features
  run_gate "Rust: ts-rs bindings not stale" gate_tsrs_stale
  run_gate "Rust: IPC wire fixtures not stale" gate_wire_fixtures_stale
  if have_cargo machete; then
    run_gate "Rust: unused dependencies (cargo-machete)" gate_cargo_machete
  else
    skip_gate "Rust: unused dependencies (cargo-machete)" \
      "cargo-machete not installed (cargo install cargo-machete)"
  fi
  run_gate "Package example plugins" gate_package_plugins

  # RDP Sidecar Quality.
  run_gate "RDP sidecar: fmt + clippy + tests" gate_rdp_sidecar
  run_gate "RDP sidecar: rustdoc (-D warnings)" gate_rdp_sidecar_rustdoc

  # Frontend Code Quality (lint/prettier/markdownlint/IPC contract in check.sh).
  run_gate "Version sources + Tauri drift" gate_versions
  run_gate "Frontend: bundle size budget" gate_bundle_size
  run_gate "Frontend: rendered visual checks" gate_visual_checks

  run_gate "Rust: rustdoc (-D warnings)" gate_rustdoc
  run_gate "Plugin IPC fuzz crate (fmt + clippy)" gate_plugin_fuzz
  run_gate "Agent wire fuzz crate (fmt + clippy)" gate_agent_fuzz

  # Shell Script Quality + Workflow Lint.
  if have shellcheck; then
    run_gate "Shell: ShellCheck" gate_shellcheck
  else
    skip_gate "Shell: ShellCheck" "shellcheck not installed (https://www.shellcheck.net/)"
  fi
  run_gate "Shell: script parity (.sh <-> .cmd)" gate_script_parity
  run_gate "Shell: headless smoke (--help paths)" gate_script_headless
  if have actionlint; then
    run_gate "Workflow lint (actionlint)" gate_actionlint
  else
    skip_gate "Workflow lint (actionlint)" "actionlint not installed (https://github.com/rhysd/actionlint)"
  fi

  # Run Tests (this host's OS only).
  run_gate "Rust workspace: cargo test" gate_rust_tests
  run_gate "Frontend: vitest + coverage floors" gate_frontend_coverage

  # System-Test Harness (machinery) + the Test-ID drift guard (Frontend Code Quality).
  if have uv; then
    run_gate "System-test harness (machinery)" gate_machinery
  else
    skip_gate "System-test harness (machinery)" "uv not installed (https://docs.astral.sh/uv/)"
  fi
  run_gate "Test inventory ratchet" gate_test_inventory
  run_gate "Test-ID drift guard" gate_testid_drift

  # security-audit.yml (runs on PRs that touch a manifest or lockfile).
  if have_cargo audit; then
    run_gate "Security: cargo audit" gate_cargo_audit
  else
    skip_gate "Security: cargo audit" "cargo-audit not installed (cargo install cargo-audit)"
  fi
  if have_cargo deny; then
    run_gate "Security: cargo deny (supply-chain)" gate_cargo_deny
    run_gate "RDP sidecar: cargo deny" gate_rdp_sidecar_deny
  else
    skip_gate "Security: cargo deny (supply-chain)" "cargo-deny not installed (cargo install cargo-deny)"
    skip_gate "RDP sidecar: cargo deny" "cargo-deny not installed (cargo install cargo-deny)"
  fi
  run_gate "Security: pnpm audit (production deps)" gate_pnpm_audit_prod
fi

echo ""
echo "======================================================================"
if [ "$FAILED" -ne 0 ]; then
  echo "SOME GATES FAILED:"
  printf "%s" "$FAILED_GATES"
  echo "Run ./scripts/format.sh to auto-fix formatting issues."
  exit 1
fi

if [ "$INCOMPLETE" -ne 0 ]; then
  echo "ALL RUN GATES PASSED — but some were SKIPPED (see above), so this run did"
  echo "not fully reproduce CI. Install the missing tools for a complete gate."
  exit 0
fi

if [ "$MODE" = "quick" ]; then
  echo "QUICK GATE PASSED. Run ./scripts/ci-local.sh (no --quick) for the full CI gate."
else
  echo "ALL REPRODUCED CI GATES PASSED. Deliberately not reproduced here:"
  node scripts/internal/ci-local.mjs not-reproduced | sed 's/^/  - /'
  echo "Nor the integration/system E2E lanes (Docker fixtures; see docs/testing.md)."
fi
