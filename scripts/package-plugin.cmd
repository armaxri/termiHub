@echo off
REM Package a plugin source directory into a validated `.termihub-plugin` archive.
REM
REM The manifest validation, zipping (concept §1 layout) and round-trip
REM validation are done by the `termihub-plugin-pack` binary in termihub-core.
REM This wrapper adds the backend-crate build: if the source has a Cargo.toml, it
REM builds the cdylib in --release, stages the DLL into a temp backend\ directory
REM next to the manifest, and packages that staged tree. The packer checks every
REM staged library's embedded ABI marker against the manifest apiVersion (without
REM loading it) and fails on a mismatch; an unmarked library only warns (#3372).
REM
REM Usage: scripts\package-plugin.cmd <plugin-source-dir> [--out <dir>] [--no-build]
REM                                   [--target <triple>]... [--toolchain <ver>] [--sign <key>]
REM        scripts\package-plugin.cmd --merge <pkg> --merge <pkg>... [--out <dir>] [--sign <key>]
REM   <plugin-source-dir>   Directory containing manifest.json (required unless --merge).
REM   --out <dir>           Output directory for the package (default: dist).
REM   --no-build            Do not build a backend crate; package the tree as-is.
REM   --target <triple>     Build the backend for this Rust target triple and stage
REM                         it as backend\<triple>\. Repeat for several targets;
REM                         `host` means this machine's triple. Without --target the
REM                         backend is built for this machine and staged under its
REM                         triple.
REM   --toolchain <ver>     Build the backend with this rustup toolchain (cargo +<ver>).
REM                         `release` = the rustc termiHub releases use
REM                         (.github\rust-version). The host refuses a plugin not
REM                         built with exactly its own rustc and panic strategy.
REM   --merge <pkg>         Merge per-platform packages (each built with --target)
REM                         into one multi-platform package. Repeat per input.
REM   --sign <key-file>     After packaging, sign with a termihub-plugin-keygen key.
REM
REM See docs\plugin-authoring.md for the manifest schema, signing, and the ABI caveat.
setlocal enabledelayedexpansion
cd /d "%~dp0\.."
set "ROOT=%CD%"

set "SOURCE="
set "OUT_DIR=dist"
set "BUILD=1"
set "SIGN_KEY="
set "TOOLCHAIN="
set "TARGETS="
set "MERGE_ARGS="
set "MERGE_COUNT=0"

:parse
if "%~1"=="" goto after_parse
if "%~1"=="--out" (
    set "OUT_DIR=%~2"
    shift
    shift
    goto parse
)
if "%~1"=="--no-build" (
    set "BUILD=0"
    shift
    goto parse
)
if "%~1"=="--target" (
    if "%~2"=="" (
        echo --target requires a target triple ^(or 'host'^) 1>&2
        exit /b 2
    )
    set "TARGETS=!TARGETS! %~2"
    shift
    shift
    goto parse
)
if "%~1"=="--merge" (
    if "%~2"=="" (
        echo --merge requires a package path 1>&2
        exit /b 2
    )
    set "MERGE_ARGS=!MERGE_ARGS! --merge "%~2""
    set /a MERGE_COUNT+=1
    shift
    shift
    goto parse
)
if "%~1"=="--toolchain" (
    if "%~2"=="" (
        echo --toolchain requires a rustup toolchain ^(or 'release'^) 1>&2
        exit /b 2
    )
    set "TOOLCHAIN=%~2"
    shift
    shift
    goto parse
)
if "%~1"=="--sign" (
    set "SIGN_KEY=%~2"
    shift
    shift
    goto parse
)
if "%~1"=="--help" goto help
if "%~1"=="-h" goto help
set "ARG=%~1"
if "!ARG:~0,1!"=="-" (
    echo Unknown argument: %~1 1>&2
    exit /b 2
)
if defined SOURCE (
    echo Unexpected extra argument: %~1 1>&2
    exit /b 2
)
set "SOURCE=%~1"
shift
goto parse
:after_parse

set "RC=0"
set "PKG_PATH="
set "TMPSTAGE="

REM --- Merge mode: combine per-platform packages into one fat package. ---
if not "%MERGE_COUNT%"=="0" (
    if defined SOURCE goto merge_conflict
    if defined TARGETS goto merge_conflict
    goto merge
)

if not defined SOURCE (
    echo ERROR: no plugin source directory given 1>&2
    goto usage
)
if not exist "%SOURCE%\manifest.json" (
    echo ERROR: %SOURCE% has no manifest.json 1>&2
    exit /b 1
)
if defined TARGETS (
    set "TARGET_OK=1"
    if "%BUILD%"=="0" set "TARGET_OK=0"
    if not exist "%SOURCE%\Cargo.toml" set "TARGET_OK=0"
    if "!TARGET_OK!"=="0" (
        echo ERROR: --target builds a backend crate; it needs a Cargo.toml and no --no-build 1>&2
        echo        ^(a pre-built backend\^<triple^>\ tree is packaged as-is with --no-build^) 1>&2
        exit /b 2
    )
)

set "STAGE=%SOURCE%"

REM The rustc termiHub releases are built with (#2549). A native plugin must be
REM built with exactly the host's rustc and panic strategy (ABI 1.1, #3576).
set "RELEASE_RUSTC="
for /f "usebackq delims=" %%v in ("%ROOT%\.github\rust-version") do if not defined RELEASE_RUSTC set "RELEASE_RUSTC=%%v"
if /i "!TOOLCHAIN!"=="release" set "TOOLCHAIN=!RELEASE_RUSTC!"
set "TC="
if defined TOOLCHAIN set "TC=+!TOOLCHAIN!"

if "%BUILD%"=="1" if exist "%SOURCE%\Cargo.toml" (
    REM Predict the cdylib name from the crate's [lib]/[package] name.
    set "LIB_NAME="
    for /f "tokens=2 delims== " %%n in ('findstr /r /c:"^[ ]*name[ ]*=" "%SOURCE%\Cargo.toml"') do (
        if not defined LIB_NAME set "LIB_NAME=%%~n"
    )
    set "LIB_BASE=!LIB_NAME:-=_!"

    REM Stage a clean tree in a tempdir.
    set "TMPSTAGE=%TEMP%\termihub-plugin-%RANDOM%%RANDOM%"
    set "STAGE=!TMPSTAGE!"
    mkdir "!STAGE!"
    copy /y "%SOURCE%\manifest.json" "!STAGE!\" >nul
    if exist "%SOURCE%\README.md" copy /y "%SOURCE%\README.md" "!STAGE!\" >nul
    if exist "%SOURCE%\themes" xcopy /e /i /q "%SOURCE%\themes" "!STAGE!\themes" >nul
    if exist "%SOURCE%\frontend" xcopy /e /i /q "%SOURCE%\frontend" "!STAGE!\frontend" >nul
    mkdir "!STAGE!\backend"

    REM Print the toolchain the backend is built with, which is the record the
    REM plugin reports in its PluginInfo, and warn when it is not the release rustc.
    set "BUILD_RUSTC="
    for /f "tokens=2" %%r in ('rustc !TC! -vV ^| findstr /b /c:"release:"') do set "BUILD_RUSTC=%%r"
    echo Backend toolchain: rustc !BUILD_RUSTC! -- recorded in the plugin's PluginInfo
    if not "!BUILD_RUSTC!"=="!RELEASE_RUSTC!" (
        echo WARNING: termiHub releases are built with rustc !RELEASE_RUSTC! ^(.github\rust-version^). 1>&2
        echo          A host refuses a plugin built with any other compiler; pass 1>&2
        echo          --toolchain release to build for a released termiHub. 1>&2
    )

    if defined TARGETS (
        REM One backend\<triple>\ directory per target. The packer derives the
        REM manifest `libraries` map from this tree.
        for %%t in (!TARGETS!) do (
            call :build_target "%%t"
            if errorlevel 1 (
                set "RC=1"
                goto done
            )
        )
    ) else (
        REM No --target: build for this machine and stage the DLL under the
        REM triple the toolchain builds for by default.
        set "TRIPLE="
        for /f "tokens=2" %%h in ('rustc !TC! -vV ^| findstr /b /c:"host:"') do set "TRIPLE=%%h"
        echo === Building backend crate (%SOURCE%^) ===
        cargo !TC! build --release --manifest-path "%SOURCE%\Cargo.toml"
        if errorlevel 1 (
            set "RC=1"
            goto done
        )
        set "DYLIB=!LIB_BASE!.dll"
        call :find_built "!DYLIB!" "release"
        if errorlevel 1 (
            set "RC=1"
            goto done
        )
        mkdir "!STAGE!\backend\!TRIPLE!"
        copy /y "!BUILT!" "!STAGE!\backend\!TRIPLE!\!DYLIB!" >nul
        echo Staged backend library: backend\!TRIPLE!\!DYLIB!
    )
)

echo === Packaging ===
REM Capture the packer's "Created <path>" line so we can sign the exact artifact.
for /f "tokens=1,* delims= " %%a in ('cargo run --quiet -p termihub-core --features plugin --bin termihub-plugin-pack -- --source "!STAGE!" --out "%OUT_DIR%"') do (
    echo %%a %%b
    if "%%a"=="Created" set "PKG_PATH=%%b"
)
if not defined PKG_PATH (
    set "RC=1"
    goto done
)
call :sign
set "RC=!errorlevel!"
goto done

:merge
echo === Merging %MERGE_COUNT% package(s) ===
for /f "tokens=1,* delims= " %%a in ('cargo run --quiet -p termihub-core --features plugin --bin termihub-plugin-pack -- !MERGE_ARGS! --out "%OUT_DIR%"') do (
    echo %%a %%b
    if "%%a"=="Created" set "PKG_PATH=%%b"
)
if not defined PKG_PATH (
    set "RC=1"
    goto done
)
cargo run --quiet -p termihub-core --features plugin --bin termihub-plugin-pack -- --inspect "!PKG_PATH!"
if errorlevel 1 (
    set "RC=1"
    goto done
)
call :sign
set "RC=!errorlevel!"
goto done

:merge_conflict
echo ERROR: --merge cannot be combined with a source directory or --target 1>&2
exit /b 2

:done
if defined TMPSTAGE rmdir /s /q "!TMPSTAGE!"
endlocal & exit /b %RC%

REM Build the crate for one target triple (%1; `host` = this machine) and stage
REM its library under backend\<triple>\.
:build_target
set "TRIPLE=%~1"
if /i "!TRIPLE!"=="host" (
    for /f "tokens=2" %%h in ('rustc -vV ^| findstr /b /c:"host:"') do set "TRIPLE=%%h"
)
echo === Building backend crate (%SOURCE%^) for !TRIPLE! ===
cargo !TC! build --release --manifest-path "%SOURCE%\Cargo.toml" --target "!TRIPLE!"
if errorlevel 1 exit /b 1
set "DYLIB=lib!LIB_BASE!.so"
echo !TRIPLE! | findstr /i /c:"apple" /c:"darwin" >nul && set "DYLIB=lib!LIB_BASE!.dylib"
echo !TRIPLE! | findstr /i /c:"windows" >nul && set "DYLIB=!LIB_BASE!.dll"
call :find_built "!DYLIB!" "!TRIPLE!\release"
if errorlevel 1 exit /b 1
mkdir "!STAGE!\backend\!TRIPLE!"
copy /y "!BUILT!" "!STAGE!\backend\!TRIPLE!\!DYLIB!" >nul
echo Staged backend library: backend\!TRIPLE!\!DYLIB!
exit /b 0

REM Locate a built library (%1) under the workspace or the crate's own target
REM dir, in the profile sub-directory %2; sets BUILT.
:find_built
set "BUILT="
if exist "%ROOT%\target\%~2\%~1" set "BUILT=%ROOT%\target\%~2\%~1"
if not defined BUILT if exist "%SOURCE%\target\%~2\%~1" set "BUILT=%SOURCE%\target\%~2\%~1"
if not defined BUILT (
    echo ERROR: built library %~1 not found under target\%~2 1>&2
    exit /b 1
)
exit /b 0

REM Sign PKG_PATH when --sign was given.
:sign
if not defined SIGN_KEY exit /b 0
echo === Signing (%SIGN_KEY%) ===
cargo run --quiet -p termihub-core --features plugin --bin termihub-plugin-sign -- --key "%SIGN_KEY%" "!PKG_PATH!"
exit /b !errorlevel!

:help
echo Usage: scripts\package-plugin.cmd ^<plugin-source-dir^> [--out ^<dir^>] [--no-build]
echo                                   [--target ^<triple^>]... [--toolchain ^<ver^>] [--sign ^<key^>]
echo        scripts\package-plugin.cmd --merge ^<pkg^> --merge ^<pkg^>... [--out ^<dir^>] [--sign ^<key^>]
exit /b 0

:usage
echo Usage: scripts\package-plugin.cmd ^<plugin-source-dir^> [--out ^<dir^>] [--no-build] [--target ^<triple^>]... [--toolchain ^<ver^>] [--sign ^<key^>] 1>&2
echo        scripts\package-plugin.cmd --merge ^<pkg^> --merge ^<pkg^>... [--out ^<dir^>] [--sign ^<key^>] 1>&2
exit /b 2
