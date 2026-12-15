#!/usr/bin/env bash
#
# Temporary keychain for termiHub's self-signed macOS code-signing identity (#5545).
#
# codesign needs the identity's private key in a keychain. This helper puts it
# into a NEW, throwaway keychain file and leaves every existing keychain alone:
# it never touches the login keychain, the default keychain or the keychain
# search list (codesign is pointed at the file with --keychain), and it fails
# if either changed underneath it.
#
# Usage:
#   scripts/internal/macos-signing-keychain.sh create <keychain> <p12> <p12-password-file>
#       Create <keychain> (must not exist), import the .p12 into it for
#       /usr/bin/codesign only, and print the identity's certificate SHA-1.
#   scripts/internal/macos-signing-keychain.sh delete <keychain>
#       Delete a keychain this helper created (never a login keychain).
#   scripts/internal/macos-signing-keychain.sh ci-import
#       release.yml: decide how the macOS build is signed. Reads the secrets
#       MACOS_SIGNING_P12_BASE64 / MACOS_SIGNING_P12_PASSWORD from the
#       environment and the pin scripts/internal/macos-signing-identity.json
#       (certificateSha1 for the self-signed identity, teamId for a Developer
#       ID, #7577; never both):
#         * only one of the two secrets set -> ::error:: (partly configured)
#         * no pin              -> ad-hoc signing, with a ::notice::
#         * pin, no secret      -> ::error:: (would silently ship ad hoc again)
#         * pin, other cert     -> ::error:: (teamId: a certificate that is not
#           a Developer ID Application certificate of that team)
#         * pin, matching cert  -> keychain in $RUNNER_TEMP; exports
#           TERMIHUB_MACOS_SIGNING_IDENTITY / TERMIHUB_MACOS_SIGNING_KEYCHAIN
#           (and, for a teamId pin, TERMIHUB_MACOS_SIGNING_TEAM_ID) to
#           $GITHUB_ENV (read by the signing steps) and enabled=true (and
#           developer_id=true|false) to $GITHUB_OUTPUT.
#       MACOS_SIGNING_PIN_FILE overrides the pin file and
#       MACOS_SIGNING_KEYCHAIN_NAME the keychain's file name (local testing only).
#   --help, -h  Show this help.
#
# The keychain password is random, never printed, and only lives in this
# process. `security import` takes the .p12 password as an argument, so it is
# visible in the process list for the second the import runs.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
# Overridable so the ci-import paths can be exercised against a scratch pin.
PIN_FILE="${MACOS_SIGNING_PIN_FILE:-$SCRIPT_DIR/macos-signing-identity.json}"

usage() {
    sed -n '3,40p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

die() {
    echo "macos-signing-keychain: $*" >&2
    exit 1
}

# The user's keychain configuration; must be identical before and after.
keychain_state() {
    security list-keychains -d user
    security default-keychain -d user
}

refuse_login_keychain() {
    case "$(basename "$1")" in
    login.keychain | login.keychain-db) die "refusing to operate on a login keychain: $1" ;;
    esac
}

# populate_keychain <keychain> <keychain-password> <p12> <p12-password-file>:
# unlock, import for codesign and print the identity's SHA-1. Every step
# returns on failure explicitly (errexit does not apply under `if !`).
populate_keychain() {
    local kc="$1" kcpw="$2" p12="$3" pwfile="$4" sha1
    # Stay unlocked for 6 h (a release build), no lock on sleep.
    security set-keychain-settings -t 21600 "$kc" || return 1
    security unlock-keychain -p "$kcpw" "$kc" || return 1
    security import "$p12" -k "$kc" -f pkcs12 -P "$(cat "$pwfile")" \
        -T /usr/bin/codesign >/dev/null || return 1
    # Let codesign use the key without a UI prompt.
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s \
        -k "$kcpw" "$kc" >/dev/null || return 1
    # `find-identity` lists untrusted (self-signed) identities too, with
    # CSSMERR_TP_NOT_TRUSTED; codesign signs with them all the same.
    sha1="$(security find-identity -p codesigning "$kc" |
        sed -n 's/^ *1) \([0-9A-F]\{40\}\) .*/\1/p' | head -n 1)" || return 1
    [ -n "$sha1" ] || return 1
    echo "$sha1"
}

# create <keychain> <p12> <p12-password-file>; prints the certificate SHA-1.
create_keychain() {
    local kc="$1" p12="$2" pwfile="$3" before after kcpw sha1
    refuse_login_keychain "$kc"
    case "$kc" in
    /*) ;;
    *) die "keychain path must be absolute: $kc" ;;
    esac
    [ ! -e "$kc" ] || die "$kc already exists"
    [ -f "$p12" ] || die "$p12 not found"
    [ -f "$pwfile" ] || die "$pwfile not found"
    before="$(keychain_state)"

    kcpw="$(openssl rand -hex 24)"
    security create-keychain -p "$kcpw" "$kc" >/dev/null
    # From here on a failure removes the half-built keychain again.
    if ! sha1="$(populate_keychain "$kc" "$kcpw" "$p12" "$pwfile")"; then
        security delete-keychain "$kc" 2>/dev/null || true
        die "could not import $p12 into $kc (wrong password, or no code-signing identity in it?)"
    fi

    after="$(keychain_state)"
    if [ "$before" != "$after" ]; then
        security delete-keychain "$kc" 2>/dev/null || true
        die "the keychain search list or default keychain changed; aborting"
    fi
    echo "$sha1" | tr '[:upper:]' '[:lower:]'
}

delete_keychain() {
    local kc="$1"
    refuse_login_keychain "$kc"
    [ -e "$kc" ] || return 0
    security delete-keychain "$kc"
}

# developer_id_cert <keychain> <sha1> <team-id>: the identity is an Apple
# Developer ID Application certificate of <team-id> (subject OU and CN, issuer).
# Apple's notarization and the Gatekeeper gate check the chain itself; this
# catches the wrong certificate (another team, an Apple Development or a
# self-signed one) before anything is signed.
developer_id_cert() {
    local kc="$1" sha1="$2" team="$3" pem subject issuer
    pem="$(security find-certificate -a -Z -p "$kc" | awk -v want="$sha1" '
        /^SHA-1 hash:/ { hit = (tolower($3) == want) }
        hit && /-----BEGIN CERTIFICATE-----/ { on = 1 }
        on { print }
        hit && /-----END CERTIFICATE-----/ { exit }
    ')"
    [ -n "$pem" ] || return 1
    subject="$(openssl x509 -noout -subject -nameopt RFC2253 <<<"$pem")" || return 1
    issuer="$(openssl x509 -noout -issuer -nameopt RFC2253 <<<"$pem")" || return 1
    echo "certificate: $subject"
    echo "issued by:   $issuer"
    grep -Eq "(^subject= ?|,)OU=$team(,|$)" <<<"$subject" || return 1
    grep -Eq "(^subject= ?|,)CN=Developer ID Application: .*\($team\)" <<<"$subject" || return 1
    grep -Eq "(^issuer= ?|,)CN=Developer ID Certification Authority(,|$)" <<<"$issuer" || return 1
}

ci_import() {
    local pinned team sha1 have_p12 have_pw kc
    : "${GITHUB_ENV:?ci-import runs in GitHub Actions (GITHUB_ENV unset)}"
    : "${GITHUB_OUTPUT:?ci-import runs in GitHub Actions (GITHUB_OUTPUT unset)}"
    : "${RUNNER_TEMP:?ci-import runs in GitHub Actions (RUNNER_TEMP unset)}"
    kc="${MACOS_SIGNING_KEYCHAIN_NAME:-termihub-signing.keychain-db}"
    case "$kc" in
    */*) die "MACOS_SIGNING_KEYCHAIN_NAME must be a file name, not a path" ;;
    *.keychain-db) ;;
    *) die "MACOS_SIGNING_KEYCHAIN_NAME must end in .keychain-db" ;;
    esac
    kc="$RUNNER_TEMP/$kc"
    pinned="$(node "$SCRIPT_DIR/macos-signing.mjs" pinned --file "$PIN_FILE")"
    team="$(node "$SCRIPT_DIR/macos-signing.mjs" pinned-team --file "$PIN_FILE")"
    # All or none: one secret without the other is a half-done setup.
    have_p12=0
    have_pw=0
    [ -z "${MACOS_SIGNING_P12_BASE64:-}" ] || have_p12=1
    [ -z "${MACOS_SIGNING_P12_PASSWORD:-}" ] || have_pw=1
    if [ "$have_p12" != "$have_pw" ]; then
        echo "::error::Only one of the MACOS_SIGNING_P12_BASE64 / MACOS_SIGNING_P12_PASSWORD secrets is set. Set both or neither (docs/contributing.md -> 'macOS Signing Identity')."
        return 1
    fi
    if [ -n "$pinned" ] && [ -n "$team" ]; then
        echo "::error::scripts/internal/macos-signing-identity.json pins both a certificate ($pinned) and a Developer ID team ($team). Pin one: teamId for a Developer ID, certificateSha1 for the self-signed identity."
        return 1
    fi
    if [ -z "$pinned" ] && [ -z "$team" ]; then
        echo "::notice::No macOS signing identity pinned in scripts/internal/macos-signing-identity.json: this build is ad-hoc signed, so macOS keychain access does not survive updates. Set it up with scripts/internal/setup-macos-signing-identity.sh (maintainer, see docs/contributing.md -> 'macOS signing identity')."
        echo "enabled=false" >>"$GITHUB_OUTPUT"
        return 0
    fi
    if [ -z "${MACOS_SIGNING_P12_BASE64:-}" ] || [ -z "${MACOS_SIGNING_P12_PASSWORD:-}" ]; then
        echo "::error::scripts/internal/macos-signing-identity.json pins ${pinned:+certificate $pinned}${team:+the Developer ID team $team}, but the MACOS_SIGNING_P12_BASE64 / MACOS_SIGNING_P12_PASSWORD secrets are missing. An ad-hoc build would make every installed copy lose its keychain access. Run scripts/internal/setup-macos-signing-identity.sh (maintainer) - see docs/contributing.md -> 'macOS signing identity'."
        return 1
    fi
    # The decoded .p12 and its password exist only until the import is done.
    CI_WORK="$(mktemp -d "$RUNNER_TEMP/macos-signing.XXXXXX")"
    trap 'find "$CI_WORK" -type f -exec rm -P {} + 2>/dev/null; rm -rf "$CI_WORK"' EXIT
    (
        umask 077
        printf '%s' "$MACOS_SIGNING_P12_BASE64" | base64 --decode >"$CI_WORK/identity.p12"
        printf '%s' "$MACOS_SIGNING_P12_PASSWORD" >"$CI_WORK/password"
    )
    sha1="$(create_keychain "$kc" \
        "$CI_WORK/identity.p12" "$CI_WORK/password")"
    if [ -n "$team" ]; then
        if ! developer_id_cert "$kc" "$sha1" "$team"; then
            delete_keychain "$kc"
            echo "::error::The MACOS_SIGNING_P12_BASE64 secret holds certificate $sha1, which is not a Developer ID Application certificate of the pinned team $team (scripts/internal/macos-signing-identity.json). Signing with another team would make every installed copy lose its keychain access, and notarization would fail."
            return 1
        fi
    elif [ "$sha1" != "$pinned" ]; then
        delete_keychain "$kc"
        echo "::error::The MACOS_SIGNING_P12_BASE64 secret holds certificate $sha1, but scripts/internal/macos-signing-identity.json pins $pinned. Signing with another certificate would make every installed copy lose its keychain access."
        return 1
    fi
    {
        echo "TERMIHUB_MACOS_SIGNING_IDENTITY=$sha1"
        echo "TERMIHUB_MACOS_SIGNING_KEYCHAIN=$kc"
        [ -z "$team" ] || echo "TERMIHUB_MACOS_SIGNING_TEAM_ID=$team"
    } >>"$GITHUB_ENV"
    {
        echo "enabled=true"
        echo "developer_id=$([ -n "$team" ] && echo true || echo false)"
    } >>"$GITHUB_OUTPUT"
    if [ -n "$team" ]; then
        echo "macOS signing identity imported: Developer ID certificate $sha1 of team $team (pinned)."
    else
        echo "macOS signing identity imported: certificate $sha1 (pinned)."
    fi
}

case "${1:-}" in
--help | -h)
    usage
    exit 0
    ;;
create)
    [ "$#" -eq 4 ] || die "usage: create <keychain> <p12> <p12-password-file>"
    create_keychain "$2" "$3" "$4"
    ;;
delete)
    [ "$#" -eq 2 ] || die "usage: delete <keychain>"
    delete_keychain "$2"
    ;;
ci-import)
    [ "$#" -eq 1 ] || die "ci-import takes no arguments"
    cd "$REPO_ROOT"
    ci_import
    ;;
*)
    die "unknown command: ${1:-(none)} (see --help)"
    ;;
esac
