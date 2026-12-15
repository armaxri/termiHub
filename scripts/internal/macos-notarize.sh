#!/usr/bin/env bash
#
# Apple notarization for Developer ID signed macOS releases (#7577).
#
# Dormant until the maintainer pins a Developer ID team in
# scripts/internal/macos-signing-identity.json (teamId) and adds the App Store
# Connect API key secrets to the macos-signing environment. Until then
# `ci-setup` reports enabled=false and release.yml signs exactly as before.
#
# Usage:
#   scripts/internal/macos-notarize.sh ci-setup
#       release.yml (sign-macos-app): decide whether the build is notarized.
#       Reads the secrets APPLE_API_KEY_P8_BASE64 (the base64 of the .p8 key
#       file), APPLE_API_KEY_ID and APPLE_API_ISSUER from the environment and
#       the teamId pin (MACOS_SIGNING_PIN_FILE overrides the pin file, local
#       testing only). All or none (fail closed):
#         * no secret, no teamId     -> enabled=false (not notarized)
#         * some secrets, not all    -> ::error::
#         * all secrets, no teamId   -> ::error:: (nothing to notarize with)
#         * teamId, a secret missing -> ::error:: (would ship un-notarized)
#         * teamId, all secrets      -> writes the key to $RUNNER_TEMP (0600),
#           exports TERMIHUB_MACOS_NOTARY_KEY / _KEY_ID / _ISSUER to
#           $GITHUB_ENV and enabled=true to $GITHUB_OUTPUT.
#   scripts/internal/macos-notarize.sh submit <file>
#       Submit a .zip, .dmg or .pkg with `xcrun notarytool submit --wait`
#       (API key from TERMIHUB_MACOS_NOTARY_*). Anything but "Accepted"
#       prints Apple's notary log and fails.
#   scripts/internal/macos-notarize.sh staple <path>
#       `xcrun stapler staple` then `xcrun stapler validate` (.app or .dmg).
#   scripts/internal/macos-notarize.sh staple-check <path>
#       `xcrun stapler validate` only: the ticket is stapled.
#   scripts/internal/macos-notarize.sh cleanup <key-file>
#       Overwrite and remove the key file ci-setup wrote.
#   --help, -h  Show this help.
#
# TERMIHUB_MACOS_XCRUN (an absolute path) replaces xcrun, so the CI smoke can
# drive submit/staple with a stand-in for Apple's service. It cannot make a
# build pass: sign-app's Gatekeeper assessment of a notarized build and the
# release smoke run the real spctl, which only accepts a real ticket.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PIN_FILE="${MACOS_SIGNING_PIN_FILE:-$SCRIPT_DIR/macos-signing-identity.json}"
SECRETS=(APPLE_API_KEY_P8_BASE64 APPLE_API_KEY_ID APPLE_API_ISSUER)

usage() {
    sed -n '3,39p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

die() {
    echo "::error::macos-notarize: $*" >&2
    exit 1
}

xcrun_tool() {
    local tool="${TERMIHUB_MACOS_XCRUN:-}"
    if [ -z "$tool" ]; then
        echo xcrun
        return 0
    fi
    case "$tool" in
    /*) ;;
    *) die "TERMIHUB_MACOS_XCRUN must be an absolute path: $tool" ;;
    esac
    [ -x "$tool" ] || die "TERMIHUB_MACOS_XCRUN is not executable: $tool"
    echo "::warning::macos-notarize: using the stand-in $tool instead of xcrun" >&2
    echo "$tool"
}

# require_credentials: the API-key credentials ci-setup exported.
require_credentials() {
    [ -n "${TERMIHUB_MACOS_NOTARY_KEY:-}" ] || die "TERMIHUB_MACOS_NOTARY_KEY is not set (run ci-setup)"
    [ -n "${TERMIHUB_MACOS_NOTARY_KEY_ID:-}" ] || die "TERMIHUB_MACOS_NOTARY_KEY_ID is not set"
    [ -n "${TERMIHUB_MACOS_NOTARY_ISSUER:-}" ] || die "TERMIHUB_MACOS_NOTARY_ISSUER is not set"
    [ -f "$TERMIHUB_MACOS_NOTARY_KEY" ] || die "$TERMIHUB_MACOS_NOTARY_KEY not found"
}

# json_field <json> <field>: a top-level string field of notarytool's JSON.
json_field() {
    node -e '
        let v = "";
        try { v = String(JSON.parse(process.argv[1])[process.argv[2]] ?? ""); } catch {}
        process.stdout.write(v);
    ' "$1" "$2"
}

ci_setup() {
    local team set=0 name key_file
    : "${GITHUB_ENV:?ci-setup runs in GitHub Actions (GITHUB_ENV unset)}"
    : "${GITHUB_OUTPUT:?ci-setup runs in GitHub Actions (GITHUB_OUTPUT unset)}"
    : "${RUNNER_TEMP:?ci-setup runs in GitHub Actions (RUNNER_TEMP unset)}"
    team="$(node "$SCRIPT_DIR/macos-signing.mjs" pinned-team --file "$PIN_FILE")"
    for name in "${SECRETS[@]}"; do
        [ -z "${!name:-}" ] || set=$((set + 1))
    done
    if [ "$set" -ne 0 ] && [ "$set" -ne "${#SECRETS[@]}" ]; then
        echo "::error::Only $set of the ${#SECRETS[@]} notarization secrets (${SECRETS[*]}) are set. Set all of them or none (docs/contributing.md -> 'Developer ID signing and notarization')."
        return 1
    fi
    if [ "$set" -eq 0 ] && [ -z "$team" ]; then
        echo "Notarization: off (no Developer ID pinned, no notarization secrets)."
        echo "enabled=false" >>"$GITHUB_OUTPUT"
        return 0
    fi
    if [ -z "$team" ]; then
        echo "::error::The notarization secrets are set, but scripts/internal/macos-signing-identity.json pins no Developer ID team (teamId). Pin it, or remove the secrets."
        return 1
    fi
    if [ "$set" -eq 0 ]; then
        echo "::error::scripts/internal/macos-signing-identity.json pins the Developer ID team $team, but the notarization secrets (${SECRETS[*]}) are missing. A Developer ID build that is not notarized would still be blocked by Gatekeeper."
        return 1
    fi
    echo "$APPLE_API_KEY_ID" | grep -Eq '^[A-Z0-9]{10}$' ||
        die "APPLE_API_KEY_ID is not an App Store Connect key ID (10 upper-case letters/digits)"
    echo "$APPLE_API_ISSUER" | grep -Eq '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' ||
        die "APPLE_API_ISSUER is not an App Store Connect issuer ID (a UUID)"
    mkdir -p "$RUNNER_TEMP/notary"
    chmod 700 "$RUNNER_TEMP/notary"
    key_file="$RUNNER_TEMP/notary/AuthKey_$APPLE_API_KEY_ID.p8"
    (
        umask 077
        printf '%s' "$APPLE_API_KEY_P8_BASE64" | base64 --decode >"$key_file"
    ) || die "APPLE_API_KEY_P8_BASE64 is not valid base64"
    if ! grep -q -- '-----BEGIN PRIVATE KEY-----' "$key_file"; then
        rm -P "$key_file" 2>/dev/null || rm -f "$key_file"
        die "APPLE_API_KEY_P8_BASE64 does not decode to a .p8 private key"
    fi
    {
        echo "TERMIHUB_MACOS_NOTARY_KEY=$key_file"
        echo "TERMIHUB_MACOS_NOTARY_KEY_ID=$APPLE_API_KEY_ID"
        echo "TERMIHUB_MACOS_NOTARY_ISSUER=$APPLE_API_ISSUER"
    } >>"$GITHUB_ENV"
    echo "enabled=true" >>"$GITHUB_OUTPUT"
    echo "Notarization: on (Developer ID team $team, App Store Connect key $APPLE_API_KEY_ID)."
}

submit() {
    local file="$1" xc out rc=0 id status creds
    [ -f "$file" ] || die "$file not found"
    case "$file" in
    *.zip | *.dmg | *.pkg) ;;
    *) die "notarytool takes a .zip, .dmg or .pkg: $file" ;;
    esac
    require_credentials
    xc="$(xcrun_tool)"
    creds=(--key "$TERMIHUB_MACOS_NOTARY_KEY" --key-id "$TERMIHUB_MACOS_NOTARY_KEY_ID"
        --issuer "$TERMIHUB_MACOS_NOTARY_ISSUER")
    echo "Submitting $file for notarization (waits for Apple's verdict)..."
    out="$("$xc" notarytool submit "$file" "${creds[@]}" --wait --timeout 2h \
        --output-format json)" || rc=$?
    printf '%s\n' "$out"
    id="$(json_field "$out" id)"
    status="$(json_field "$out" status)"
    if [ "$rc" -eq 0 ] && [ "$status" = "Accepted" ]; then
        echo "Notarization accepted: $file (submission $id)"
        return 0
    fi
    echo "::error::macos-notarize: notarization of $file ended as '${status:-unknown}' (exit $rc)" >&2
    if [ -n "$id" ]; then
        echo "=== Notary log for submission $id ===" >&2
        "$xc" notarytool log "$id" "${creds[@]}" >&2 || echo "(could not fetch the notary log)" >&2
    fi
    exit 1
}

staple() {
    local path="${1%/}" xc
    [ -e "$path" ] || die "$path not found"
    xc="$(xcrun_tool)"
    "$xc" stapler staple "$path" || die "stapler staple failed for $path"
    "$xc" stapler validate "$path" || die "stapler validate failed for $path"
    echo "Stapled the notarization ticket to $path"
}

staple_check() {
    local path="${1%/}" xc
    [ -e "$path" ] || die "$path not found"
    xc="$(xcrun_tool)"
    "$xc" stapler validate "$path" || die "$path carries no valid notarization ticket"
}

cleanup() {
    local key="$1"
    case "$(basename "$key")" in
    AuthKey_*.p8) ;;
    *) die "refusing to remove $key (not an AuthKey_*.p8 file)" ;;
    esac
    [ -e "$key" ] || return 0
    rm -P "$key" 2>/dev/null || rm -f "$key"
    echo "Removed the notarization key file."
}

case "${1:-}" in
--help | -h)
    usage
    exit 0
    ;;
ci-setup)
    [ "$#" -eq 1 ] || die "ci-setup takes no arguments"
    ci_setup
    ;;
submit)
    [ "$#" -eq 2 ] || die "usage: submit <file>"
    submit "$2"
    ;;
staple)
    [ "$#" -eq 2 ] || die "usage: staple <path>"
    staple "$2"
    ;;
staple-check)
    [ "$#" -eq 2 ] || die "usage: staple-check <path>"
    staple_check "$2"
    ;;
cleanup)
    [ "$#" -eq 2 ] || die "usage: cleanup <key-file>"
    cleanup "$2"
    ;;
*)
    die "unknown command: ${1:-(none)} (see --help)"
    ;;
esac
