#!/usr/bin/env bash
#
# Release bundle check: the Linux packages carry termiHub's metadata, not the
# Tauri template's (#7184).
#
# Tauri fills unset package fields with template values: the .deb said
# "Description: A Tauri App", "Maintainer: you", "Package: termi-hub", and the
# launcher entry had "Comment=A Tauri App" and an empty "Categories=". Users see
# these in `apt show`, `dnf info`, GNOME Software, Discover and the app menu.
# This check fails when any of them comes back.
#
#   --deb <file.deb>  `dpkg-deb -f`: Package is termihub; Maintainer is set,
#                     is not "you" and holds no e-mail address; Description is
#                     neither "A Tauri App" nor "(none)", and neither is its
#                     long description.
#   --rpm <file.rpm>  Name is termihub; Summary and Description are not the
#                     template values (`rpm -qp` when rpm is installed, else a
#                     scan of the rpm header for the template text).
#   --root <dir>      an extracted package or AppImage root: the launcher entry
#                     under usr/share/applications/ with Exec=termihub has
#                     Name=termiHub, a real Comment and a non-empty Categories.
#
# RPM_TOOL names the rpm binary (default: rpm); a name that does not resolve
# selects the header scan.
#
# Options can be repeated and combined; at least one is required.
#
# Usage:
#   verify-package-metadata.sh [--deb <file>] [--rpm <file>] [--root <dir>]
#
# Exit status: 0 when every check passed, 1 when one failed, 2 on a usage error.

set -euo pipefail

usage() {
  sed -n '2,/^# Exit status/p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

PACKAGE="termihub"
TEMPLATE_DESCRIPTION="A Tauri App"
TEMPLATE_AUTHOR="you"
RPM_TOOL="${RPM_TOOL:-rpm}"

die() {
  echo "error: $*" >&2
  exit 2
}

DEBS=()
RPMS=()
ROOTS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --help | -h)
      usage
      exit 0
      ;;
    --deb | --rpm | --root)
      [ $# -ge 2 ] || die "$1 needs a value"
      case "$1" in
        --deb) DEBS+=("$2") ;;
        --rpm) RPMS+=("$2") ;;
        --root) ROOTS+=("$2") ;;
      esac
      shift 2
      ;;
    *)
      echo "error: unknown argument '$1' (see --help)" >&2
      exit 2
      ;;
  esac
done

[ $((${#DEBS[@]} + ${#RPMS[@]} + ${#ROOTS[@]})) -gt 0 ] || die "give --deb, --rpm or --root"
for f in ${DEBS[@]+"${DEBS[@]}"} ${RPMS[@]+"${RPMS[@]}"}; do
  [ -f "$f" ] || die "'$f' is not a file"
done
for d in ${ROOTS[@]+"${ROOTS[@]}"}; do
  [ -d "$d" ] || die "'$d' is not a directory"
done

PASSED=0
FAILED=0
pass() { echo "  PASS: $1"; PASSED=$((PASSED + 1)); }
fail() { echo "::error::package metadata: $1"; FAILED=$((FAILED + 1)); }

# check_text <label> <value>: set, and not a Tauri template value.
check_text() {
  local label="$1" value="$2"
  value="$(printf '%s' "$value" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
  case "$value" in
    "") fail "$label is empty" ;;
    "$TEMPLATE_DESCRIPTION" | "(none)") fail "$label is the template value '$value'" ;;
    *) pass "$label: $value" ;;
  esac
}

for deb in ${DEBS[@]+"${DEBS[@]}"}; do
  echo "--- deb: $(basename "$deb")"
  name="$(dpkg-deb -f "$deb" Package)"
  if [ "$name" = "$PACKAGE" ]; then
    pass "Package: $name"
  else
    fail "Package is '$name', expected '$PACKAGE'"
  fi
  maintainer="$(dpkg-deb -f "$deb" Maintainer)"
  case "$maintainer" in
    "") fail "Maintainer is empty" ;;
    "$TEMPLATE_AUTHOR") fail "Maintainer is the template value '$maintainer'" ;;
    *@*) fail "Maintainer '$maintainer' holds an e-mail address" ;;
    *) pass "Maintainer: $maintainer" ;;
  esac
  # Line 1 is the short description, the indented lines below it the long one.
  description="$(dpkg-deb -f "$deb" Description)"
  check_text "Description" "$(printf '%s\n' "$description" | head -n 1)"
  check_text "long Description" "$(printf '%s\n' "$description" | sed '1d' | sed 's/^ //' | tr '\n' ' ')"
done

for rpm_file in ${RPMS[@]+"${RPMS[@]}"}; do
  echo "--- rpm: $(basename "$rpm_file")"
  if command -v "$RPM_TOOL" >/dev/null 2>&1; then
    name="$("$RPM_TOOL" -qp --qf '%{NAME}' "$rpm_file" 2>/dev/null)"
    if [ "$name" = "$PACKAGE" ]; then
      pass "Name: $name"
    else
      fail "Name is '$name', expected '$PACKAGE'"
    fi
    check_text "Summary" "$("$RPM_TOOL" -qp --qf '%{SUMMARY}' "$rpm_file" 2>/dev/null)"
    check_text "Description" "$("$RPM_TOOL" -qp --qf '%{DESCRIPTION}' "$rpm_file" 2>/dev/null)"
  else
    # No rpm tool (a stock Ubuntu runner): the header with Name, Summary and
    # Description is stored uncompressed before the payload.
    header="$(head -c 262144 "$rpm_file" | LC_ALL=C tr -c '[:print:]' '\n')"
    if printf '%s\n' "$header" | grep -qxF "$TEMPLATE_DESCRIPTION"; then
      fail "the rpm header holds the template text '$TEMPLATE_DESCRIPTION'"
    else
      pass "the rpm header holds no '$TEMPLATE_DESCRIPTION'"
    fi
    if printf '%s\n' "$header" | grep -qxF "$PACKAGE"; then
      pass "the rpm header names $PACKAGE"
    else
      fail "the rpm header does not name $PACKAGE"
    fi
  fi
done

for root in ${ROOTS[@]+"${ROOTS[@]}"}; do
  echo "--- launcher entry under $root"
  desktop=""
  for f in "$root"/usr/share/applications/*.desktop; do
    [ -f "$f" ] || continue
    if grep -qE '^Exec=termihub( |$)' "$f"; then desktop="$f"; fi
  done
  if [ -z "$desktop" ]; then
    fail "no .desktop entry with Exec=termihub under $root/usr/share/applications"
    continue
  fi
  field() { sed -n "s/^$1=//p" "$desktop" | head -n 1; }
  if [ "$(field Name)" = "termiHub" ]; then
    pass "$(basename "$desktop") Name=termiHub"
  else
    fail "$(basename "$desktop") Name is '$(field Name)', expected 'termiHub'"
  fi
  check_text "$(basename "$desktop") Comment" "$(field Comment)"
  categories="$(field Categories)"
  if [ -n "${categories//;/}" ]; then
    pass "$(basename "$desktop") Categories=$categories"
  else
    fail "$(basename "$desktop") has an empty Categories= (menus file it under Other)"
  fi
done

echo
echo "package metadata: $PASSED passed, $FAILED failed"
[ "$FAILED" -eq 0 ]
