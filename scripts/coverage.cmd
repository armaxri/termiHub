@echo off
setlocal enabledelayedexpansion
REM Unified whole-app coverage — frontend (vitest/v8) + Rust (cargo-llvm-cov).
REM
REM Produces ONE repo-wide coverage number spanning the React/TypeScript
REM frontend and the Rust backend/agent/core crates, plus a merged lcov file.
REM Flagship tooling: a full-coverage (frontend + backend, unified) picture.
REM It gives one unified number, includes .tsx files (the glob lives in
REM app/vitest.config.ts) and covers Rust via llvm-cov.
REM
REM Run from the repo root: scripts\coverage.cmd  [--dry-run] [--update-baseline]
REM                         [--no-ratchet] [--split]
REM
REM --split runs the workspace Rust tests in the per-PR legs' partition
REM (scripts/internal/ci-rust-tests.sh bulk, heavy, serial under
REM CI_RUST_TESTS_COVERAGE=1) instead of one llvm-cov pass, as coverage.sh does
REM (#5160). That runner is bash on every OS, so this needs Git Bash on PATH.
REM
REM BLOCKING RATCHET (#3740): after reporting, the per-component unit line
REM coverage (incl. plugin-runner, plugin-api and rdp-sidecar, #4341) is graded against the committed per-platform baseline in
REM scripts\internal\coverage-baseline.json (scripts\internal\coverage-ratchet.mjs); a
REM drop beyond the tolerance fails the script. --update-baseline instead raises
REM this platform's baseline to the measured values (never lowers). Mirrors
REM coverage.sh.
REM
REM Nightly integration coverage (#3656): when TERMIHUB_INTEGRATION_LCOV
REM names an lcov from the nightly integration-fixtures lane, it is merged into
REM the unified report per source file (lcov-merge.mjs); TERMIHUB_INTEGRATION_STALE
REM optionally lists files changed since that nightly commit (skipped). Unset
REM locally, so the report stays unit-only.
REM TERMIHUB_HARNESS_LCOV / TERMIHUB_HARNESS_STALE do the same for the nightly
REM bridge harness lane (#3657), merged after it with its own gap-report section.

cd /d "%~dp0\.."

set DRY_RUN=0
set UPDATE_BASELINE=0
set NO_RATCHET=0
set SPLIT=0
:parse_args
if "%~1"=="" goto args_done
if "%~1"=="--dry-run" (
    set DRY_RUN=1
) else if "%~1"=="--update-baseline" (
    set UPDATE_BASELINE=1
) else if "%~1"=="--no-ratchet" (
    set NO_RATCHET=1
) else if "%~1"=="--split" (
    set SPLIT=1
) else (
    echo unknown argument: %~1 1>&2
    exit /b 2
)
shift
goto parse_args
:args_done

set OUT_DIR=coverage-unified
set FRONTEND_LCOV=coverage\lcov.info
set RUST_LCOV=%OUT_DIR%\rust.lcov
set SIDECAR_RAW_LCOV=%OUT_DIR%\rdp-sidecar.raw.lcov
set SIDECAR_LCOV=%OUT_DIR%\rdp-sidecar.lcov
set UNIT_LCOV=%OUT_DIR%\unit.lcov
set MERGED_LCOV=%OUT_DIR%\merged.lcov
set SUMMARY_FILE=%OUT_DIR%\summary.txt
set GAP_REPORT=%OUT_DIR%\integration-gap.md
set RATCHET_REPORT=%OUT_DIR%\ratchet.md

if not exist "%OUT_DIR%" mkdir "%OUT_DIR%"

echo === Frontend coverage (vitest v8 -^> lcov) ===
if "%DRY_RUN%"=="1" (
    echo   [dry-run] skipping: pnpm test:coverage
) else (
    call pnpm test:coverage
    if errorlevel 1 exit /b 1
)

echo === Rust coverage (cargo llvm-cov -^> lcov) ===
if "%DRY_RUN%"=="1" (
    echo   [dry-run] skipping: cargo llvm-cov --workspace --all-features --no-report
    if "%SPLIT%"=="1" echo   [dry-run] --split: bulk, heavy, serial via scripts/internal/ci-rust-tests.sh
) else (
    REM Core's out-of-process plugin suites spawn the runner llvm-cov builds and
    REM scans, not a private build of their own, so the runner lines they drive
    REM count toward plugin-runner coverage (#4693).
    set "TERMIHUB_PLUGIN_RUNNER="
    for /f "usebackq delims=" %%P in (`node scripts\internal\llvm-cov-runner-path.mjs`) do set "TERMIHUB_PLUGIN_RUNNER=%%P"
    if not defined TERMIHUB_PLUGIN_RUNNER exit /b 1
    echo   plugin runner: !TERMIHUB_PLUGIN_RUNNER!
    REM Tests and report are split so the report step survives an intermittent
    REM truncated .profraw (see scripts\internal\llvm-cov-report.mjs).
    if "!SPLIT!"=="1" (
        REM One partition, three instrumented phases whose profiles add up; the
        REM clean drops profiles a previous run left (--no-report never cleans).
        cargo llvm-cov clean --workspace
        if errorlevel 1 exit /b 1
        set CI_RUST_TESTS_COVERAGE=1
        set CI_RUST_TESTS_SPLIT_SERIAL=1
        for %%S in (bulk heavy serial) do (
            bash scripts/internal/ci-rust-tests.sh %%S --workspace
            if errorlevel 1 exit /b 1
        )
        set "CI_RUST_TESTS_COVERAGE="
        set "CI_RUST_TESTS_SPLIT_SERIAL="
    ) else (
        cargo llvm-cov --workspace --all-features --no-report
        if errorlevel 1 exit /b 1
    )
    set "TERMIHUB_PLUGIN_RUNNER="
    node scripts\internal\llvm-cov-report.mjs "%RUST_LCOV%"
    if errorlevel 1 exit /b 1
)

REM RDP sidecar coverage (#4341): workspace-excluded (own lockfile),
REM so a second pass measures it; the filter keeps only its own sources (the
REM pass also reports core and the vendored IronRDP forks). Mirrors coverage.sh.
echo === RDP sidecar coverage (cargo llvm-cov --manifest-path crates/rdp-sidecar) ===
if "%DRY_RUN%"=="1" (
    echo   [dry-run] skipping: cargo llvm-cov --manifest-path crates/rdp-sidecar/Cargo.toml --no-report
) else (
    cargo llvm-cov --manifest-path crates\rdp-sidecar\Cargo.toml --locked --no-report
    if errorlevel 1 exit /b 1
    node scripts\internal\llvm-cov-report.mjs "%SIDECAR_RAW_LCOV%" 4 -- --manifest-path crates\rdp-sidecar\Cargo.toml
    if errorlevel 1 exit /b 1
    node scripts\internal\lcov-filter.mjs --in "%SIDECAR_RAW_LCOV%" --out "%SIDECAR_LCOV%" --root "%CD%" --keep crates/rdp-sidecar/ --drop crates/rdp-sidecar/vendor/
    if errorlevel 1 exit /b 1
)

echo === Merging lcov + computing unified number ===
break > "%UNIT_LCOV%"
set FRONTEND_PRESENT=0
set RUST_PRESENT=0
set SIDECAR_PRESENT=0
set INTEGRATION_PRESENT=0
set HARNESS_PRESENT=0
if exist "%FRONTEND_LCOV%" (
    type "%FRONTEND_LCOV%" >> "%UNIT_LCOV%"
    set FRONTEND_PRESENT=1
) else (
    echo   note: no frontend lcov at %FRONTEND_LCOV%
)
if exist "%RUST_LCOV%" (
    type "%RUST_LCOV%" >> "%UNIT_LCOV%"
    set RUST_PRESENT=1
) else (
    echo   note: no Rust lcov at %RUST_LCOV%
)
if exist "%SIDECAR_LCOV%" (
    type "%SIDECAR_LCOV%" >> "%UNIT_LCOV%"
    set SIDECAR_PRESENT=1
) else (
    echo   note: no RDP sidecar lcov at %SIDECAR_LCOV%
)

for %%A in ("%UNIT_LCOV%") do set UNIT_SIZE=%%~zA
if "%UNIT_SIZE%"=="0" (
    echo   no coverage data to summarize ^(every unit lcov file missing^).
    if "%DRY_RUN%"=="1" (
        echo   [dry-run] nothing to summarize — that is expected without a prior run.
        exit /b 0
    )
    exit /b 1
)

REM The integration lcovs share files with the unit report, so each is merged
REM per file (hits summed, unit report owns the denominator, stale files
REM skipped), one after the other onto the merged tracefile.
if exist "%GAP_REPORT%" del "%GAP_REPORT%"
if exist "%RATCHET_REPORT%" del "%RATCHET_REPORT%"
copy /y "%UNIT_LCOV%" "%MERGED_LCOV%" >nul
set INTEGRATION_SIZE=0
if defined TERMIHUB_INTEGRATION_LCOV if exist "%TERMIHUB_INTEGRATION_LCOV%" (
    for %%A in ("%TERMIHUB_INTEGRATION_LCOV%") do set INTEGRATION_SIZE=%%~zA
)
set HARNESS_SIZE=0
if defined TERMIHUB_HARNESS_LCOV if exist "%TERMIHUB_HARNESS_LCOV%" (
    for %%A in ("%TERMIHUB_HARNESS_LCOV%") do set HARNESS_SIZE=%%~zA
)
if not "%INTEGRATION_SIZE%%HARNESS_SIZE%"=="00" (
    echo --- unit tests only ---
    node scripts\internal\lcov-summary.mjs "%UNIT_LCOV%"
)
if not "%INTEGRATION_SIZE%"=="0" (
    echo --- + nightly integration lane ^(%TERMIHUB_INTEGRATION_LCOV%^) ---
    node scripts\internal\lcov-merge.mjs --base "%MERGED_LCOV%" --overlay "%TERMIHUB_INTEGRATION_LCOV%" --skip-list "%TERMIHUB_INTEGRATION_STALE%" --root "%CD%" --out "%MERGED_LCOV%" --report "%GAP_REPORT%"
    if errorlevel 1 exit /b 1
    set INTEGRATION_PRESENT=1
) else (
    if defined TERMIHUB_INTEGRATION_LCOV echo   note: no integration lcov at %TERMIHUB_INTEGRATION_LCOV%
)
if not "%HARNESS_SIZE%"=="0" (
    echo --- + nightly bridge harness lane ^(%TERMIHUB_HARNESS_LCOV%^) ---
    node scripts\internal\lcov-merge.mjs --base "%MERGED_LCOV%" --overlay "%TERMIHUB_HARNESS_LCOV%" --skip-list "%TERMIHUB_HARNESS_STALE%" --root "%CD%" --out "%MERGED_LCOV%" --report "%GAP_REPORT%" --append --title "Integration coverage (nightly bridge harness lane)"
    if errorlevel 1 exit /b 1
    set HARNESS_PRESENT=1
) else (
    if defined TERMIHUB_HARNESS_LCOV echo   note: no harness lcov at %TERMIHUB_HARNESS_LCOV%
)

REM Sum LF/LH, FNF/FNH, BRF/BRH across the merged tracefile via the shared Node
REM summarizer (Node is already a repo dependency) — identical to coverage.sh.
node scripts\internal\lcov-summary.mjs "%MERGED_LCOV%" > "%SUMMARY_FILE%"
if errorlevel 1 exit /b 1
type "%SUMMARY_FILE%"

echo.
echo Sources merged: frontend=%FRONTEND_PRESENT% rust=%RUST_PRESENT% rdp-sidecar=%SIDECAR_PRESENT% integration=%INTEGRATION_PRESENT% harness=%HARNESS_PRESENT%
echo Merged lcov:    %MERGED_LCOV%
echo Summary:        %SUMMARY_FILE%
if "%INTEGRATION_PRESENT%%HARNESS_PRESENT%" neq "00" echo Gap report:     %GAP_REPORT%
echo HTML reports:   coverage\ (frontend) — run 'cargo llvm-cov --html' for Rust HTML

REM Ratchet: fail on a coverage decrease against the committed baseline, or
REM (with --update-baseline) raise the baseline to the measured values.
echo.
echo === Coverage ratchet (scripts\internal\coverage-baseline.json) ===
if "%NO_RATCHET%"=="1" (
    echo Skipped ^(--no-ratchet^). Run: node scripts\internal\coverage-ratchet.mjs --check
) else if "%UPDATE_BASELINE%"=="1" (
    node scripts\internal\coverage-ratchet.mjs --update
) else (
    node scripts\internal\coverage-ratchet.mjs --check --report "%RATCHET_REPORT%"
)
if errorlevel 1 exit /b 1
endlocal
