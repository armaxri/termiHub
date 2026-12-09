#!/usr/bin/env bash
#
# Release channel of a tag (#7211): prints "stable" or "prerelease".
#
# Usage: scripts/internal/release-channel.sh <X.Y.Z[-suffix]>
#
# Rules (maintainer decision 2026-12-09: v0.1.0 ships as a normal, latest GitHub
# release titled "Public Beta"):
#   - A plain X.Y.Z is STABLE. mark-latest promotes it to GitHub's "Latest
#     release", so the desktop update check (releases/latest), the in-app updater
#     (releases/latest/download/latest.json) and the agent self-updater see it.
#   - A version with a semver prerelease suffix (X.Y.Z-beta.1, X.Y.Z-rc.1) is
#     always a PRERELEASE.
#   - The TERMIHUB_STABLE_RELEASE repository variable ("true", "false" or unset)
#     is read from the environment. Only "false" opts a plain X.Y.Z out, making
#     it a prerelease. Any other value is refused, so a typo can never silently
#     turn a release into a prerelease.
#
# A prerelease is never marked latest: installed copies are neither told about it
# nor able to update to it in place. While the repository has no stable release
# at all, releases/latest returns 404 and every update check fails.
#
# release.yml (Create GitHub Release) and release-cut.sh (prepare, gate) both
# call this script, so the two always agree. release-channel.test.mjs pins it.

set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  sed -n '3,24p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
fi

version="${1#v}"
if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "release-channel: '${1}' is not a version like 0.1.0" >&2
  exit 2
fi

stable_var="${TERMIHUB_STABLE_RELEASE:-}"
case "$stable_var" in
  "" | true | false) ;;
  *)
    echo "release-channel: TERMIHUB_STABLE_RELEASE must be 'true', 'false' or unset," \
      "not '${stable_var}'" >&2
    exit 2
    ;;
esac

if [[ "$version" == *-* ]]; then
  echo prerelease
elif [ "$stable_var" = false ]; then
  echo prerelease
else
  echo stable
fi
