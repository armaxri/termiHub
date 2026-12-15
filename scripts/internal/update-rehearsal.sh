#!/usr/bin/env bash
#
# In-app update rehearsal (#6275): build an app at version N and N+1 with a
# THROW-AWAY updater key, serve N+1 from a loopback feed and let N update itself
# in place. .github/workflows/update-rehearsal.yml runs it; the system test
# tests/system/tests/test_update_rehearsal.py drives the app.
#
# No real key, no repository secret, no GitHub release is ever touched: the key
# is generated in WORK, used to sign the one bundle the feed serves, and deleted
# right after. The builds are test builds (test bridge on) whose updater config
# comes from a --config fragment (update-rehearsal.mjs config); release.yml
# merges app/src-tauri/tauri.updater.conf.json instead and never sees this.
#
#   keygen --signer BIN --work DIR
#       Generate the throw-away key pair in WORK/key (random password beside it).
#   build --work DIR --version V --port P
#       Build the test app at version V, its updater pointed at
#       http://127.0.0.1:P/latest.json and the WORK/key public key.
#       Linux: as an AppImage, copied to WORK/build/termiHub-V-linux-x64.AppImage.
#       macOS (#6285): as a .app, ad hoc signed (codesign -s -: no identity, no
#       secret) and copied to WORK/build/app-V/termiHub.app.
#       Windows (#6298, Git Bash): as an MSI, copied to
#       WORK/build/termiHub-V-windows-x64.msi.
#   stage --signer BIN --work DIR --from N --to M --port P [--target T]
#         [--github-env]
#       Sign N+1 (=M) with the throw-away key through updater-signing.sh, write
#       WORK/feed/latest.json with updater-manifest.mjs, write a tampered
#       WORK/feed/latest-tampered.json (signature of another bundle; the
#       manifest checker must refuse it), delete the private key, install N
#       under WORK/install and write WORK/rehearsal.env (the
#       TERMIHUB_UPDATE_REHEARSAL_* variables the system test reads; also
#       appended to $GITHUB_ENV with --github-env).
#       T is the updater target (default: this host's): linux-x86_64-appimage
#       installs WORK/install/termiHub.AppImage; darwin-aarch64-app and
#       darwin-x86_64-app pack each WORK/build/app-V/termiHub.app into the
#       termiHub-V-macos-<arch>.app.tar.gz the updater unpacks (one top-level
#       .app, as tauri-bundler writes it) and install N's bundle at
#       WORK/install/termiHub.app. windows-x86_64-msi installs N's MSI per
#       machine (update-rehearsal-msi.ps1, under Program Files) and takes the
#       expected termihub.exe from an administrative extract of N+1's MSI.
#
# Windows (#6298): the test build carries the instance's TERMIHUB_* variables
# across the Windows Installer restart (a test-bridge-only seam,
# app/src-tauri/src/utils/installer_identity.rs); release builds keep refusing the
# in-place update to an isolated instance. Paths written to WORK/rehearsal.env
# are Windows paths there, for the native Python the system test runs on.
#
# BIN is a Tauri CLI that has `signer sign --app-version`: the workflow installs
# the pinned release signer (updater-signing.sh install-signer), a local run
# can pass node_modules/.bin/tauri.
#
# Exit status: 0 ok, 1 failure, 2 bad arguments.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
REHEARSAL="$SCRIPT_DIR/update-rehearsal.mjs"
MANIFEST_TOOL="$SCRIPT_DIR/updater-manifest.mjs"
SIGNING="$SCRIPT_DIR/updater-signing.sh"
APP_DIR_NAME="termiHub.app"

die() {
    echo "update-rehearsal: $*" >&2
    exit 1
}

usage_error() {
    echo "update-rehearsal: $*" >&2
    echo "usage: $0 keygen --signer BIN --work DIR | build --work DIR --version V --port P |" \
        "stage --signer BIN --work DIR --from N --to M --port P [--github-env]" >&2
    exit 2
}

# The updater target of this host (the one the built app asks for).
host_target() {
    case "$(uname -s)/$(uname -m)" in
    Linux/x86_64) echo linux-x86_64-appimage ;;
    Darwin/arm64) echo darwin-aarch64-app ;;
    Darwin/x86_64) echo darwin-x86_64-app ;;
    MINGW*/x86_64 | MSYS*/x86_64 | CYGWIN*/x86_64) echo windows-x86_64-msi ;;
    *) die "no rehearsed updater target for $(uname -s)/$(uname -m)" ;;
    esac
}

asset_of() { # <target> <version>; the names of scripts/internal/updater-platforms.json
    case "$1" in
    linux-x86_64-appimage) echo "termiHub-$2-linux-x64.AppImage" ;;
    darwin-aarch64-app) echo "termiHub-$2-macos-arm64.app.tar.gz" ;;
    darwin-x86_64-app) echo "termiHub-$2-macos-x64.app.tar.gz" ;;
    windows-x86_64-msi) echo "termiHub-$2-windows-x64.msi" ;;
    *) usage_error "unsupported --target $1 (linux-x86_64-appimage, darwin-aarch64-app, darwin-x86_64-app, windows-x86_64-msi)" ;;
    esac
}

# Whether this is Git Bash (or another MSYS/Cygwin shell) on Windows.
on_windows() {
    case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*) return 0 ;;
    *) return 1 ;;
    esac
}

# <path> as the native tools of this host spell it: a Windows path under Git
# Bash (for pwsh and the Python harness), unchanged elsewhere.
native_path() {
    if on_windows; then cygpath -w "$1"; else echo "$1"; fi
}

# Run update-rehearsal-msi.ps1 with <args> and print the termihub.exe path it
# prints last; its ::error:: line is shown on a failure.
msi_tool() {
    local out
    if ! out="$(pwsh -NoProfile -NonInteractive -File "$(native_path "$SCRIPT_DIR/update-rehearsal-msi.ps1")" "$@")"; then
        echo "$out" >&2
        die "update-rehearsal-msi.ps1 $1 failed"
    fi
    printf '%s\n' "$out" | tail -n 1 | tr -d '\r'
}

sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | cut -d' ' -f1
    else
        shasum -a 256 "$1" | cut -d' ' -f1
    fi
}

# The main executable of the .app at <app> (CFBundleExecutable of its Info.plist).
app_executable() { # <app>
    local name
    name="$(python3 -c 'import plistlib, sys
with open(sys.argv[1], "rb") as f:
    print(plistlib.load(f)["CFBundleExecutable"])' "$1/Contents/Info.plist")" ||
        die "cannot read CFBundleExecutable from $1/Contents/Info.plist"
    [ -f "$1/Contents/MacOS/$name" ] || die "$1 has no Contents/MacOS/$name"
    echo "$1/Contents/MacOS/$name"
}

# Pack the .app at <app> as the updater archive <out>: a gzipped tar with the
# .app as its one top-level entry (the updater drops that first component).
# COPYFILE_DISABLE keeps macOS tar from adding AppleDouble ._ entries.
pack_app() { # <app> <out>
    COPYFILE_DISABLE=1 tar -C "$(dirname "$1")" -czf "$2" "$(basename "$1")" ||
        die "packing $1 failed"
}

# Parse `--key value` pairs into the variables named in the allow-list.
# Usage: parse_opts "signer work" "$@"; sets opt_<name>.
parse_opts() {
    local allowed=" $1 " name
    shift
    while [ "$#" -gt 0 ]; do
        name="${1#--}"
        name="${name//-/_}"
        if [ "$name" = "github_env" ] && [[ "$allowed" == *" github_env "* ]]; then
            opt_github_env=1
            shift
            continue
        fi
        [[ "$allowed" == *" $name "* ]] || usage_error "unknown option: $1"
        [ "$#" -ge 2 ] || usage_error "$1 needs a value"
        printf -v "opt_$name" '%s' "$2"
        shift 2
    done
}

require() { # <name>...
    local name var
    for name in "$@"; do
        var="opt_$name"
        [ -n "${!var:-}" ] || usage_error "--${name//_/-} is required"
    done
}

cmd_keygen() {
    local opt_signer="" opt_work=""
    parse_opts "signer work" "$@"
    require signer work
    [ -x "$opt_signer" ] || die "signer $opt_signer is not executable"
    local key="$opt_work/key"
    mkdir -p "$key"
    chmod 700 "$key"
    # A fresh random password, never printed; the key lives only in WORK.
    node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("hex"))' \
        >"$key/password"
    "$opt_signer" signer generate --ci -p "$(cat "$key/password")" -w "$key/rehearsal.key" -f \
        >/dev/null || die "generating the throw-away key failed"
    [ -s "$key/rehearsal.key.pub" ] || die "the signer wrote no public key"
    echo "Throw-away updater key generated in $key (public key: rehearsal.key.pub)."
}

cmd_build() {
    local opt_work="" opt_version="" opt_port=""
    parse_opts "work version port" "$@"
    require work version port
    local bundle bundle_dir
    case "$(uname -s)" in
    Linux) bundle=appimage bundle_dir="$REPO_ROOT/target/debug/bundle/appimage" ;;
    Darwin) bundle=app bundle_dir="$REPO_ROOT/target/debug/bundle/macos" ;;
    MINGW* | MSYS* | CYGWIN*) bundle=msi bundle_dir="$REPO_ROOT/target/debug/bundle/msi" ;;
    *) die "build makes the Linux AppImage, the macOS .app or the Windows MSI" ;;
    esac
    local pub="$opt_work/key/rehearsal.key.pub"
    [ -s "$pub" ] || die "no public key at $pub; run keygen first"
    local config="$opt_work/config-$opt_version.json"
    node "$REHEARSAL" config --version "$opt_version" --pubkey-file "$pub" \
        --port "$opt_port" --out "$config"
    rm -rf "${bundle_dir:?}"/*.AppImage "${bundle_dir:?}"/*.msi "${bundle_dir:?}/$APP_DIR_NAME"
    # A test build: the bridge lets the system test drive Check, Download and
    # Restart. No TERMIHUB_DEV_BUILD, so the build checks the stable channel
    # like a release does.
    (
        cd "$REPO_ROOT"
        env -u TERMIHUB_DEV_BUILD VITE_TEST_BRIDGE=1 pnpm tauri build --debug \
            --bundles "$bundle" --features test-bridge --config "$config"
    )
    mkdir -p "$opt_work/build"
    if [ "$bundle" = app ]; then
        local app="$bundle_dir/$APP_DIR_NAME" dest="$opt_work/build/app-$opt_version"
        [ -d "$app" ] || die "no $APP_DIR_NAME in $bundle_dir"
        # Ad hoc signature (no identity, no secret): Apple silicon runs only
        # signed code, and a sealed bundle is what the updater swaps in. Never
        # notarised, never quarantined (built here, not downloaded by a browser).
        codesign --force --deep --sign - "$app" || die "ad hoc signing $app failed"
        codesign --verify --deep --strict "$app" || die "$app fails codesign --verify"
        rm -rf "$dest"
        mkdir -p "$dest"
        ditto "$app" "$dest/$APP_DIR_NAME"
        echo "Built $dest/$APP_DIR_NAME ($opt_version, ad hoc signed)."
        return
    fi
    local built ext=AppImage target=linux-x86_64-appimage
    [ "$bundle" = msi ] && ext=msi target=windows-x86_64-msi
    built="$(find "$bundle_dir" -maxdepth 1 -name "*_${opt_version}_*.$ext" | head -n 1)"
    [ -n "$built" ] || die "no $ext for $opt_version in $bundle_dir"
    local asset
    asset="$(asset_of "$target" "$opt_version")"
    cp "$built" "$opt_work/build/$asset"
    echo "Built $asset."
}

cmd_stage() {
    local opt_signer="" opt_work="" opt_from="" opt_to="" opt_port="" opt_target=""
    local opt_github_env=""
    parse_opts "signer work from to port target github_env" "$@"
    require signer work from to port
    local work="$opt_work" from="$opt_from" to="$opt_to"
    local target="${opt_target:-$(host_target)}"
    local from_asset to_asset
    from_asset="$(asset_of "$target" "$from")"
    to_asset="$(asset_of "$target" "$to")"
    local key="$work/key/rehearsal.key"
    [ -s "$key" ] || die "no throw-away key at $key; run keygen first"
    local config="$work/config-$to.json"
    [ -f "$config" ] || node "$REHEARSAL" config --version "$to" \
        --pubkey-file "$key.pub" --port "$opt_port" --out "$config"
    local platforms="$work/platforms.json"
    node "$REHEARSAL" platforms --port "$opt_port" --target "$target" --out "$platforms"

    local feed="$work/feed"
    rm -rf "$feed" "$work/tamper"
    mkdir -p "$feed" "$work/tamper"
    # What N's installed executable must be byte-for-byte after the update.
    local expected_sha
    local from_bundle to_bundle
    case "$target" in
    darwin-*)
        local from_app="$work/build/app-$from/$APP_DIR_NAME"
        local to_app="$work/build/app-$to/$APP_DIR_NAME"
        [ -d "$from_app" ] && [ -d "$to_app" ] || die "build $from and $to first"
        pack_app "$to_app" "$feed/$to_asset"
        # The decoy: N's bundle, packed the same way.
        pack_app "$from_app" "$work/tamper/decoy.bundle"
        expected_sha="$(sha256_of "$(app_executable "$to_app")")"
        ;;
    windows-*)
        from_bundle="$work/build/$from_asset" to_bundle="$work/build/$to_asset"
        [ -f "$from_bundle" ] && [ -f "$to_bundle" ] || die "build $from and $to first"
        cp "$to_bundle" "$feed/"
        cp "$from_bundle" "$work/tamper/decoy.bundle"
        # The MSI installs termihub.exe; N+1's comes from an administrative
        # extract (nothing installed).
        mkdir -p "$work/logs"
        rm -rf "$work/extract"
        local to_exe
        to_exe="$(msi_tool -Extract -Msi "$(native_path "$to_bundle")" \
            -Out "$(native_path "$work/extract")" -Log "$(native_path "$work/logs/extract.log")")"
        expected_sha="$(sha256_of "$(cygpath -u "$to_exe")")"
        ;;
    *)
        from_bundle="$work/build/$from_asset" to_bundle="$work/build/$to_asset"
        [ -f "$from_bundle" ] && [ -f "$to_bundle" ] || die "build $from and $to first"
        cp "$to_bundle" "$feed/"
        cp "$from_bundle" "$work/tamper/decoy.bundle"
        expected_sha="$(sha256_of "$to_bundle")"
        ;;
    esac
    # The decoy is N's bundle signed for version M with the same key. Its .sig
    # is valid for its own bytes only, so a manifest carrying it is a tampered one.
    (
        export TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
        TAURI_SIGNING_PRIVATE_KEY="$(cat "$key")"
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat "$work/key/password")"
        bash "$SIGNING" sign --signer "$opt_signer" --version "$to" --app-version "$to" \
            --dir "$feed" --config "$config" --platforms "$platforms"
        "$opt_signer" signer sign --app-version "$to" "$work/tamper/decoy.bundle" >/dev/null ||
            die "signing the decoy failed"
    )
    # The throw-away private key has done its job.
    rm -f "$key" "$work/key/password"

    node "$MANIFEST_TOOL" write --version "$to" --dir "$feed" --config "$config" \
        --platforms "$platforms"
    node "$REHEARSAL" tamper --manifest "$feed/latest.json" \
        --signature-file "$work/tamper/decoy.bundle.sig" --out "$feed/latest-tampered.json"
    # The release checker must refuse the tampered manifest too.
    mkdir -p "$work/tamper/check"
    cp "$feed/$to_asset" "$feed/$to_asset.sig" "$work/tamper/check/"
    cp "$feed/latest-tampered.json" "$work/tamper/check/latest.json"
    if node "$MANIFEST_TOOL" check --version "$to" --dir "$work/tamper/check" \
        --config "$config" --platforms "$platforms" >/dev/null 2>&1; then
        die "updater-manifest.mjs check accepted the tampered manifest"
    fi
    echo "The tampered manifest is refused by updater-manifest.mjs check."

    rm -rf "$work/install"
    mkdir -p "$work/install"
    local binary
    case "$target" in
    darwin-*)
        # A scratch folder the runner user owns: the updater swaps the bundle
        # there without asking for an administrator password.
        cp -pR "$from_app" "$work/install/$APP_DIR_NAME"
        binary="$(app_executable "$work/install/$APP_DIR_NAME")"
        ;;
    windows-*)
        # Per machine, under Program Files: where the updater's msiexec puts
        # N+1. WORK/install stays empty.
        binary="$(msi_tool -Install -Msi "$(native_path "$from_bundle")" \
            -Log "$(native_path "$work/logs/install.log")")"
        ;;
    *)
        cp "$from_bundle" "$work/install/termiHub.AppImage"
        chmod 755 "$work/install/termiHub.AppImage"
        binary="$work/install/termiHub.AppImage"
        ;;
    esac

    local env_file="$work/rehearsal.env"
    {
        echo "TERMIHUB_UPDATE_REHEARSAL_FEED=$(native_path "$feed")"
        echo "TERMIHUB_UPDATE_REHEARSAL_PORT=$opt_port"
        echo "TERMIHUB_UPDATE_REHEARSAL_FROM=$from"
        echo "TERMIHUB_UPDATE_REHEARSAL_TO=$to"
        echo "TERMIHUB_UPDATE_REHEARSAL_ASSET=$to_asset"
        echo "TERMIHUB_UPDATE_REHEARSAL_TARGET=$target"
        echo "TERMIHUB_UPDATE_REHEARSAL_EXPECTED_SHA256=$expected_sha"
        echo "TERMIHUB_TEST_APP_BINARY=$binary"
    } >"$env_file"
    if [ -n "$opt_github_env" ]; then
        [ -n "${GITHUB_ENV:-}" ] || die "--github-env needs GITHUB_ENV"
        cat "$env_file" >>"$GITHUB_ENV"
    fi
    echo "Feed staged in $feed ($target): $from installed, $to offered; see $env_file."
}

case "${1:-}" in
keygen)
    shift
    cmd_keygen "$@"
    ;;
build)
    shift
    cmd_build "$@"
    ;;
stage)
    shift
    cmd_stage "$@"
    ;;
--help | -h)
    sed -n '3,52p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    ;;
*) usage_error "command must be keygen, build or stage" ;;
esac
