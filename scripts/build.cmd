@echo off
REM Build the app for production (creates platform installer).
REM Windows twin of scripts/build.sh. Run from anywhere: scripts\build.cmd

cd /d "%~dp0\.."

if not exist node_modules (
    echo node_modules missing, running pnpm install...
    call pnpm install
    if errorlevel 1 exit /b 1
    echo.
)

REM The RDP sidecar (#1747) ships next to the desktop binary via Tauri
REM `externalBin` (#1754). `externalBin` is declared in a bundle-only config
REM fragment (tauri.sidecar.conf.json) rather than the base config, so per-PR
REM compile/test/clippy jobs -- which never bundle -- don't need the helper built.
REM Here we do bundle, so build+stage the host sidecar first (tauri-build rejects
REM a missing externalBin), then merge the fragment via `--config`. Same steps as
REM build.sh, so a local Windows installer bundles termihub-rdp-helper.exe too.
echo === Building RDP sidecar for bundling ===
call "%~dp0build-rdp-sidecar.cmd" --release --tauri-externalbin
if errorlevel 1 (
    echo ERROR: RDP sidecar build failed; not building the installer without it.
    exit /b 1
)

REM The plugin runner (#4182) is the second externalBin in the same fragment
REM (#4202): build and stage it too. crates\core\build.rs embeds its SHA-256, which the
REM app checks before spawning the bundled runner.
echo === Building plugin runner for bundling ===
call "%~dp0build-plugin-runner.cmd" --release --tauri-externalbin
if errorlevel 1 (
    echo ERROR: plugin runner build failed; not building the installer without it.
    exit /b 1
)

REM Third-party license notices: bundled via tauri.notices.conf.json
REM when the pinned cargo-about is installed (release.yml always generates them).
set "NOTICES_CONFIG="
where cargo-about >nul 2>nul
if errorlevel 1 (
    echo cargo-about not found: skipping bundled third-party notices
    echo   ^(install: cargo install cargo-about --locked --version 0.9.2^)
) else (
    echo === Generating third-party notices ===
    call pnpm notices:generate
    if errorlevel 1 exit /b 1
    set "NOTICES_CONFIG=--config app/src-tauri/tauri.notices.conf.json"
)

REM Sideloaded ConPTY host (#4121): bundled next to termihub.exe via
REM tauri.conpty.conf.json, because the inbox ConPTY strips inline images.
REM Fetched at the pinned version and SHA-256-verified; a mismatch or failed
REM download stops the build.
call "%~dp0internal\fetch-conpty.cmd"
if errorlevel 1 (
    echo ERROR: sideloaded ConPTY fetch failed; not building the installer without it.
    exit /b 1
)

echo Building termiHub for production...
call pnpm tauri build --config app/src-tauri/tauri.sidecar.conf.json %NOTICES_CONFIG% --config app/src-tauri/tauri.conpty.conf.json
if errorlevel 1 exit /b 1
exit /b 0
