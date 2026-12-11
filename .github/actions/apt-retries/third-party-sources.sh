#!/usr/bin/env bash
# Take the runner image's third-party apt sources out of apt's way.
#
# GitHub's Ubuntu images ship extra repositories next to the Ubuntu archive
# (packages.microsoft.com and others). `apt-get update` exits 100 as soon as
# one of them misbehaves, whatever the job wants to install: in 2026-12 the
# Microsoft repository for Ubuntu 26.04 answered
#
#   E: Failed to fetch https://packages.microsoft.com/ubuntu/26.04/prod/dists/resolute/InRelease  403  Forbidden
#   E: The repository '...' is no longer signed.
#
# and failed unrelated Linux jobs three times in two days. Every package CI
# installs comes from the Ubuntu archive, so this script disables every source
# that is not an Ubuntu one before the first `apt-get update`:
#
#   - a file in sources.list.d/ with no Ubuntu URI is moved to
#     sources.list.d.ci-disabled/ (apt does not read that directory);
#   - in a one-line-format file (sources.list, *.list) that mixes both, the
#     third-party `deb` lines are commented out;
#   - a deb822 *.sources file that mixes both is left alone, with a warning.
#
# An Ubuntu URI is `mirror+file:...` (the image's mirror list) or a host under
# ubuntu.com (archive, security, ports, azure.archive, esm).
#
# A job that does need a third-party repository adds it after the apt-retries
# action has run.
#
# Environment (the default is the real runner path; the override lets
# third-party-sources.test.mjs run this against a scratch directory):
#   APT_ETC   apt config dir   (/etc/apt)
set -euo pipefail

APT_ETC="${APT_ETC:-/etc/apt}"
DISABLED_DIR="$APT_ETC/sources.list.d.ci-disabled"

ubuntu_uri_re='^(mirror\+file:|https?://([A-Za-z0-9-]+\.)*ubuntu\.com(/|$))'

# uris_of FILE: one URI per line, from `deb ...` lines or deb822 `URIs:` fields.
uris_of() {
  case "$1" in
    *.sources)
      sed -n -E 's/^URIs:[[:space:]]*//p' "$1" | tr -s '[:space:]' '\n'
      ;;
    *)
      sed -n -E 's/^[[:space:]]*deb(-src)?[[:space:]]+(\[[^]]*\][[:space:]]+)?([^[:space:]]+).*/\3/p' "$1"
      ;;
  esac | sed '/^$/d'
}

disabled=()
for f in "$APT_ETC/sources.list" "$APT_ETC"/sources.list.d/*.list "$APT_ETC"/sources.list.d/*.sources; do
  [ -f "$f" ] || continue
  all="$(uris_of "$f")"
  [ -n "$all" ] || continue
  foreign="$(printf '%s\n' "$all" | grep -vE "$ubuntu_uri_re" || true)"
  [ -n "$foreign" ] || continue
  ubuntu="$(printf '%s\n' "$all" | grep -E "$ubuntu_uri_re" || true)"

  if [ -z "$ubuntu" ] && [ "$f" != "$APT_ETC/sources.list" ]; then
    mkdir -p "$DISABLED_DIR"
    mv "$f" "$DISABLED_DIR/"
    disabled+=("${f##*/}: $(printf '%s\n' "$foreign" | sort -u | tr '\n' ' ')")
    continue
  fi
  case "$f" in
    *.sources)
      echo "::warning title=APT third-party source kept::$f mixes Ubuntu and third-party" \
        "URIs; left as it is: $(printf '%s\n' "$foreign" | sort -u | tr '\n' ' ')"
      ;;
    *)
      # Comment out each `deb` line whose URI is not an Ubuntu one.
      tmp="$(mktemp)"
      while IFS= read -r line || [ -n "$line" ]; do
        uri="$(printf '%s\n' "$line" | sed -n -E 's/^[[:space:]]*deb(-src)?[[:space:]]+(\[[^]]*\][[:space:]]+)?([^[:space:]]+).*/\3/p')"
        if [ -n "$uri" ] && ! printf '%s\n' "$uri" | grep -qE "$ubuntu_uri_re"; then
          printf '# disabled by apt-retries: %s\n' "$line" >>"$tmp"
        else
          printf '%s\n' "$line" >>"$tmp"
        fi
      done <"$f"
      install -m 0644 "$tmp" "$f"
      rm -f "$tmp"
      disabled+=("${f##*/} (lines): $(printf '%s\n' "$foreign" | sort -u | tr '\n' ' ')")
      ;;
  esac
done

if [ "${#disabled[@]}" -eq 0 ]; then
  echo "No third-party apt source under $APT_ETC."
  exit 0
fi
echo "Disabled third-party apt sources (CI installs only from the Ubuntu archive):"
printf '  %s\n' "${disabled[@]}"
