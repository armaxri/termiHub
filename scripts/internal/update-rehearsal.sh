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
# merges src-tauri/tauri.updater.conf.json instead and never sees this.
#
#   keygen --signer BIN --work DIR
#       Generate the throw-away key pair in WORK/key (random password beside it).
#   build --work DIR --version V --port P
#       Linux: build the test app at version V as an AppImage, its updater
#       pointed at http://127.0.0.1:P/latest.json and the WORK/key public key,
#       and copy it to WORK/build/termiHub-V-linux-x64.AppImage.
#   stage --signer BIN --work DIR --from N --to M --port P [--github-env]
#       Sign N+1 (=M) with the throw-away key through updater-signing.sh, write
#       WORK/feed/latest.json with updater-manifest.mjs, write a tampered
#       WORK/feed/latest-tampered.json (signature of another bundle; the
#       manifest checker must refuse it), delete the private key, install N at
#       WORK/install/termiHub.AppImage and write WORK/rehearsal.env (the
#       TERMIHUB_UPDATE_REHEARSAL_* variables the system test reads; also
#       appended to $GITHUB_ENV with --github-env).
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
TARGET="linux-x86_64-appimage"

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

asset_of() { # <version>
    echo "termiHub-$1-linux-x64.AppImage"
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
    [ "$(uname -s)" = "Linux" ] || die "build makes the Linux AppImage; run it on Linux"
    local pub="$opt_work/key/rehearsal.key.pub"
    [ -s "$pub" ] || die "no public key at $pub; run keygen first"
    local config="$opt_work/config-$opt_version.json"
    node "$REHEARSAL" config --version "$opt_version" --pubkey-file "$pub" \
        --port "$opt_port" --out "$config"
    local bundle_dir="$REPO_ROOT/target/debug/bundle/appimage"
    rm -f "$bundle_dir"/*.AppImage
    # A test build: the bridge lets the system test drive Check, Download and
    # Restart. No TERMIHUB_DEV_BUILD, so the build checks the stable channel
    # like a release does.
    (
        cd "$REPO_ROOT"
        env -u TERMIHUB_DEV_BUILD VITE_TEST_BRIDGE=1 pnpm tauri build --debug \
            --bundles appimage --features test-bridge --config "$config"
    )
    local built
    built="$(find "$bundle_dir" -maxdepth 1 -name "*_${opt_version}_*.AppImage" | head -n 1)"
    [ -n "$built" ] || die "no AppImage for $opt_version in $bundle_dir"
    mkdir -p "$opt_work/build"
    cp "$built" "$opt_work/build/$(asset_of "$opt_version")"
    echo "Built $(asset_of "$opt_version")."
}

cmd_stage() {
    local opt_signer="" opt_work="" opt_from="" opt_to="" opt_port="" opt_github_env=""
    parse_opts "signer work from to port github_env" "$@"
    require signer work from to port
    local work="$opt_work" from="$opt_from" to="$opt_to"
    local key="$work/key/rehearsal.key" from_bundle to_bundle
    from_bundle="$work/build/$(asset_of "$from")"
    to_bundle="$work/build/$(asset_of "$to")"
    [ -s "$key" ] || die "no throw-away key at $key; run keygen first"
    [ -f "$from_bundle" ] && [ -f "$to_bundle" ] || die "build $from and $to first"
    local config="$work/config-$to.json"
    [ -f "$config" ] || node "$REHEARSAL" config --version "$to" \
        --pubkey-file "$key.pub" --port "$opt_port" --out "$config"
    local platforms="$work/platforms.json"
    node "$REHEARSAL" platforms --port "$opt_port" --target "$TARGET" --out "$platforms"

    local feed="$work/feed"
    rm -rf "$feed" "$work/tamper"
    mkdir -p "$feed" "$work/tamper"
    cp "$to_bundle" "$feed/"
    # The decoy: N's bundle signed for version M with the same key. Its .sig is
    # valid for its own bytes only, so a manifest carrying it is a tampered one.
    cp "$from_bundle" "$work/tamper/decoy.AppImage"
    (
        export TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
        TAURI_SIGNING_PRIVATE_KEY="$(cat "$key")"
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat "$work/key/password")"
        bash "$SIGNING" sign --signer "$opt_signer" --version "$to" --app-version "$to" \
            --dir "$feed" --config "$config" --platforms "$platforms"
        "$opt_signer" signer sign --app-version "$to" "$work/tamper/decoy.AppImage" >/dev/null ||
            die "signing the decoy failed"
    )
    # The throw-away private key has done its job.
    rm -f "$key" "$work/key/password"

    node "$MANIFEST_TOOL" write --version "$to" --dir "$feed" --config "$config" \
        --platforms "$platforms"
    node "$REHEARSAL" tamper --manifest "$feed/latest.json" \
        --signature-file "$work/tamper/decoy.AppImage.sig" --out "$feed/latest-tampered.json"
    # The release checker must refuse the tampered manifest too.
    mkdir -p "$work/tamper/check"
    cp "$feed/$(asset_of "$to")" "$feed/$(asset_of "$to").sig" "$work/tamper/check/"
    cp "$feed/latest-tampered.json" "$work/tamper/check/latest.json"
    if node "$MANIFEST_TOOL" check --version "$to" --dir "$work/tamper/check" \
        --config "$config" --platforms "$platforms" >/dev/null 2>&1; then
        die "updater-manifest.mjs check accepted the tampered manifest"
    fi
    echo "The tampered manifest is refused by updater-manifest.mjs check."

    mkdir -p "$work/install"
    cp "$from_bundle" "$work/install/termiHub.AppImage"
    chmod 755 "$work/install/termiHub.AppImage"

    local env_file="$work/rehearsal.env"
    {
        echo "TERMIHUB_UPDATE_REHEARSAL_FEED=$feed"
        echo "TERMIHUB_UPDATE_REHEARSAL_PORT=$opt_port"
        echo "TERMIHUB_UPDATE_REHEARSAL_FROM=$from"
        echo "TERMIHUB_UPDATE_REHEARSAL_TO=$to"
        echo "TERMIHUB_UPDATE_REHEARSAL_ASSET=$(asset_of "$to")"
        echo "TERMIHUB_TEST_APP_BINARY=$work/install/termiHub.AppImage"
    } >"$env_file"
    if [ -n "$opt_github_env" ]; then
        [ -n "${GITHUB_ENV:-}" ] || die "--github-env needs GITHUB_ENV"
        cat "$env_file" >>"$GITHUB_ENV"
    fi
    echo "Feed staged in $feed: $from installed, $to offered; see $env_file."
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
    sed -n '3,33p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    ;;
*) usage_error "command must be keygen, build or stage" ;;
esac
