#!/usr/bin/env bash
# Refresh the apt package lists once per job, with a bounded retry.
#
# `Acquire::Retries` retries one download; it does not help when a mirror
# serves a half-synced index (hash sum mismatch) or drops out for a minute,
# where `apt-get update` as a whole exits 100. This runs the update up to
# APT_UPDATE_ATTEMPTS times with a growing pause, the same shape as the docker
# pull retry of #7210, and fails with one clear annotation when every attempt
# failed. The job's own `apt-get update` then finds fresh lists.
#
# Environment (overrides exist for update-with-retry's test):
#   APT_GET               the apt-get binary          (apt-get)
#   APT_UPDATE_ATTEMPTS   attempts before giving up   (3)
#   APT_UPDATE_SLEEP      seconds before attempt 2; attempt N waits (N-1) times it (15)
set -euo pipefail

APT_GET="${APT_GET:-apt-get}"
APT_UPDATE_ATTEMPTS="${APT_UPDATE_ATTEMPTS:-3}"
APT_UPDATE_SLEEP="${APT_UPDATE_SLEEP:-15}"

attempt=1
while true; do
  if "$APT_GET" -o Acquire::Retries=5 update; then
    exit 0
  fi
  if [ "$attempt" -ge "$APT_UPDATE_ATTEMPTS" ]; then
    echo "::error title=apt-get update failed::apt-get update failed $attempt time(s) in a" \
      "row. The log above names the source; a repository outside the Ubuntu archive" \
      "should have been disabled by third-party-sources.sh."
    exit 1
  fi
  pause=$((APT_UPDATE_SLEEP * attempt))
  echo "apt-get update failed (attempt $attempt/$APT_UPDATE_ATTEMPTS); retrying in ${pause}s."
  sleep "$pause"
  attempt=$((attempt + 1))
done
