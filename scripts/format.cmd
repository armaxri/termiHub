@echo off
REM Quick pre-push formatting script.
REM Run from the repo root: scripts\format.cmd
REM Fixes all auto-fixable formatting issues across the entire codebase.
REM
REM Prettier and markdownlint run through the package scripts `format` and
REM `markdownlint:fix`, which use the same globs as the `format:check` and
REM `markdownlint` checks in scripts\check.cmd and CI (#7656).

cd /d "%~dp0\.."

if not exist node_modules (
    echo node_modules missing, running pnpm install...
    call pnpm install
    if errorlevel 1 exit /b 1
    echo.
)

echo === Prettier (same globs as format:check) ===
call pnpm run format
if errorlevel 1 exit /b 1

echo.
echo === Markdown: markdownlint ===
call pnpm run markdownlint:fix
if errorlevel 1 exit /b 1

echo.
echo === Rust workspace: cargo fmt ===
cargo fmt --all
if errorlevel 1 exit /b 1

echo.
echo === RDP sidecar (outside the workspace): cargo fmt ===
pushd crates\rdp-sidecar
cargo fmt
set FMT_ERR=%errorlevel%
popd
if not "%FMT_ERR%"=="0" exit /b 1

echo.
echo All formatting applied.
