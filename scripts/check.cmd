@echo off
REM Quick pre-push quality check script.
REM Run from the repo root: scripts\check.cmd
REM Mirrors the CI Code Quality checks locally without modifying files.

cd /d "%~dp0\.."

if not exist node_modules (
    echo node_modules missing, running pnpm install...
    call pnpm install
    if errorlevel 1 exit /b 1
    echo.
)

set FAILED=0

echo === Frontend: Prettier ===
call pnpm run format:check
if errorlevel 1 set FAILED=1

echo.
echo === Frontend: ESLint ===
call pnpm run lint
if errorlevel 1 set FAILED=1

echo.
echo === Rust workspace: cargo fmt ===
cargo fmt --all -- --check
if errorlevel 1 set FAILED=1

echo.
echo === Rust workspace: clippy ===
cargo clippy --workspace --all-targets --all-features -- -D warnings
if errorlevel 1 set FAILED=1

echo.
echo === Tauri npm/crate version drift ===
REM Drift here aborts 'pnpm tauri build' before it starts (issue #1014).
node scripts\internal\check-tauri-version-drift.mjs
if errorlevel 1 set FAILED=1

echo.
echo === App icons match app/public/termihub.svg ===
REM Every file in app/src-tauri/icons/ is generated from the master SVG (#7576).
node scripts\internal\generate-app-icons.mjs --check
if errorlevel 1 set FAILED=1

echo.
echo === Rust toolchain pin / rust-version consistency ===
REM .github/rust-version vs workspace + rdp-sidecar rust-version.
node scripts\internal\check-rust-version.mjs
if errorlevel 1 set FAILED=1

echo.
echo === First-party crate policy (release profile + no-panic lints) ===
REM rdp-sidecar release overflow-checks/strip mirror the root; every crate root
REM denies unwrap/expect/panic (#4343).
node scripts\internal\check-crate-policy.mjs
if errorlevel 1 set FAILED=1

echo.
echo === pnpm overrides documented and live ===
REM Every pnpm.overrides entry has a row in docs/supply-chain.md; none dead.
node scripts\internal\check-pnpm-overrides.mjs
if errorlevel 1 set FAILED=1

echo.
echo === IPC invoke argument contract ===
REM invoke() arg keys vs #[tauri::command] param names (#3488), and no orphan
REM registered commands without a production caller (#4344).
node scripts\internal\check-invoke-contract.mjs
if errorlevel 1 set FAILED=1

echo.
echo === uv version pin consistency ===
REM .github/uv-version is the only uv pin; no direct astral-sh/setup-uv.
node scripts\internal\check-uv-version.mjs
if errorlevel 1 set FAILED=1

echo.
echo === System-test harness: undefined names (ruff) ===
REM Pyflakes checks over tests/system with the ruff pinned in its uv.lock (#7396).
where uv >nul 2>nul
if errorlevel 1 (
    echo SKIP: uv not installed ^(https://docs.astral.sh/uv/^); CI runs this check
) else (
    pushd tests\system
    uv run --frozen --only-group lint ruff check --no-cache
    if errorlevel 1 set FAILED=1
    popd
)

echo.
echo === cross-rs pin consistency ===
REM .github/cross-version is the only cross-rs pin; CI installs via setup-cross (#4360).
node scripts\internal\check-cross-version.mjs
if errorlevel 1 set FAILED=1

echo.
echo === cargo tool pin consistency ===
REM Every taiki-e/install-action tool pinned to its version in .github/cargo-tools.json (#4406).
node scripts\internal\check-cargo-tool-pins.mjs
if errorlevel 1 set FAILED=1

echo.
echo === GitHub Actions pin consistency ===
REM Every third-party action pinned to ONE full commit SHA with a version comment (#4360).
node scripts\internal\check-action-pins.mjs
if errorlevel 1 set FAILED=1

echo.
echo === GitHub Actions cache save gates ===
REM Every cache save in CI is gated to develop/main (#5328, #3328 reader/writer split).
node scripts\internal\check-cache-save-gates.mjs
if errorlevel 1 set FAILED=1

echo.
echo === apt download retries ===
REM Every apt-get update/install in CI, Dockerfiles and scripts retries downloads (#5152).
node scripts\internal\check-apt-retries.mjs
if errorlevel 1 set FAILED=1

echo.
echo === Doc code-reference drift ===
REM Symbol-based file-to-symbol references in reference docs resolve (#4369).
node scripts\internal\check-doc-symbols.mjs
if errorlevel 1 set FAILED=1

echo.
echo === User docs / app parity ===
REM docs\user-guide.md and docs\ssh.md match the Activity Bar, SSH auth methods and shortcuts (#4924).
node scripts\internal\check-readme-parity.mjs
if errorlevel 1 set FAILED=1

echo.
echo === Privacy notice ===
REM docs\privacy.md links resolve; the notice names every app endpoint (#5759).
node scripts\internal\check-privacy-notice.mjs
if errorlevel 1 set FAILED=1

echo.
echo === Path references (workflow path filters, Markdown links) ===
REM Workflow paths filters and ci-changes.mjs rules match a tracked file; relative Markdown links resolve (#7645).
node scripts\internal\check-path-refs.mjs
if errorlevel 1 set FAILED=1

echo.
echo === ADR-14 projection region list ===
REM Every registered projection region is named in ADR-14's status paragraph (#4586).
node scripts\internal\check-adr14-regions.mjs
if errorlevel 1 set FAILED=1

echo.
echo === No cfg!(test) in non-test Rust code ===
REM The tested binary must be the shipped one: inject a flag/trait instead (#5163).
node scripts\internal\check-no-cfg-test.mjs
if errorlevel 1 set FAILED=1

echo.
echo === User-facing Rust strings quote names with curly quotes ===
REM Names in backend messages use quote_name() curly quotes, not straight ones (#8484).
node scripts\internal\check-rust-curly-quotes.mjs
if errorlevel 1 set FAILED=1

echo.
echo === Every real-shell test runs in a scratch HOME ===
REM Tests must never read dotfiles or write shell history (#6759).
node scripts\internal\check-shell-test-isolation.mjs
if errorlevel 1 set FAILED=1

echo.
echo === Every #[ignore] is bound to a lane, manual id or issue ===
REM An ignored test must name what runs it; see docs/testing/rust.md (#5177).
node scripts\internal\check-ignored-tests.mjs
if errorlevel 1 set FAILED=1

echo.
if %FAILED%==1 (
    echo SOME CHECKS FAILED. Run scripts\format.cmd to auto-fix formatting.
    exit /b 1
) else (
    echo ALL CHECKS PASSED.
)
