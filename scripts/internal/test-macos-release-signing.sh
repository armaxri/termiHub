#!/usr/bin/env bash
#
# Local dry run of release.yml's isolated macOS signing phases (#5781), with a
# THROWAWAY identity in a temporary keychain, on a fake app.
#
# It walks the four phases the release takes, with the real helper scripts:
#   1. build:  compiles two tiny helpers (cc -g + dsymutil), ad-hoc signs them
#      under their installed names as build-rdp-sidecar.sh / build-plugin-runner.sh
#      do, and stages their debug symbols (debug-symbols.mjs stage);
#   2. sign-macos-helpers: `macos-signing-keychain.sh ci-import` (no pin ->
#      ad hoc + ::notice::, pin without secret -> ::error::, pin + matching
#      secret -> identity) and `macos-release-signing.sh sign-helpers`;
#   3. build-app: `stage-helpers` (digest-checked), then a fake termihub that
#      embeds both helpers' SHA-256 as crates/core/build.rs does, a nested dylib, and
#      a Tauri-like DMG (the .app + an Applications link);
#   4. sign-macos-app: `sign-app` (re-sign, helper digests, DR checks, debug
#      symbols, DMG swap, updater .app.tar.gz).
# Once with the identity, once ad hoc, and once with the identity under the
# hardened runtime with the per-binary entitlements (#7577): the notarization
# preflight, the app and helpers still start, and the plugin runner still loads
# a plugin library signed by someone else (library validation is off for it,
# and only for it). Plus the refusals (tampered helper, wrong digest,
# unexpected file) and the Developer ID decisions: ci-import with a teamId pin
# (a stand-in "Developer ID" certificate from a throwaway CA), the all-or-none
# rules of the signing and notarization secrets, and macos-notarize.sh
# submit/staple against a stand-in xcrun (Accepted, and Invalid with its log).
# Apple's own service is the one part it cannot run. The identity and keychain live in a mktemp
# directory and are deleted on exit; the login keychain, the default keychain
# and the keychain search list are never touched, and the run fails if either
# changed. Nothing is uploaded and nothing in the repository is written.
#
# Usage:
#   scripts/internal/test-macos-release-signing.sh [--keep]
#       --keep      leave the work directory (printed) for inspection; the
#                   keychain is deleted regardless.
#   --help, -h  Show this help.
#
# macOS only (codesign, security, hdiutil, cc, dsymutil, openssl, node).
# check-script-headless.sh runs it on macOS and skips it elsewhere.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SIGN="$SCRIPT_DIR/macos-release-signing.sh"
KEYCHAIN_TOOL="$SCRIPT_DIR/macos-signing-keychain.sh"
SIGNING_TOOL="$SCRIPT_DIR/macos-signing.mjs"
SYMBOLS_TOOL="$SCRIPT_DIR/debug-symbols.mjs"
CODESIGN_TOOL="$SCRIPT_DIR/macos-codesign.sh"
NOTARIZE_TOOL="$SCRIPT_DIR/macos-notarize.sh"
BUNDLE_ID="com.termihub.selftest"
# Throwaway keychains get a neutral name, never the release one.
export MACOS_SIGNING_KEYCHAIN_NAME=selftest-signing.keychain-db
TEAM="SELFTEST99"

usage() {
    sed -n '3,39p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

KEEP=0
case "${1:-}" in
--help | -h)
    usage
    exit 0
    ;;
--keep) KEEP=1 ;;
"") ;;
*)
    echo "unknown argument: $1 (see --help)" >&2
    exit 2
    ;;
esac

[ "$(uname -s)" = "Darwin" ] || {
    echo "test-macos-release-signing: macOS only" >&2
    exit 2
}
for tool in codesign security hdiutil cc dsymutil openssl node shasum; do
    command -v "$tool" >/dev/null 2>&1 || {
        echo "test-macos-release-signing: $tool not found" >&2
        exit 2
    }
done

case "$(uname -m)" in
arm64) TARGET="aarch64-apple-darwin" ;;
*) TARGET="x86_64-apple-darwin" ;;
esac

W="$(mktemp -d)"
KC_STATE_BEFORE="$(security list-keychains -d user; security default-keychain -d user)"
failures=0
cleanup() {
    for kc in "$W"/runner-*/"$MACOS_SIGNING_KEYCHAIN_NAME"; do
        [ -e "$kc" ] && bash "$KEYCHAIN_TOOL" delete "$kc" || true
    done
    for m in "$W"/*/mount "$W"/*/*/mount; do
        [ -d "$m" ] && hdiutil detach "$m" -quiet >/dev/null 2>&1 || true
    done
    if [ "$KEEP" -eq 1 ]; then
        echo "work directory kept: $W"
    else
        rm -rf "$W"
    fi
}
trap cleanup EXIT

ok() { echo "ok    macOS release signing: $1"; }
skip() { echo "skip  macOS release signing: $1"; }
fail() {
    echo "::error::macOS release signing: $1"
    failures=$((failures + 1))
}
step() { # <description> <command...>: expect exit 0
    local desc="$1" out
    shift
    if out="$("$@" 2>&1)"; then
        ok "$desc"
    else
        fail "$desc failed (exit $?)"
        printf '%s\n' "$out" | sed 's/^/    | /'
    fi
}
refuse() { # <description> <command...>: expect a non-zero exit
    local desc="$1"
    shift
    if "$@" >/dev/null 2>&1; then
        fail "$desc succeeded but must be refused"
    else
        ok "$desc (refused)"
    fi
}
sha() { shasum -a 256 "$1" | cut -c1-64; }

# --- A throwaway identity (as setup-macos-signing-identity.sh makes it) ---
mkdir -p "$W/id"
cat >"$W/id/cert.cnf" <<'EOF'
[req]
distinguished_name = dn
prompt = no
x509_extensions = ext
[dn]
CN = release-signing selftest (throwaway)
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
subjectKeyIdentifier = hash
EOF
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 2 -config "$W/id/cert.cnf" \
    -keyout "$W/id/key.pem" -out "$W/id/cert.pem" 2>/dev/null
openssl rand -hex 16 | tr -d '\n' >"$W/id/password"
openssl pkcs12 -export -inkey "$W/id/key.pem" -in "$W/id/cert.pem" -name selftest \
    -out "$W/id/identity.p12" -passout "file:$W/id/password" \
    -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1
CERT_SHA1="$(openssl x509 -in "$W/id/cert.pem" -noout -fingerprint -sha1 |
    sed 's/^.*=//; s/://g' | tr '[:upper:]' '[:lower:]')"
printf '{"certificateSha1":"%s","subject":"selftest","teamId":""}\n' "$CERT_SHA1" >"$W/id/pin.json"
printf '{"certificateSha1":"","subject":"","teamId":""}\n' >"$W/id/no-pin.json"
printf '{"certificateSha1":"","subject":"","teamId":"%s"}\n' "$TEAM" >"$W/id/team-pin.json"
printf '{"certificateSha1":"%s","subject":"","teamId":"%s"}\n' "$CERT_SHA1" "$TEAM" \
    >"$W/id/both-pin.json"

# ci_import <runner-dir> <pin-file> [VAR=value...]: run ci-import like the
# workflow step does, with $RUNNER_TEMP / $GITHUB_ENV / $GITHUB_OUTPUT in
# <runner-dir>.
ci_import() {
    local dir="$1" pin="$2"
    shift 2
    mkdir -p "$dir"
    : >"$dir/env"
    : >"$dir/output"
    env -u MACOS_SIGNING_P12_BASE64 -u MACOS_SIGNING_P12_PASSWORD \
        -u APPLE_API_KEY_P8_BASE64 -u APPLE_API_KEY_ID -u APPLE_API_ISSUER \
        RUNNER_TEMP="$dir" GITHUB_ENV="$dir/env" GITHUB_OUTPUT="$dir/output" \
        MACOS_SIGNING_PIN_FILE="$pin" "$@" bash "$KEYCHAIN_TOOL" ci-import
}
P12_B64="$(base64 <"$W/id/identity.p12" | tr -d '\n')"
P12_PW="$(cat "$W/id/password")"

# --- Phase 2 decision paths (the ones release.yml keeps) ---
if out="$(ci_import "$W/runner-nopin" "$W/id/no-pin.json" 2>&1)" &&
    grep -q '^::notice::No macOS signing identity pinned' <<<"$out" &&
    grep -qx 'enabled=false' "$W/runner-nopin/output" && [ ! -s "$W/runner-nopin/env" ]; then
    ok "ci-import without a pin: ad hoc with a ::notice::"
else
    fail "ci-import without a pin did not fall back to ad hoc with a ::notice::"
fi
if out="$(ci_import "$W/runner-nosecret" "$W/id/pin.json" 2>&1)"; then
    fail "ci-import with a pin but no secret succeeded"
elif grep -q '^::error::.*secrets are missing' <<<"$out"; then
    ok "ci-import with a pin but no secret: ::error:: (refused)"
else
    fail "ci-import with a pin but no secret failed without the ::error::"
fi
step "ci-import with a pin and the matching secret" ci_import "$W/runner-id" "$W/id/pin.json" \
    MACOS_SIGNING_P12_BASE64="$P12_B64" MACOS_SIGNING_P12_PASSWORD="$P12_PW"
IDENTITY="$(sed -n 's/^TERMIHUB_MACOS_SIGNING_IDENTITY=//p' "$W/runner-id/env")"
KEYCHAIN="$(sed -n 's/^TERMIHUB_MACOS_SIGNING_KEYCHAIN=//p' "$W/runner-id/env")"
if [ "$IDENTITY" = "$CERT_SHA1" ] && [ -f "$KEYCHAIN" ]; then
    ok "ci-import exported the pinned identity and its temporary keychain"
else
    fail "ci-import did not export TERMIHUB_MACOS_SIGNING_IDENTITY/_KEYCHAIN"
fi

# --- Developer ID decisions (#7577) ---
# refuse_with <description> <error-regex> <command...>: non-zero exit and the
# ::error:: line that names why.
refuse_with() {
    local desc="$1" re="$2" out
    shift 2
    if out="$("$@" 2>&1)"; then
        fail "$desc succeeded but must be refused"
    elif grep -Eq "$re" <<<"$out"; then
        ok "$desc (refused)"
    else
        fail "$desc failed without the expected error ($re)"
        printf '%s\n' "$out" | sed 's/^/    | /'
    fi
}
refuse_with "ci-import with only the .p12 secret" '^::error::Only one of' \
    ci_import "$W/runner-half" "$W/id/no-pin.json" MACOS_SIGNING_P12_BASE64="$P12_B64"
refuse_with "ci-import with only the .p12 password" '^::error::Only one of' \
    ci_import "$W/runner-half2" "$W/id/pin.json" MACOS_SIGNING_P12_PASSWORD="$P12_PW"
refuse_with "ci-import with a certificate and a team pinned" '^::error::.*pins both' \
    ci_import "$W/runner-both" "$W/id/both-pin.json" \
    MACOS_SIGNING_P12_BASE64="$P12_B64" MACOS_SIGNING_P12_PASSWORD="$P12_PW"
refuse_with "ci-import with a team pin but no secret" '^::error::.*Developer ID team.*secrets are missing' \
    ci_import "$W/runner-team-nosecret" "$W/id/team-pin.json"
# Its own self-signed identity, never the one the signing phases use: this
# import lands in a second keychain that is deleted on refusal, and deleting a
# keychain that holds the same private key made codesign report "no identity
# found" for the first keychain's copy on the macOS 15 runner (#7577).
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 2 -config "$W/id/cert.cnf" \
    -keyout "$W/id/other-key.pem" -out "$W/id/other-cert.pem" 2>/dev/null
openssl pkcs12 -export -inkey "$W/id/other-key.pem" -in "$W/id/other-cert.pem" -name selftest-other \
    -out "$W/id/other.p12" -passout "file:$W/id/password" \
    -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1
OTHER_B64="$(base64 <"$W/id/other.p12" | tr -d '\n')"
refuse_with "ci-import with a team pin and a self-signed certificate" \
    '^::error::.*not a Developer ID Application certificate' \
    ci_import "$W/runner-team-selfsigned" "$W/id/team-pin.json" \
    MACOS_SIGNING_P12_BASE64="$OTHER_B64" MACOS_SIGNING_P12_PASSWORD="$P12_PW"

# A stand-in "Developer ID Application" certificate: issued by a throwaway CA
# with the Developer ID CA's name, subject OU = the team. ci-import checks
# names; Apple's chain is checked by notarization and Gatekeeper.
mkdir -p "$W/devid"
cat >"$W/devid/ca.cnf" <<'EOF'
[req]
distinguished_name = dn
prompt = no
x509_extensions = ext
[dn]
CN = Developer ID Certification Authority
OU = Selftest Certification Authority
O = Selftest
[ext]
basicConstraints = critical,CA:true
keyUsage = critical,keyCertSign
EOF
cat >"$W/devid/leaf.cnf" <<EOF
[req]
distinguished_name = dn
prompt = no
[dn]
CN = Developer ID Application: Selftest ($TEAM)
OU = $TEAM
O = Selftest
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF
(
    cd "$W/devid"
    openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 2 -config ca.cnf \
        -keyout ca.key -out ca.pem 2>/dev/null
    openssl req -new -newkey rsa:2048 -nodes -sha256 -config leaf.cnf \
        -keyout leaf.key -out leaf.csr 2>/dev/null
    openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 2 \
        -sha256 -extfile leaf.cnf -extensions ext -out leaf.pem 2>/dev/null
    openssl pkcs12 -export -inkey leaf.key -in leaf.pem -name devid-selftest \
        -out identity.p12 -passout "file:$W/id/password" \
        -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1
)
DEVID_B64="$(base64 <"$W/devid/identity.p12" | tr -d '\n')"
step "ci-import with a team pin and a Developer ID certificate of that team" \
    ci_import "$W/runner-devid" "$W/id/team-pin.json" \
    MACOS_SIGNING_P12_BASE64="$DEVID_B64" MACOS_SIGNING_P12_PASSWORD="$P12_PW"
if grep -qx "TERMIHUB_MACOS_SIGNING_TEAM_ID=$TEAM" "$W/runner-devid/env" &&
    grep -qx 'developer_id=true' "$W/runner-devid/output" &&
    grep -q '^TERMIHUB_MACOS_SIGNING_IDENTITY=' "$W/runner-devid/env"; then
    ok "ci-import exported the Developer ID identity and its team"
else
    fail "ci-import did not export TERMIHUB_MACOS_SIGNING_TEAM_ID / developer_id=true"
fi
if grep -q 'TEAM_ID' "$W/runner-id/env" || ! grep -qx 'developer_id=false' "$W/runner-id/output"; then
    fail "ci-import with a certificate pin exported a team"
else
    ok "ci-import with a certificate pin stays in the self-signed mode"
fi
printf '{"certificateSha1":"","subject":"","teamId":"OTHER00000"}\n' >"$W/id/other-team-pin.json"
refuse_with "ci-import with a Developer ID certificate of another team" \
    '^::error::.*not a Developer ID Application certificate of the pinned team OTHER00000' \
    ci_import "$W/runner-devid-other" "$W/id/other-team-pin.json" \
    MACOS_SIGNING_P12_BASE64="$DEVID_B64" MACOS_SIGNING_P12_PASSWORD="$P12_PW"

# --- Notarization setup: all or none (#7577) ---
# notary_setup <runner-dir> <pin-file> [VAR=value...]
notary_setup() {
    local dir="$1" pin="$2"
    shift 2
    mkdir -p "$dir"
    : >"$dir/env"
    : >"$dir/output"
    env -u APPLE_API_KEY_P8_BASE64 -u APPLE_API_KEY_ID -u APPLE_API_ISSUER \
        RUNNER_TEMP="$dir" GITHUB_ENV="$dir/env" GITHUB_OUTPUT="$dir/output" \
        MACOS_SIGNING_PIN_FILE="$pin" "$@" bash "$NOTARIZE_TOOL" ci-setup
}
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$W/id/AuthKey.p8" 2>/dev/null
P8_B64="$(base64 <"$W/id/AuthKey.p8" | tr -d '\n')"
KEY_ID="SELFTEST00"
ISSUER="00000000-1111-2222-3333-444444444444"
if notary_setup "$W/runner-n-off" "$W/id/no-pin.json" >/dev/null 2>&1 &&
    grep -qx 'enabled=false' "$W/runner-n-off/output" && [ ! -s "$W/runner-n-off/env" ]; then
    ok "notarization ci-setup without secrets or team: off, nothing exported"
else
    fail "notarization ci-setup without secrets or team did not stay off"
fi
refuse_with "notarization ci-setup with two of three secrets" '^::error::Only 2 of the 3' \
    notary_setup "$W/runner-n-half" "$W/id/team-pin.json" \
    APPLE_API_KEY_P8_BASE64="$P8_B64" APPLE_API_KEY_ID="$KEY_ID"
refuse_with "notarization ci-setup with secrets but no team pinned" '^::error::.*pins no Developer ID team' \
    notary_setup "$W/runner-n-noteam" "$W/id/pin.json" \
    APPLE_API_KEY_P8_BASE64="$P8_B64" APPLE_API_KEY_ID="$KEY_ID" APPLE_API_ISSUER="$ISSUER"
refuse_with "notarization ci-setup with a team pinned but no secrets" '^::error::.*notarization secrets.*are missing' \
    notary_setup "$W/runner-n-nosecret" "$W/id/team-pin.json"
refuse_with "notarization ci-setup with a malformed key ID" 'APPLE_API_KEY_ID is not' \
    notary_setup "$W/runner-n-badid" "$W/id/team-pin.json" \
    APPLE_API_KEY_P8_BASE64="$P8_B64" APPLE_API_KEY_ID="bad" APPLE_API_ISSUER="$ISSUER"
step "notarization ci-setup with a team and all three secrets" \
    notary_setup "$W/runner-n-on" "$W/id/team-pin.json" \
    APPLE_API_KEY_P8_BASE64="$P8_B64" APPLE_API_KEY_ID="$KEY_ID" APPLE_API_ISSUER="$ISSUER"
NOTARY_KEY="$(sed -n 's/^TERMIHUB_MACOS_NOTARY_KEY=//p' "$W/runner-n-on/env")"
if [ -f "$NOTARY_KEY" ] && [ "$(stat -f '%Lp' "$NOTARY_KEY")" = 600 ] &&
    cmp -s "$NOTARY_KEY" "$W/id/AuthKey.p8" && grep -qx 'enabled=true' "$W/runner-n-on/output"; then
    ok "notarization ci-setup wrote the key file (0600) and exported its path"
else
    fail "notarization ci-setup did not write the key file as expected"
fi

# --- notarytool / stapler against a stand-in xcrun ---
# The stand-in answers like notarytool's JSON output: STANDIN_STATUS decides
# the verdict, and it logs every call so the test can see what was asked.
cat >"$W/id/xcrun" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$STANDIN_LOG"
case "$1 $2" in
"notarytool submit")
    printf '{"id":"11111111-2222-3333-4444-555555555555","status":"%s","message":"stand-in"}\n' \
        "$STANDIN_STATUS"
    [ "$STANDIN_STATUS" = Accepted ]
    ;;
"notarytool log") echo '{"issues":[{"message":"stand-in: The binary is not signed with a valid Developer ID certificate."}]}' ;;
"stapler staple" | "stapler validate") echo "The staple and validate action worked!" ;;
*) exit 9 ;;
esac
EOF
chmod 755 "$W/id/xcrun"
NOTARY_ENV=(TERMIHUB_MACOS_XCRUN="$W/id/xcrun" STANDIN_LOG="$W/id/xcrun.log"
    TERMIHUB_MACOS_NOTARY_KEY="$NOTARY_KEY" TERMIHUB_MACOS_NOTARY_KEY_ID="$KEY_ID"
    TERMIHUB_MACOS_NOTARY_ISSUER="$ISSUER")
printf 'zip' >"$W/id/submission.zip"
step "notarize submit: an Accepted verdict passes" \
    env "${NOTARY_ENV[@]}" STANDIN_STATUS=Accepted bash "$NOTARIZE_TOOL" submit "$W/id/submission.zip"
if grep -q -- "notarytool submit $W/id/submission.zip --key $NOTARY_KEY --key-id $KEY_ID --issuer $ISSUER --wait" \
    "$W/id/xcrun.log"; then
    ok "notarize submit passes the API key, key ID and issuer and waits"
else
    fail "notarize submit did not call notarytool with the API key and --wait"
fi
if out="$(env "${NOTARY_ENV[@]}" STANDIN_STATUS=Invalid bash "$NOTARIZE_TOOL" submit \
    "$W/id/submission.zip" 2>&1)"; then
    fail "notarize submit with an Invalid verdict succeeded"
elif grep -q "ended as 'Invalid'" <<<"$out" && grep -q 'stand-in: The binary is not signed' <<<"$out"; then
    ok "notarize submit: an Invalid verdict fails and prints the notary log (refused)"
else
    fail "notarize submit with an Invalid verdict did not print the notary log"
fi
refuse "notarize submit without credentials" env -u TERMIHUB_MACOS_NOTARY_KEY \
    TERMIHUB_MACOS_XCRUN="$W/id/xcrun" STANDIN_LOG="$W/id/xcrun.log" STANDIN_STATUS=Accepted \
    bash "$NOTARIZE_TOOL" submit "$W/id/submission.zip"
mkdir -p "$W/id/Staple.app"
step "notarize staple: staples and validates" \
    env "${NOTARY_ENV[@]}" bash "$NOTARIZE_TOOL" staple "$W/id/Staple.app"
step "notarize cleanup removes the key file" \
    bash "$NOTARIZE_TOOL" cleanup "$NOTARY_KEY"
if [ -e "$NOTARY_KEY" ]; then fail "the notarization key file survived cleanup"; fi
refuse "notarize cleanup of a file that is not an AuthKey" \
    bash "$NOTARIZE_TOOL" cleanup "$W/id/password"

# --- Phase 1: build the helpers (no identity) ---
build_helpers() { # <dir>: two tiny helpers + their staged debug symbols
    local dir="$1" h
    mkdir -p "$dir/bin" "$dir/symbols"
    for h in termihub-rdp-helper termihub-plugin-runner; do
        # Exits 64 when started; with a path, the stand-in plugin runner
        # dlopen()s it like the real one loads a plugin (0 loaded, 3 refused).
        cat >"$dir/$h.c" <<EOF
#include <dlfcn.h>
#include <stdio.h>
int main(int argc, char **argv) { /* $h */
    if (argc > 1) {
        if (dlopen(argv[1], RTLD_NOW)) return 0;
        fprintf(stderr, "%s\\n", dlerror());
        return 3;
    }
    return 64;
}
EOF
        (cd "$dir" && cc -g -c -o "$h.o" "$h.c" && cc -o "bin/$h" "$h.o" &&
            dsymutil "bin/$h")
        # The build scripts sign under the installed name, ad hoc here.
        env -u TERMIHUB_MACOS_SIGNING_IDENTITY -u TERMIHUB_MACOS_SIGNING_KEYCHAIN \
            bash "$CODESIGN_TOOL" sign "$dir/bin/$h"
        node "$SYMBOLS_TOOL" stage --out "$dir/symbols" --name "$h" --version selftest \
            --commit selftest "$dir/bin/$h" >/dev/null
        mkdir -p "$dir/unsigned"
        cp "$dir/bin/$h" "$dir/unsigned/$h-$TARGET"
        # Workflow artifacts drop the executable bit.
        chmod 644 "$dir/unsigned/$h-$TARGET"
    done
}

# --- Phase 3: the app build, from the signed helpers ---
build_app() { # <dir> <sums>: stage the helpers, build termihub + a DMG
    local dir="$1" sums="$2" rdp runner app
    mkdir -p "$dir/stage" "$dir/image"
    bash "$SIGN" stage-helpers "$sums" "$dir/signed" "$TARGET" "$dir/stage"
    rdp="$(sha "$dir/stage/termihub-rdp-helper-$TARGET")"
    runner="$(sha "$dir/stage/termihub-plugin-runner-$TARGET")"
    # crates/core/build.rs embeds both digests as strings; so does this stand-in.
    cat >"$dir/termihub.c" <<EOF
#include <stdio.h>
const char *rdp_sha = "$rdp";
const char *runner_sha = "$runner";
extern int fake_lib(void);
int main(void) { printf("%s %s\n", rdp_sha, runner_sha); return fake_lib(); }
EOF
    printf 'int fake_lib(void) { return 0; }\n' >"$dir/lib.c"
    app="$dir/image/termiHub.app"
    mkdir -p "$app/Contents/MacOS" "$app/Contents/Frameworks"
    # Compile and link separately: a one-step `cc -g` would leave a .dSYM
    # inside the bundle, which no release ships.
    (cd "$dir" && cc -g -c -o lib.o lib.c && cc -dynamiclib -install_name @rpath/libfake.dylib \
        -o "$app/Contents/Frameworks/libfake.dylib" lib.o)
    (cd "$dir" && cc -g -c -o termihub.o termihub.c && cc -o termihub termihub.o -L"$app/Contents/Frameworks" -lfake \
        -Wl,-rpath,@executable_path/../Frameworks && dsymutil termihub)
    cp "$dir/termihub" "$app/Contents/MacOS/termihub"
    node "$SYMBOLS_TOOL" stage --out "$dir/symbols" --name termihub --version selftest \
        --commit selftest "$dir/termihub" >/dev/null
    cp "$dir/stage/termihub-rdp-helper-$TARGET" "$app/Contents/MacOS/termihub-rdp-helper"
    cp "$dir/stage/termihub-plugin-runner-$TARGET" "$app/Contents/MacOS/termihub-plugin-runner"
    cat >"$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>termihub</string>
<key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
<key>CFBundleName</key><string>termiHub</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>0.0.0</string>
</dict></plist>
EOF
    ln -s /Applications "$dir/image/Applications"
    hdiutil create -quiet -volname termiHub -srcfolder "$dir/image" -format UDZO \
        -o "$dir/termiHub-0.0.0-dryrun-selftest.dmg"
}

# run_phases <name> [VAR=value...]: phases 1-4 in $W/<name>, signing with the
# environment given (the identity's, or none for ad hoc).
run_phases() {
    local name="$1" dir="$W/$1" check app
    shift
    build_helpers "$dir"
    step "$name: sign-helpers" env "$@" bash "$SIGN" sign-helpers "$dir/unsigned" "$dir/signed"
    [ -f "$dir/signed/SHA256SUMS" ] || return 0
    # The job output, as build-app and sign-macos-app receive it.
    cp "$dir/signed/SHA256SUMS" "$dir/sums"
    if [ "$(wc -l <"$dir/sums" | tr -d ' ')" = 2 ]; then
        ok "$name: SHA256SUMS lists both helpers"
    else
        fail "$name: SHA256SUMS does not list exactly both helpers"
    fi
    step "$name: build-app stages the signed helpers and bundles" build_app "$dir" "$dir/sums"
    [ -f "$dir/termiHub-0.0.0-dryrun-selftest.dmg" ] || return 0
    step "$name: sign-app" env "$@" bash "$SIGN" sign-app --sums "$dir/sums" --target "$TARGET" \
        --symbols "$dir/symbols" --updater-bundle "$dir/termiHub-selftest.app.tar.gz" \
        "$dir/termiHub-0.0.0-dryrun-selftest.dmg"

    # Independent re-check of what would ship: the DMG's app and the tarball.
    check="$dir/check"
    mkdir -p "$check/mount" "$check/tar"
    hdiutil attach "$dir/termiHub-0.0.0-dryrun-selftest.dmg" -mountpoint "$check/mount" \
        -nobrowse -noautoopen -readonly -quiet
    ditto "$check/mount/termiHub.app" "$check/termiHub.app"
    hdiutil detach "$check/mount" -quiet
    app="$check/termiHub.app"
    step "$name: the shipped app passes codesign --verify --deep --strict" \
        codesign --verify --deep --strict "$app"
    if [ "$(sha "$app/Contents/MacOS/termihub-rdp-helper")" = \
        "$(sha "$dir/signed/termihub-rdp-helper-$TARGET")" ] &&
        [ "$(sha "$app/Contents/MacOS/termihub-plugin-runner")" = \
            "$(sha "$dir/signed/termihub-plugin-runner-$TARGET")" ]; then
        ok "$name: the shipped helpers are byte-identical to the signed ones"
    else
        fail "$name: the shipped helpers differ from the ones sign-helpers signed"
    fi
    step "$name: the shipped app still embeds the RDP helper digest" \
        bash "$SCRIPT_DIR/verify-rdp-helper-bundle.sh" "$app/Contents/MacOS/termihub"
    step "$name: the DMG keeps the drag-to-install layout" \
        bash "$SCRIPT_DIR/macos-dmg-layout.sh" check "$dir/termiHub-0.0.0-dryrun-selftest.dmg"
    tar -xzf "$dir/termiHub-selftest.app.tar.gz" -C "$check/tar"
    step "$name: the updater bundle verifies --deep --strict" \
        codesign --verify --deep --strict "$check/tar/termiHub.app"
    if tar -tzf "$dir/termiHub-selftest.app.tar.gz" | grep -q '/\._'; then
        fail "$name: the updater bundle carries AppleDouble entries"
    else
        ok "$name: the updater bundle has no AppleDouble entries"
    fi
}

# diag <label> <command...>: run, print the exit code and the output.
diag() {
    local label="$1" rc=0 out
    shift
    out="$("$@" 2>&1)" || rc=$?
    echo "    diag: $label -> exit $rc"
    echo "    diag:   \$ $*"
    printf '%s\n' "$out" | sed 's/^/    diag:   | /'
}
diagnose_identity() {
    local d="$W/diag" cn
    mkdir -p "$d"
    printf 'int main(void) { return 0; }\n' >"$d/probe.c"
    cc -o "$d/probe" "$d/probe.c"
    cn="$(openssl x509 -in "$W/id/cert.pem" -noout -subject -nameopt RFC2253 |
        sed -n 's/^subject= *CN=\([^,]*\).*/\1/p')"
    echo "=== identity diagnostics (identity $IDENTITY, keychain $KEYCHAIN) ==="
    diag "macOS" sw_vers
    diag "keychain search list" security list-keychains -d user
    diag "default keychain" security default-keychain -d user
    diag "find-identity -v -p codesigning (valid only)" \
        security find-identity -v -p codesigning "$KEYCHAIN"
    diag "find-identity -p codesigning (all)" security find-identity -p codesigning "$KEYCHAIN"
    diag "keychain settings" security show-keychain-info "$KEYCHAIN"
    # A: exactly what macos-codesign.sh runs.
    cp "$d/probe" "$d/a"
    diag "A: --keychain + SHA-1 (as macos-codesign.sh)" \
        codesign --force --timestamp=none --keychain "$KEYCHAIN" -s "$IDENTITY" -v "$d/a"
    # B: by common name instead of SHA-1. (On a GitHub runner both fail with
    # "no identity found" unless the keychain is on the search list, which
    # macos-codesign.sh therefore adds there for the duration of signing.)
    cp "$d/probe" "$d/b"
    diag "B: --keychain + common name" \
        codesign --force --timestamp=none --keychain "$KEYCHAIN" -s "$cn" -v "$d/b"
}

ID_ENV=(TERMIHUB_MACOS_SIGNING_IDENTITY="$IDENTITY" TERMIHUB_MACOS_SIGNING_KEYCHAIN="$KEYCHAIN")
# The identity must still be usable after the decision tests above; if not,
# show what its keychain holds, so a failure names the keychain, not codesign.
if [ -n "$IDENTITY" ]; then
    if security find-identity -p codesigning "$KEYCHAIN" 2>&1 | grep -qi "$IDENTITY"; then
        ok "the identity is still in its temporary keychain before the signing phases"
    else
        fail "the identity $IDENTITY is gone from $KEYCHAIN before the signing phases"
        security find-identity -p codesigning "$KEYCHAIN" 2>&1 | sed 's/^/    | /'
    fi
fi
if [ -n "$IDENTITY" ]; then
    run_phases identity "${ID_ENV[@]}"
    # CI-only signing failures (#7577): when the identity could not sign, show
    # what codesign sees, then try the variants that tell the causes apart.
    # SELFTEST_DIAGNOSE=1 runs this even when signing worked.
    if [ ! -f "$W/identity/signed/SHA256SUMS" ] || [ "${SELFTEST_DIAGNOSE:-0}" = 1 ]; then
        diagnose_identity
    fi
    app="$W/identity/check/termiHub.app"
    if [ -d "$app" ]; then
        step "identity: the app's DR names the throwaway certificate" node "$SIGNING_TOOL" check \
            --cert-sha1 "$CERT_SHA1" --identifier "$BUNDLE_ID" "$app"
        for h in termihub-rdp-helper termihub-plugin-runner; do
            step "identity: $h's DR names the certificate" node "$SIGNING_TOOL" check \
                --cert-sha1 "$CERT_SHA1" --identifier "$h" "$app/Contents/MacOS/$h"
        done
        step "identity: the updater app's DR names the certificate" node "$SIGNING_TOOL" check \
            --cert-sha1 "$CERT_SHA1" --identifier "$BUNDLE_ID" "$W/identity/check/tar/termiHub.app"
    fi
fi
run_phases adhoc env -u TERMIHUB_MACOS_SIGNING_IDENTITY -u TERMIHUB_MACOS_SIGNING_KEYCHAIN
if [ -d "$W/adhoc/check/termiHub.app" ]; then
    refuse "adhoc: the ad-hoc app carries no certificate DR" node "$SIGNING_TOOL" check \
        --cert-sha1 "$CERT_SHA1" "$W/adhoc/check/termiHub.app"
fi

# --- CI only: the keychain joins the search list while signing, then leaves ---
# A stand-in `security` keeps the search list in a file (every other command
# goes to the real one) and a stand-in codesign records it, so this checks macos-codesign.sh's GitHub Actions
# path without touching anyone's real search list: the keychain is listed
# first while codesign runs, and the exact list comes back afterwards, also
# when signing fails.
if [ -n "$IDENTITY" ]; then
    mkdir -p "$W/sl/bin"
    cat >"$W/sl/bin/security" <<'EOF'
#!/usr/bin/env bash
if [ "$1 $2 $3" = "list-keychains -d user" ]; then
    if [ "${4:-}" = "-s" ]; then
        shift 4
        : >"$SL_FILE"
        for k in "$@"; do printf '    "%s"\n' "$k" >>"$SL_FILE"; done
        echo "set $*" >>"$SL_LOG"
    else
        cat "$SL_FILE"
    fi
    exit 0
fi
exec /usr/bin/security "$@"
EOF
    # A stand-in codesign too: the real one would look for the identity on the
    # real search list, which the stand-in security never changes. It records
    # the first search-list entry at the moment it is called.
    cat >"$W/sl/bin/codesign" <<'EOF'
#!/usr/bin/env bash
first="$(sed -n '1s/^ *"\(.*\)"$/\1/p' "$SL_FILE")"
echo "codesign (first on list: $first)" >>"$SL_LOG"
for last in "$@"; do :; done
[ -e "$last" ]
EOF
    chmod 755 "$W/sl/bin/security" "$W/sl/bin/codesign"
    printf '    "/Users/ci/Library/Keychains/login.keychain-db"\n    "/Library/Keychains/System.keychain"\n' \
        >"$W/sl/list"
    cp "$W/sl/list" "$W/sl/list.before"
    printf 'int main(void) { return 0; }\n' >"$W/sl/probe.c"
    cc -o "$W/sl/probe" "$W/sl/probe.c"
    SL_ENV=(PATH="$W/sl/bin:$PATH" SL_FILE="$W/sl/list" SL_LOG="$W/sl/log" GITHUB_ACTIONS=true)
    step "CI: signing with the keychain on the search list" \
        env "${SL_ENV[@]}" "${ID_ENV[@]}" bash "$CODESIGN_TOOL" sign "$W/sl/probe"
    if [ "$(sed -n 1p "$W/sl/log")" = \
        "set $KEYCHAIN /Users/ci/Library/Keychains/login.keychain-db /Library/Keychains/System.keychain" ] &&
        [ "$(sed -n 2p "$W/sl/log")" = "codesign (first on list: $KEYCHAIN)" ] &&
        cmp -s "$W/sl/list" "$W/sl/list.before"; then
        ok "CI: the keychain was listed first while signing, and the exact list came back"
    else
        fail "CI: the search list was not entered and restored as expected"
        sed 's/^/    | /' "$W/sl/log"
    fi
    : >"$W/sl/log"
    refuse "CI: signing a file that does not exist" \
        env "${SL_ENV[@]}" "${ID_ENV[@]}" bash "$CODESIGN_TOOL" sign "$W/sl/missing"
    if [ "$(grep -c '^set ' "$W/sl/log")" = 2 ] && cmp -s "$W/sl/list" "$W/sl/list.before"; then
        ok "CI: the search list is restored after a failed signature too"
    else
        fail "CI: the search list was not restored after a failed signature"
        sed 's/^/    | /' "$W/sl/log"
    fi
    : >"$W/sl/log"
    step "outside CI: signing leaves the search list alone" \
        env "${SL_ENV[@]}" GITHUB_ACTIONS= "${ID_ENV[@]}" bash "$CODESIGN_TOOL" sign "$W/sl/probe"
    if grep -q '^set ' "$W/sl/log"; then
        fail "outside CI the search list was edited"
    else
        ok "outside CI the search list is never edited"
    fi
fi

# --- Hardened runtime with the per-binary entitlements (#7577) ---
# The Developer ID mode without Apple: same flags and entitlements, the
# throwaway identity, --timestamp=none. Proves the preflight and that the
# code still runs under the hardened runtime.
# exits_with <description> <code> <command...>
exits_with() {
    local desc="$1" want="$2" rc=0
    shift 2
    "$@" >"$W/exits.log" 2>&1 || rc=$?
    if [ "$rc" -eq "$want" ]; then
        ok "$desc (exit $rc)"
    else
        fail "$desc: exit $rc, expected $want"
        sed 's/^/    | /' "$W/exits.log"
    fi
}
# entitlement_keys <path>: the entitlement keys a signature carries, sorted.
entitlement_keys() {
    local xml
    xml="$(codesign -d --entitlements - --xml "$1" 2>/dev/null || true)"
    [ -n "$xml" ] || return 0
    plutil -convert json -o - - <<<"$xml" |
        node -e 'process.stdout.write(Object.keys(JSON.parse(require("fs").readFileSync(0, "utf8"))).sort().join(" "))'
}
HARD_ENV=("${ID_ENV[@]}" TERMIHUB_MACOS_HARDENED_RUNTIME=1)
# Library validation is only enforced where AMFI and SIP are. GitHub's macOS
# images relax it (a dylib of no team loads into a hardened binary there), so
# the two checks that need a refusal are skipped, and logged, where it is
# relaxed: SIP off, AMFI switched off in boot-args, or a GitHub Actions runner.
# On a normal Mac they always run.
LV_ENFORCED=1
LV_WHY=""
boot_args="$(nvram boot-args 2>/dev/null || true)"
sip="$(csrutil status 2>/dev/null || true)"
echo "library validation: SIP: ${sip:-unknown}; boot-args: ${boot_args:-none}"
if grep -q 'amfi_get_out_of_my_way' <<<"$boot_args"; then
    LV_ENFORCED=0
    LV_WHY="AMFI is off in boot-args"
elif grep -qi 'status: disabled' <<<"$sip"; then
    LV_ENFORCED=0
    LV_WHY="SIP is disabled"
elif [ "${GITHUB_ACTIONS:-}" = true ]; then
    LV_ENFORCED=0
    LV_WHY="GitHub Actions runner: its macOS image does not enforce library validation"
fi
if [ -n "$IDENTITY" ]; then
    run_phases hardened "${HARD_ENV[@]}"
    app="$W/hardened/check/termiHub.app"
    if [ -d "$app" ]; then
        m="$app/Contents/MacOS"
        step "hardened: the shipped app passes the notarization preflight" \
            bash "$CODESIGN_TOOL" preflight "$app"
        step "hardened: the updater app passes the notarization preflight" \
            bash "$CODESIGN_TOOL" preflight "$W/hardened/check/tar/termiHub.app"
        refuse "hardened: the preflight demands a secure timestamp it does not have" \
            bash "$CODESIGN_TOOL" preflight --timestamp "$app"
        if [ "$(entitlement_keys "$m/termihub-plugin-runner")" = \
            "com.apple.security.cs.disable-library-validation" ] &&
            [ -z "$(entitlement_keys "$m/termihub-rdp-helper")" ] &&
            [ -z "$(entitlement_keys "$m/termihub")" ] && [ -z "$(entitlement_keys "$app")" ]; then
            ok "hardened: only the plugin runner disables library validation"
        else
            fail "hardened: unexpected entitlements on the app or its helpers"
        fi
        step "hardened: the app's DR still names the throwaway certificate" node "$SIGNING_TOOL" \
            check --cert-sha1 "$CERT_SHA1" --identifier "$BUNDLE_ID" "$app"
        # They still start under the hardened runtime. The stand-in app links a
        # framework; library validation (on for the app) refuses it here only
        # because a self-signed identity has no Team ID to share. A Developer
        # ID signs the app and its framework with one team, and the real app
        # bundles no framework at all.
        if out="$("$m/termihub" 2>&1)"; then
            if [ "$LV_ENFORCED" -eq 0 ]; then
                skip "hardened: library validation refusing a framework of no team ($LV_WHY)"
            else
                fail "hardened: the app loaded a framework without a shared Team ID"
            fi
        elif grep -q 'different Team IDs' <<<"$out"; then
            ok "hardened: library validation is on for the app (refuses a framework of no team)"
        else
            fail "hardened: the app failed to start for another reason"
            printf '%s\n' "$out" | sed 's/^/    | /'
        fi
        exits_with "hardened: the RDP helper starts" 64 "$m/termihub-rdp-helper"
        exits_with "hardened: the plugin runner starts" 64 "$m/termihub-plugin-runner"
        # A plugin is a library nobody on the team signed: ad hoc here.
        mkdir -p "$W/plugin"
        printf 'int plugin_entry(void) { return 7; }\n' >"$W/plugin/plugin.c"
        cc -dynamiclib -o "$W/plugin/libplugin.dylib" "$W/plugin/plugin.c"
        codesign --force -s - "$W/plugin/libplugin.dylib"
        exits_with "hardened: the plugin runner loads a plugin library signed by someone else" 0 \
            "$m/termihub-plugin-runner" "$W/plugin/libplugin.dylib"
        # The same runner without its entitlement: library validation refuses
        # the plugin, so the entitlement is what keeps plugins working.
        cp "$W/hardened/bin/termihub-plugin-runner" "$W/plugin/runner-without-entitlements"
        env "${HARD_ENV[@]}" bash "$CODESIGN_TOOL" sign "$W/plugin/runner-without-entitlements"
        if [ "$LV_ENFORCED" -eq 1 ]; then
            exits_with "hardened: without the entitlement library validation refuses the plugin" 3 \
                "$W/plugin/runner-without-entitlements" "$W/plugin/libplugin.dylib"
        else
            skip "hardened: library validation refusing the plugin without the entitlement ($LV_WHY)"
        fi
    fi
fi

# --- Without a Developer ID nothing changes: no hardened runtime, no entitlements ---
for name in adhoc identity; do
    app="$W/$name/check/termiHub.app"
    [ -d "$app" ] || continue
    plain=1
    while IFS= read -r -d '' f; do
        file "$f" | grep -q 'Mach-O' || continue
        if codesign -dv --verbose=4 "$f" 2>&1 | grep -Eq '^CodeDirectory .*flags=0x[0-9a-f]+\([^)]*runtime' ||
            [ -n "$(entitlement_keys "$f")" ]; then
            plain=0
            echo "    | $f carries the hardened runtime or entitlements"
        fi
    done < <(find "$app" -type f -print0)
    if [ "$plain" -eq 1 ]; then
        ok "$name: no hardened runtime and no entitlements, as before #7577"
    else
        fail "$name: the signature changed shape without a Developer ID"
    fi
    refuse "$name: fails the notarization preflight" bash "$CODESIGN_TOOL" preflight "$app"
done

# --- Refusals ---
D="$W/identity"
if [ -f "$D/sums" ]; then
    mkdir -p "$W/refuse/in"
    cp "$D/unsigned/"* "$W/refuse/in/"
    cp "$D/unsigned/termihub-rdp-helper-$TARGET" "$W/refuse/in/termihub-rdp-helper-$TARGET.sha256"
    refuse "sign-helpers with an unexpected file" env "${ID_ENV[@]}" \
        bash "$SIGN" sign-helpers "$W/refuse/in" "$W/refuse/out1"
    rm "$W/refuse/in/termihub-rdp-helper-$TARGET.sha256" \
        "$W/refuse/in/termihub-plugin-runner-$TARGET"
    refuse "sign-helpers with a helper missing" env "${ID_ENV[@]}" \
        bash "$SIGN" sign-helpers "$W/refuse/in" "$W/refuse/out2"
    sed 's/^./0/' "$D/sums" >"$W/refuse/wrong-sums"
    refuse "stage-helpers against other digests" \
        bash "$SIGN" stage-helpers "$W/refuse/wrong-sums" "$D/signed" "$TARGET" "$W/refuse/stage"
    refuse "sign-app against other digests" env "${ID_ENV[@]}" bash "$SIGN" sign-app \
        --sums "$W/refuse/wrong-sums" --target "$TARGET" "$D/termiHub-0.0.0-dryrun-selftest.dmg"
    # An app whose helper was swapped after signing (e.g. by the build job).
    mkdir -p "$W/refuse/image"
    ditto "$D/image/termiHub.app" "$W/refuse/image/termiHub.app"
    cp "$D/bin/termihub-rdp-helper" "$W/refuse/image/termiHub.app/Contents/MacOS/termihub-rdp-helper"
    ln -s /Applications "$W/refuse/image/Applications"
    hdiutil create -quiet -volname termiHub -srcfolder "$W/refuse/image" -format UDZO \
        -o "$W/refuse/swapped.dmg"
    refuse "sign-app with a helper swapped after signing" env "${ID_ENV[@]}" bash "$SIGN" \
        sign-app --sums "$D/sums" --target "$TARGET" "$W/refuse/swapped.dmg"
    refuse "sign-app in identity mode with an ad-hoc helper set" env "${ID_ENV[@]}" bash "$SIGN" \
        sign-app --sums "$W/adhoc/sums" --target "$TARGET" "$W/adhoc/termiHub-0.0.0-dryrun-selftest.dmg"
fi

# --- sign-app fails closed on half a Developer ID setup (#7577) ---
if [ -f "$W/identity/sums" ]; then
    refuse_with "sign-app with a Developer ID team but no notarization credentials" \
        'no notarization credentials' env "${ID_ENV[@]}" TERMIHUB_MACOS_SIGNING_TEAM_ID="$TEAM" \
        bash "$SIGN" sign-app --sums "$W/identity/sums" --target "$TARGET" \
        "$W/identity/termiHub-0.0.0-dryrun-selftest.dmg"
    refuse_with "sign-app with notarization credentials but no Developer ID" \
        'no Developer ID identity' env "${ID_ENV[@]}" TERMIHUB_MACOS_NOTARY_KEY="$W/id/AuthKey.p8" \
        bash "$SIGN" sign-app --sums "$W/identity/sums" --target "$TARGET" \
        "$W/identity/termiHub-0.0.0-dryrun-selftest.dmg"
fi
refuse_with "codesign with a team but no identity" 'no signing identity' \
    env -u TERMIHUB_MACOS_SIGNING_IDENTITY TERMIHUB_MACOS_SIGNING_TEAM_ID="$TEAM" \
    bash "$CODESIGN_TOOL" sign "$W/plugin/libplugin.dylib"
refuse_with "codesign with a malformed team" 'not an Apple Team ID' \
    env "${ID_ENV[@]}" TERMIHUB_MACOS_SIGNING_TEAM_ID=team \
    bash "$CODESIGN_TOOL" sign "$W/plugin/libplugin.dylib"

# --- The user's keychain configuration is untouched ---
for kc in "$W"/runner-*/"$MACOS_SIGNING_KEYCHAIN_NAME"; do
    [ -e "$kc" ] && bash "$KEYCHAIN_TOOL" delete "$kc"
done
if [ "$(security list-keychains -d user; security default-keychain -d user)" = "$KC_STATE_BEFORE" ]; then
    ok "keychain search list and default keychain unchanged"
else
    fail "the keychain search list or default keychain changed"
fi
if [ "$failures" -gt 0 ]; then
    echo "test-macos-release-signing: $failures check(s) failed"
    exit 1
fi
echo "test-macos-release-signing: all checks passed"
