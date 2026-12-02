#!/usr/bin/env bash
#
# Release install-smoke: remove the installed .deb and assert it is gone (#6276).
#
# The Linux install smokes install the shipped .deb; this is their last step. It
# seeds a sentinel file in the user's config and data directories (an uninstall
# must never delete user data), then:
#
#   remove  `apt-get remove -y <pkg>`: every regular file and symlink the package
#           installed is gone (the binary, the .desktop entry, the icons, the
#           bundled sidecars), `termihub` is no longer on PATH, and dpkg no
#           longer reports the package as installed;
#   purge   `apt-get purge -y <pkg>` when remove left config-files state (a
#           package without conffiles leaves none, and apt cannot purge a
#           local .deb dpkg forgot): `dpkg -s` and `dpkg -L` no longer know the
#           package at all (no config-files state is left behind);
#   data    the sentinels, and whatever the earlier smoke runs wrote to the
#           user's data directory (the app log), are still there.
#
# The package's file list is read with `dpkg -L` BEFORE the removal, so the
# check covers exactly what this package put on disk. Directories are skipped:
# dpkg keeps a directory another package still uses (e.g. /usr/share/icons).
#
# Usage:
#   release-smoke-deb-uninstall.sh --deb <file.deb> [--config-dir <dir>]
#       [--data-dir <dir>] [--out <dir>]
#
#   --deb         the installed .deb (its Package field names the package)
#   --config-dir  the user's config dir for the app
#                 (default: ${XDG_CONFIG_HOME:-$HOME/.config}/com.termihub.app)
#   --data-dir    the user's data dir for the app
#                 (default: ${XDG_DATA_HOME:-$HOME/.local/share}/com.termihub.app)
#   --out         directory for remove.log / purge.log and the file list
#
# Needs root through sudo (as on a GitHub runner). CI only: it uninstalls the
# package for real.
#
# Exit status: 0 when every check passed, 1 when one failed, 2 on a usage error.

set -euo pipefail

usage() {
  sed -n '2,/^# Exit status/p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

DEB=""
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/com.termihub.app"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/com.termihub.app"
OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --help | -h)
      usage
      exit 0
      ;;
    --deb) DEB="${2:-}"; shift 2 ;;
    --config-dir) CONFIG_DIR="${2:-}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:-}"; shift 2 ;;
    --out) OUT="${2:-}"; shift 2 ;;
    *)
      echo "error: unknown argument '$1' (see --help)" >&2
      exit 2
      ;;
  esac
done

die() {
  echo "error: $*" >&2
  exit 2
}
[ -n "$DEB" ] || die "--deb is required"
[ -f "$DEB" ] || die "--deb '$DEB' is not a file"
[ -n "$CONFIG_DIR" ] || die "--config-dir must not be empty"
[ -n "$DATA_DIR" ] || die "--data-dir must not be empty"
OUT="${OUT:-$(mktemp -d)}"
mkdir -p "$OUT"

PKG="$(dpkg-deb -f "$DEB" Package)"
[ -n "$PKG" ] || die "'$DEB' names no Package"

PASSED=0
FAILED=0
pass() { echo "  PASS: $1"; PASSED=$((PASSED + 1)); }
fail() { echo "::error::.deb uninstall smoke: $1"; FAILED=$((FAILED + 1)); }
section() { printf '\n--- %s ---\n' "$1"; }

installed() {
  [ "$(dpkg-query -W -f='${db:Status-Status}' "$PKG" 2>/dev/null || true)" = installed ]
}

section "before: $PKG"
installed || die "package '$PKG' is not installed"
# Regular files and symlinks only: dpkg leaves a shared directory in place.
dpkg -L "$PKG" >"$OUT/dpkg-L.txt"
FILES=()
while IFS= read -r path; do
  if [ -f "$path" ] || [ -L "$path" ]; then FILES+=("$path"); fi
done <"$OUT/dpkg-L.txt"
echo "  $PKG installed ${#FILES[@]} file(s)"
[ "${#FILES[@]}" -gt 0 ] || die "dpkg -L lists no file of '$PKG'"
for want in /usr/bin/termihub /usr/share/applications/; do
  if printf '%s\n' "${FILES[@]}" | grep -q "^$want"; then
    pass "the package owns $want"
  else
    fail "the package installed nothing under $want"
  fi
done

SENTINEL="uninstall-sentinel-$$.txt"
mkdir -p "$CONFIG_DIR" "$DATA_DIR"
echo "user data: must survive the uninstall" >"$CONFIG_DIR/$SENTINEL"
echo "user data: must survive the uninstall" >"$DATA_DIR/$SENTINEL"
DATA_BEFORE="$(find "$DATA_DIR" -type f | sort)"

# check_gone <label>: every file of the package is gone and it is off PATH.
check_gone() {
  local label="$1" left=() path
  for path in "${FILES[@]}"; do
    if [ -e "$path" ] || [ -L "$path" ]; then left+=("$path"); fi
  done
  if [ "${#left[@]}" -eq 0 ]; then
    pass "$label: all ${#FILES[@]} installed files are gone"
  else
    fail "$label: ${#left[@]} file(s) left behind: ${left[*]:0:10}"
  fi
  if command -v termihub >/dev/null 2>&1; then
    fail "$label: termihub is still on PATH ($(command -v termihub))"
  else
    pass "$label: termihub is no longer on PATH"
  fi
}

section "apt-get remove"
if sudo apt-get remove -y "$PKG" 2>&1 | tee "$OUT/remove.log" >/dev/null; then
  pass "apt-get remove $PKG succeeded"
else
  fail "apt-get remove $PKG failed (see remove.log)"
  cat "$OUT/remove.log"
fi
if installed; then
  fail "dpkg still reports $PKG as installed after remove"
else
  pass "dpkg no longer reports $PKG as installed"
fi
check_gone "remove"

section "apt-get purge"
# A package without conffiles leaves no config-files state: `apt-get remove`
# already made dpkg forget it, and `apt-get purge` of a locally installed .deb
# that dpkg no longer knows fails with "Unable to locate package" (#6303).
# Purge only what remove left behind; the dpkg checks below hold either way.
STATE="$(dpkg-query -W -f='${db:Status-Status}' "$PKG" 2>/dev/null || true)"
if [ -z "$STATE" ] || [ "$STATE" = not-installed ]; then
  echo "remove left no dpkg state for $PKG; nothing to purge" >"$OUT/purge.log"
  pass "remove left no config-files state behind (nothing to purge)"
elif sudo apt-get purge -y "$PKG" 2>&1 | tee "$OUT/purge.log" >/dev/null; then
  pass "apt-get purge $PKG succeeded (state after remove: $STATE)"
else
  fail "apt-get purge $PKG failed (state after remove: $STATE; see purge.log)"
  cat "$OUT/purge.log"
fi
if dpkg -s "$PKG" >/dev/null 2>&1; then
  fail "dpkg -s still knows $PKG after purge: $(dpkg-query -W -f='${Status}' "$PKG")"
else
  pass "dpkg -s no longer knows $PKG"
fi
if dpkg -L "$PKG" >/dev/null 2>&1; then
  fail "dpkg -L still lists files of $PKG after purge"
else
  pass "dpkg -L no longer knows $PKG"
fi
check_gone "purge"

section "user data"
for dir in "$CONFIG_DIR" "$DATA_DIR"; do
  if [ -f "$dir/$SENTINEL" ]; then
    pass "the sentinel in $dir survived"
  else
    fail "the uninstall deleted user data: $dir/$SENTINEL is gone"
  fi
done
DATA_AFTER="$(find "$DATA_DIR" -type f 2>/dev/null | sort)"
if [ "$DATA_BEFORE" = "$DATA_AFTER" ]; then
  pass "every file in $DATA_DIR survived ($(wc -l <<<"$DATA_AFTER" | tr -d ' '))"
else
  fail "files in $DATA_DIR changed: $(diff <(echo "$DATA_BEFORE") <(echo "$DATA_AFTER") | tr '\n' ' ')"
fi
rm -f "$CONFIG_DIR/$SENTINEL" "$DATA_DIR/$SENTINEL"

printf '\n%d passed, %d failed\n' "$PASSED" "$FAILED"
[ "$FAILED" -eq 0 ]
