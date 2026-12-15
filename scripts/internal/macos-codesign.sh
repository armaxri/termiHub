#!/usr/bin/env bash
#
# Sign termiHub's macOS code: with the project's identity when one is
# configured (#5545: self-signed; #7577: Apple Developer ID), ad hoc otherwise.
#
# The identity comes from the environment, as macos-signing-keychain.sh ci-import
# exports it in release.yml:
#   TERMIHUB_MACOS_SIGNING_IDENTITY  certificate SHA-1 of the identity
#   TERMIHUB_MACOS_SIGNING_KEYCHAIN  keychain file holding its private key
#   TERMIHUB_MACOS_SIGNING_TEAM_ID   Developer ID mode: the identity's Apple
#                                    Team ID (pinned in macos-signing-identity.json)
#   TERMIHUB_MACOS_HARDENED_RUNTIME  1: hardened runtime with a non-Developer-ID
#                                    identity (CI smoke and local dry run only)
# Identity unset -> ad-hoc signatures (`codesign -s -`).
#
# Signing modes:
#   ad hoc        codesign -s -
#   self-signed   --timestamp=none, no hardened runtime, no entitlements
#   Developer ID  --options runtime, --timestamp (Apple's secure timestamp) and
#                 the binary's entitlements from app/src-tauri/packaging/macos/entitlements/;
#                 the designated requirements must name the pinned Team ID
#   hardened      as Developer ID, but --timestamp=none and the certificate DR
#                 (TERMIHUB_MACOS_HARDENED_RUNTIME=1 with a self-signed identity)
#
# Usage:
#   scripts/internal/macos-codesign.sh sign <file>...
#       Sign Mach-O files (the build scripts sign the RDP helper and the plugin
#       runner under their installed names before staging them).
#   scripts/internal/macos-codesign.sh resign-app <termiHub.app>
#       Re-sign the whole bundle inside-out (Mach-O files, then nested bundles,
#       then the app; no --deep), then verify it with `codesign --verify --deep
#       --strict`. With an identity it also checks that the app and both
#       helpers carry a designated requirement naming the certificate or the
#       Team ID (macos-signing.mjs), so keychain access survives updates. With
#       hardened runtime it then runs `preflight` on the bundle.
#   scripts/internal/macos-codesign.sh sign-dmg <image.dmg>
#       Developer ID only: sign a disk image (secure timestamp, no hardened
#       runtime: it is not code), so it can be notarized and stapled.
#   scripts/internal/macos-codesign.sh preflight [--timestamp] <path>...
#       Notarization preflight, offline: every Mach-O file in each <path> (a
#       file or a bundle) and each bundle passes `codesign --verify --strict`,
#       has the hardened runtime flag, carries exactly the entitlements its
#       app/src-tauri/packaging/macos/entitlements/ file lists (none for libraries) and never
#       get-task-allow; with --timestamp also a secure timestamp.
#   --help, -h  Show this help.
#
# Entitlements per binary (hardened runtime only): termihub-plugin-runner*
# -> plugin-runner.plist, termihub-rdp-helper* -> rdp-helper.plist, the app
# bundle and its main executable -> app.plist; libraries get none.
#
# The bundled helpers (termihub-rdp-helper, termihub-plugin-runner) are special:
# the app embeds their SHA-256 and refuses a helper that does not match it. An
# ad-hoc re-sign of an ad-hoc signature is byte-identical, so ad-hoc mode
# re-signs them like everything else. A certificate signature carries its
# signing time, so re-signing one changes its bytes: identity mode leaves the
# helpers as the build script signed them and only checks their signature.
#
# Hardened runtime is off for the self-signed identity: notarization is the
# only reason to turn it on, and that needs a Developer ID. Its library
# validation would also stop the plugin runner from loading third-party plugin
# dylibs, which is why the runner's entitlements disable it.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SIGNING_TOOL="$SCRIPT_DIR/macos-signing.mjs"
ENTITLEMENTS_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)/app/src-tauri/packaging/macos/entitlements"
PRESIGNED_HELPERS=(termihub-rdp-helper termihub-plugin-runner)

usage() {
    sed -n '3,49p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

die() {
    echo "::error::macos-codesign: $*" >&2
    exit 1
}

IDENTITY="${TERMIHUB_MACOS_SIGNING_IDENTITY:-}"
KEYCHAIN="${TERMIHUB_MACOS_SIGNING_KEYCHAIN:-}"
TEAM_ID="${TERMIHUB_MACOS_SIGNING_TEAM_ID:-}"
HARDENED=0
if [ -n "$IDENTITY" ] && [ -z "$KEYCHAIN" ]; then
    die "TERMIHUB_MACOS_SIGNING_IDENTITY is set but TERMIHUB_MACOS_SIGNING_KEYCHAIN is not"
fi
if [ -n "$TEAM_ID" ]; then
    [ -n "$IDENTITY" ] || die "TERMIHUB_MACOS_SIGNING_TEAM_ID is set but no signing identity is"
    echo "$TEAM_ID" | grep -Eq '^[A-Z0-9]{10}$' ||
        die "TERMIHUB_MACOS_SIGNING_TEAM_ID is not an Apple Team ID: $TEAM_ID"
    HARDENED=1
fi
case "${TERMIHUB_MACOS_HARDENED_RUNTIME:-}" in
"" | 0) ;;
1)
    [ -n "$IDENTITY" ] || die "TERMIHUB_MACOS_HARDENED_RUNTIME=1 needs a signing identity"
    HARDENED=1
    ;;
*) die "TERMIHUB_MACOS_HARDENED_RUNTIME must be 0 or 1" ;;
esac

# On a GitHub Actions runner codesign only finds an identity whose keychain
# is on the user's keychain search list, even with --keychain (macOS 26
# runner, #7577; macOS 27 does not need it). So there, and only there, the
# temporary keychain joins the search list while this script signs, in front
# of the existing entries, and the exact previous list is restored on exit,
# also on failure. On a person's machine the search list is never edited.
SEARCH_LIST_SAVED=0
SEARCH_LIST=()
restore_search_list() {
    [ "$SEARCH_LIST_SAVED" -eq 1 ] || return 0
    if [ "${#SEARCH_LIST[@]}" -gt 0 ]; then
        security list-keychains -d user -s "${SEARCH_LIST[@]}"
    else
        security list-keychains -d user -s
    fi
    SEARCH_LIST_SAVED=0
}
enter_search_list() {
    local line
    [ -n "$IDENTITY" ] && [ "${GITHUB_ACTIONS:-}" = true ] || return 0
    [ "$SEARCH_LIST_SAVED" -eq 0 ] || return 0
    SEARCH_LIST=()
    while IFS= read -r line; do
        line="${line#"${line%%[![:space:]]*}"}"
        line="${line#\"}"
        line="${line%\"}"
        [ -n "$line" ] || continue
        [ "$line" = "$KEYCHAIN" ] && return 0
        SEARCH_LIST+=("$line")
    done < <(security list-keychains -d user)
    SEARCH_LIST_SAVED=1
    trap restore_search_list EXIT
    if [ "${#SEARCH_LIST[@]}" -gt 0 ]; then
        security list-keychains -d user -s "$KEYCHAIN" "${SEARCH_LIST[@]}"
    else
        security list-keychains -d user -s "$KEYCHAIN"
    fi
}

# entitlements_for <path> [<app>]: the entitlements file for a binary or
# bundle under hardened runtime, or nothing (a library, or no hardened runtime).
entitlements_for() {
    local path="${1%/}" app="${2:-}" exe
    case "$(basename "$path")" in
    termihub-plugin-runner*) echo "$ENTITLEMENTS_DIR/plugin-runner.plist" && return 0 ;;
    termihub-rdp-helper*) echo "$ENTITLEMENTS_DIR/rdp-helper.plist" && return 0 ;;
    *.app) echo "$ENTITLEMENTS_DIR/app.plist" && return 0 ;;
    esac
    if [ -n "$app" ]; then
        exe="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")"
        [ "$path" = "$app/Contents/MacOS/$exe" ] && echo "$ENTITLEMENTS_DIR/app.plist"
    fi
    return 0
}

# sign_one <path> [<app>]: sign one file or bundle in the configured mode.
sign_one() {
    local args ent
    if [ -z "$IDENTITY" ]; then
        codesign --force -s - "$1"
        return
    fi
    args=(--force --keychain "$KEYCHAIN" -s "$IDENTITY")
    if [ -n "$TEAM_ID" ]; then
        # Notarization requires Apple's secure timestamp.
        args+=(--timestamp)
    else
        # No Apple timestamp server for a self-signed identity.
        args+=(--timestamp=none)
    fi
    if [ "$HARDENED" -eq 1 ]; then
        args+=(--options runtime)
        ent="$(entitlements_for "$1" "${2:-}")"
        [ -z "$ent" ] || args+=(--entitlements "$ent")
    fi
    # The command line names no secret (a keychain path and a SHA-1), so a
    # failure prints it: it is what a CI-only signing failure needs.
    codesign "${args[@]}" "$1" || {
        echo "::error::macos-codesign: failed: codesign ${args[*]} $1" >&2
        return 1
    }
}

# dr_check <path> <identifier>: the designated requirement names the pin.
dr_check() {
    if [ -n "$TEAM_ID" ]; then
        node "$SIGNING_TOOL" check --team-id "$TEAM_ID" --identifier "$2" "$1"
    else
        node "$SIGNING_TOOL" check --cert-sha1 "$IDENTITY" --identifier "$2" "$1"
    fi
}

# preflight_one <path> <want-timestamp> <app-or-empty>: one Mach-O or bundle.
preflight_one() {
    local path="$1" want_ts="$2" app="$3" info ent want got
    codesign --verify --strict --verbose=1 "$path" >/dev/null 2>&1 || {
        echo "::error::preflight: codesign --verify --strict failed for $path" >&2
        return 1
    }
    info="$(codesign -dv --verbose=4 "$path" 2>&1)"
    if ! grep -Eq '^CodeDirectory .*flags=0x[0-9a-f]+\([^)]*runtime' <<<"$info"; then
        echo "::error::preflight: $path is not signed with the hardened runtime" >&2
        return 1
    fi
    if [ "$want_ts" -eq 1 ] && ! grep -q '^Timestamp=' <<<"$info"; then
        echo "::error::preflight: $path has no secure timestamp" >&2
        return 1
    fi
    got="$(codesign -d --entitlements - --xml "$path" 2>/dev/null || true)"
    if grep -q 'com.apple.security.get-task-allow' <<<"$got"; then
        echo "::error::preflight: $path carries get-task-allow (notarization rejects it)" >&2
        return 1
    fi
    ent="$(entitlements_for "$path" "$app")"
    want="{}"
    [ -z "$ent" ] || want="$(plutil -convert json -o - "$ent")"
    if [ -n "$got" ]; then
        got="$(plutil -convert json -o - - <<<"$got")"
    else
        got="{}"
    fi
    if ! node -e '
        const sort = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).sort()));
        process.exit(sort(JSON.parse(process.argv[1])) === sort(JSON.parse(process.argv[2])) ? 0 : 1);
    ' "$want" "$got"; then
        echo "::error::preflight: $path carries entitlements $got, expected $want (${ent:-none})" >&2
        return 1
    fi
    echo "ok    preflight: $path (runtime$([ "$want_ts" -eq 1 ] && echo ', timestamp'), entitlements $(basename "${ent:-none}"))"
}

# preflight [--timestamp] <path>...: offline notarization preflight.
preflight() {
    local want_ts=0 target f bundle failures=0 count=0
    if [ "${1:-}" = "--timestamp" ]; then
        want_ts=1
        shift
    fi
    [ "$#" -ge 1 ] || die "usage: preflight [--timestamp] <path>..."
    for target in "$@"; do
        target="${target%/}"
        [ -e "$target" ] || die "$target not found"
        if [ -d "$target" ]; then
            [ -d "$target/Contents" ] || die "not a bundle: $target"
            while IFS= read -r -d '' f; do
                file "$f" 2>/dev/null | grep -q 'Mach-O' || continue
                count=$((count + 1))
                preflight_one "$f" "$want_ts" "$target" || failures=$((failures + 1))
            done < <(find "$target" -type f -print0)
            while IFS= read -r -d '' bundle; do
                preflight_one "$bundle" "$want_ts" "$target" || failures=$((failures + 1))
            done < <(find "$target" -mindepth 1 -type d \( \
                -name "*.framework" -o -name "*.app" -o \
                -name "*.bundle" -o -name "*.appex" -o -name "*.xpc" \) -print0)
            preflight_one "$target" "$want_ts" "$target" || failures=$((failures + 1))
        else
            file "$target" 2>/dev/null | grep -q 'Mach-O' || die "$target is not a Mach-O file"
            count=$((count + 1))
            preflight_one "$target" "$want_ts" "" || failures=$((failures + 1))
        fi
    done
    [ "$failures" -eq 0 ] || die "notarization preflight failed for $failures item(s)"
    echo "Notarization preflight passed ($count Mach-O file(s))"
}

is_presigned_helper() {
    local path="$1" app="$2" name
    [ -n "$IDENTITY" ] || return 1
    for name in "${PRESIGNED_HELPERS[@]}"; do
        [ "$path" = "$app/Contents/MacOS/$name" ] && return 0
    done
    return 1
}

resign_app() {
    local app="${1%/}" f bundle bundle_id name
    [ -d "$app/Contents" ] || die "not an app bundle: $app"
    if [ -n "$TEAM_ID" ]; then
        echo "Signing $app with the Developer ID $IDENTITY (team $TEAM_ID, hardened runtime)"
    elif [ -n "$IDENTITY" ]; then
        echo "Signing $app with the self-signed identity $IDENTITY$([ "$HARDENED" -eq 1 ] && echo ' (hardened runtime)')"
    else
        echo "Signing $app ad hoc (no signing identity configured)"
    fi

    # 1. Every Mach-O file (dylibs, executables, helpers). A failure is FATAL:
    #    a swallowed inner-sign failure is how an inconsistent,
    #    Gatekeeper-"damaged" bundle would ship while the job reports success.
    while IFS= read -r -d '' f; do
        file "$f" 2>/dev/null | grep -q 'Mach-O' || continue
        if is_presigned_helper "$f" "$app"; then
            echo "Keeping the build script's signature on $f (its digest is embedded)"
            continue
        fi
        sign_one "$f" "$app" || die "codesign failed for Mach-O file: $f"
    done < <(find "$app" -type f -print0)

    # 2. Nested bundles (frameworks, plugins, XPC services) as bundles.
    while IFS= read -r -d '' bundle; do
        sign_one "$bundle" "$app" || die "codesign failed for nested bundle: $bundle"
    done < <(find "$app" -mindepth 1 -type d \( \
        -name "*.framework" -o -name "*.app" -o \
        -name "*.bundle" -o -name "*.appex" -o -name "*.xpc" \) -print0)

    # 3. The app itself (no --deep: inner content is already signed).
    sign_one "$app" "$app" || die "codesign failed for $app"

    # 4. HARD GATE: the whole bundle must verify as consistently signed.
    echo "=== Signature verification (strict, deep) ==="
    codesign --verify --deep --strict --verbose=2 "$app" ||
        die "codesign --verify --deep --strict failed for $app: the bundle is inconsistently signed"

    # 5. Identity mode: the designated requirements must name the certificate
    #    (or the Developer ID team), under the identifiers every release uses
    #    (keychain items match both).
    if [ -n "$IDENTITY" ]; then
        bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")"
        echo "=== Designated requirements ==="
        dr_check "$app" "$bundle_id" ||
            die "the app's designated requirement does not name the signing identity"
        for name in "${PRESIGNED_HELPERS[@]}"; do
            [ -e "$app/Contents/MacOS/$name" ] || continue
            dr_check "$app/Contents/MacOS/$name" "$name" ||
                die "$name is not signed with the identity (sign it in its build script)"
        done
    fi

    # 6. Hardened runtime: the offline notarization preflight is a hard gate.
    if [ "$HARDENED" -eq 1 ]; then
        echo "=== Notarization preflight ==="
        if [ -n "$TEAM_ID" ]; then
            preflight --timestamp "$app"
        else
            preflight "$app"
        fi
    fi
}

case "${1:-}" in
--help | -h)
    usage
    exit 0
    ;;
sign)
    shift
    [ "$#" -ge 1 ] || die "usage: sign <file>..."
    enter_search_list
    for f in "$@"; do
        sign_one "$f" || die "codesign failed for $f"
    done
    ;;
sign-dmg)
    [ "$#" -eq 2 ] || die "usage: sign-dmg <image.dmg>"
    [ -n "$TEAM_ID" ] || die "sign-dmg needs a Developer ID identity (TERMIHUB_MACOS_SIGNING_TEAM_ID)"
    [ -f "$2" ] || die "$2 not found"
    enter_search_list
    codesign --force --timestamp --keychain "$KEYCHAIN" -s "$IDENTITY" "$2" ||
        die "codesign failed for $2"
    codesign --verify --strict --verbose=2 "$2" || die "codesign --verify failed for $2"
    ;;
preflight)
    shift
    preflight "$@"
    ;;
resign-app)
    [ "$#" -eq 2 ] || die "usage: resign-app <termiHub.app>"
    enter_search_list
    resign_app "$2"
    ;;
*)
    die "unknown command: ${1:-(none)} (see --help)"
    ;;
esac
