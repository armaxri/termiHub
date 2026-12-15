@echo off
REM Remove all build artifacts and caches for a fresh start.
REM Run from the repo root: scripts\clean.cmd

cd /d "%~dp0\.."

echo === Cleaning frontend ===
if exist node_modules rmdir /s /q node_modules
if exist dist rmdir /s /q dist

echo === Cleaning Rust workspace ===
call :clean_cargo_target Cargo.toml target
if errorlevel 1 exit /b 1

REM The sidecar is outside the workspace and has its own target directory.
echo === Cleaning RDP sidecar ===
call :clean_cargo_target crates\rdp-sidecar\Cargo.toml crates\rdp-sidecar\target
if errorlevel 1 exit /b 1

echo.
echo All build artifacts removed. Run scripts\setup.cmd to reinstall.
exit /b 0

REM Clean one Cargo target directory (%1 = manifest, %2 = target dir). A target
REM that is a symlink or junction (e.g. onto a separate build volume) keeps its
REM link: only the contents behind it go. `cargo clean` would delete the link.
:clean_cargo_target
if not exist "%~2\" (
    cargo clean --manifest-path "%~1"
    exit /b
)
dir /a:l /b "%~2\.." 2>nul | findstr /x /i "%~nx2" >nul
if errorlevel 1 (
    cargo clean --manifest-path "%~1"
    exit /b
)
echo %~2 is a link: emptying it, keeping the link
for /d %%d in ("%~2\*") do rmdir /s /q "%%d"
del /f /q "%~2\*" >nul 2>&1
exit /b 0
