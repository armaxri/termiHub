#!/usr/bin/env bash
#
# Release driver for the maintainer (#6274): prepare -> gate -> print the tag command.
#
# Usage: scripts/internal/release-cut.sh <prepare|gate|watch> <X.Y.Z> [--dry-run] [--pr <N>]
#
#   prepare <X.Y.Z>  On a clean develop that equals origin/develop, check that
#                    origin/main is an ancestor (#6273), that no docs/changes
#                    fragment is left (#6272) while docs/changes/README.md is still
#                    there (#7216), that every version source is X.Y.Z
#                    (release-check.sh --versions-only) and that CHANGELOG.md has a
#                    "## [X.Y.Z]" section. Then date that heading, cut
#                    chore/release-X.Y.Z, commit "chore: release vX.Y.Z", push it,
#                    verify the push with ls-remote and open the PR into main.
#                    Re-running reuses the pushed branch and the open PR.
#   gate <X.Y.Z>     Require the release PR to be MERGED and take its merge commit.
#                    Wait for that commit's Code Quality, Dev Build and Security
#                    Audit push runs (re-running a cancelled one), dispatch
#                    release-candidate.yml on main if no run exists on the commit,
#                    wait for it, run release-integration-gate.mjs and print the
#                    two tag commands.
#                    prepare and gate both print the release channel
#                    (release-channel.sh, TERMIHUB_STABLE_RELEASE): a WARNING when
#                    the tag would be a prerelease that update checks never see.
#   watch <X.Y.Z>    Follow the Release run of tag vX.Y.Z and summarise Verify
#                    Integration Lanes, Verify Release Assets, Publish Release, the
#                    five install smokes and Mark Latest Release.
#
#   --dry-run        Run every read-only check and print each change instead of
#                    making it. Never waits: gate and watch report one pass.
#   --pr <N>         gate: use PR <N> instead of looking up chore/release-X.Y.Z.
#   -h, --help       Show this help and exit.
#
# It NEVER tags, merges, creates or edits a release, or changes repository
# settings: the tag commands and the branch-protection line are only printed.
# Needs git, node and an authenticated gh. Test knobs: RELEASE_CUT_POLL (seconds
# between polls, default 60), RELEASE_CUT_TIMEOUT (seconds per wait, default
# 21600), RELEASE_CUT_DATE (CHANGELOG date, default today).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

POLL="${RELEASE_CUT_POLL:-60}"
TIMEOUT="${RELEASE_CUT_TIMEOUT:-21600}"

usage() {
  sed -n '3,38p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

die() {
  echo "release-cut: $*" >&2
  exit 1
}

info() {
  echo "release-cut: $*"
}

# Run a command that changes something, or only print it under --dry-run.
change() {
  if [ "$DRY_RUN" = true ]; then
    echo "[dry-run] would run: $*"
  else
    "$@"
  fi
}

repo_name() {
  gh repo view --json nameWithOwner -q .nameWithOwner
}

# ---------------------------------------------------------------------------
# release channel (#7211)

# Print the channel the Release workflow will give the tag, from the
# TERMIHUB_STABLE_RELEASE repository variable and the shared rule in
# release-channel.sh. A prerelease is a loud WARNING, never a refusal: it is
# never marked latest, so installed copies are not told about it and cannot
# update to it in place (and with no stable release at all, every update check
# fails on the releases/latest 404).
report_channel() {
  local stable_var channel
  # `gh variable get` fails when the variable is not set; unset means the default.
  stable_var="$(gh variable get TERMIHUB_STABLE_RELEASE 2>/dev/null || true)"
  if ! channel="$(TERMIHUB_STABLE_RELEASE="$stable_var" \
    scripts/internal/release-channel.sh "$VERSION" 2>&1)"; then
    echo "release-cut: WARNING: ${channel}" >&2
    echo "release-cut: WARNING: the Release workflow will fail at Create GitHub Release;" \
      "fix it: gh variable delete TERMIHUB_STABLE_RELEASE" >&2
    return 0
  fi
  if [ "$channel" = stable ]; then
    info "release channel: v${VERSION} will be a stable release (title 'Public Beta');" \
      "mark-latest makes it GitHub's Latest, so update checks and the updaters offer it"
  else
    echo "release-cut: WARNING: v${VERSION} will be a PRERELEASE" \
      "(TERMIHUB_STABLE_RELEASE='${stable_var}')." >&2
    echo "release-cut: WARNING: installed copies will neither be notified of this release" \
      "nor able to update to it in place." >&2
    echo "release-cut: WARNING: to ship it as a stable release:" \
      "gh variable delete TERMIHUB_STABLE_RELEASE" >&2
  fi
}

# ---------------------------------------------------------------------------
# prepare

PREFLIGHT_FAILED=0
preflight_fail() {
  echo "  FAIL: $1" >&2
  shift
  local line
  for line in "$@"; do echo "        $line" >&2; done
  PREFLIGHT_FAILED=1
}

changelog_heading_re() {
  local escaped="${VERSION//./\\.}"
  echo "^## \\[${escaped}\\]( - (Unreleased|[0-9]{4}-[0-9]{2}-[0-9]{2}))?\$"
}

# Prints the commits of origin/main missing from HEAD; exit 1 when any are.
check_main_ancestry() {
  # Prefer the shared guard from #6273 when it is on this branch.
  if [ -f scripts/internal/release-main-ancestry.mjs ]; then
    node scripts/internal/release-main-ancestry.mjs --base origin/main --head HEAD
    return
  fi
  if git merge-base --is-ancestor origin/main HEAD; then
    echo "origin/main is an ancestor of HEAD"
    return 0
  fi
  echo "$(git rev-list --count HEAD..origin/main) commit(s) on origin/main are missing from HEAD"
  return 1
}

cmd_prepare() {
  local branch="chore/release-${VERSION}" tag="v${VERSION}" title="chore: release v${VERSION}"

  info "preflight for ${tag}"
  [ "$(git rev-parse --abbrev-ref HEAD)" = develop ] \
    || die "not on develop (on '$(git rev-parse --abbrev-ref HEAD)'); run: git switch develop"
  [ -z "$(git status --porcelain --untracked-files=no)" ] \
    || die "the working tree has uncommitted changes; commit or stash them first"
  git fetch --quiet origin develop main || die "git fetch origin failed"
  if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/develop)" ]; then
    preflight_fail "develop is not equal to origin/develop" \
      "fix: git pull --ff-only (and push anything local through a PR first)"
  fi

  local ancestry
  if ! ancestry="$(check_main_ancestry 2>&1)"; then
    preflight_fail "origin/main is not an ancestor of develop (#6273): ${ancestry}" \
      "fix: merge origin/main back into develop with a merge commit (a PR into develop)"
  fi

  # The README is the only explanation of the fragment workflow; a careless
  # cleanup (a zsh-expanded `git rm docs/changes/**/*.md`, #7216) deletes it too.
  if ! git cat-file -e HEAD:docs/changes/README.md 2>/dev/null; then
    preflight_fail "docs/changes/README.md is missing on develop (#7216)" \
      "the fragment cleanup must delete only the fragments, never the README" \
      "fix: git checkout origin/main -- docs/changes/README.md, commit it on develop"
  fi

  local fragments
  # `|| true`: with the README gone docs/changes may not exist at all, and a failing
  # find under pipefail would end the script before the preflight summary.
  fragments="$({ find docs/changes -type f -name '*.md' ! -path docs/changes/README.md \
    2>/dev/null || true; } | wc -l | tr -d ' ')"
  if [ "$fragments" -ne 0 ]; then
    preflight_fail "${fragments} docs/changes fragment(s) are not consolidated (#6272)" \
      "fix: curate them into CHANGELOG.md [${VERSION}] and git rm them on develop" \
      "(docs/contributing.md -> Finalize Changelog)"
  fi

  local versions
  if ! versions="$(scripts/release-check.sh --versions-only --expect-version "$VERSION" 2>&1)"; then
    printf '%s\n' "$versions" | sed 's/^/        /' >&2
    preflight_fail "version sources are not all ${VERSION}" \
      "fix: bump every version source (docs/contributing.md -> Version Bump) on develop"
  fi

  if ! grep -Eq "$(changelog_heading_re)" CHANGELOG.md; then
    preflight_fail "CHANGELOG.md has no '## [${VERSION}]' section" \
      "fix: add '## [${VERSION}] - Unreleased' with the curated entries on develop"
  fi

  [ "$PREFLIGHT_FAILED" -eq 0 ] || die "preflight failed; nothing was changed"
  info "preflight passed"
  report_channel

  # An existing PR makes the phase a no-op.
  local prs open_pr="" merged_pr=""
  prs="$(gh pr list --head "$branch" --base main --state all --json number,state,url \
    --jq '.[] | "\(.number) \(.state) \(.url)"')" || die "could not list pull requests"
  while read -r number state url; do
    [ -n "${number:-}" ] || continue
    case "$state" in
      OPEN) open_pr="$number $url" ;;
      MERGED) merged_pr="$number $url" ;;
    esac
  done <<<"$prs"
  if [ -n "$merged_pr" ]; then
    info "the release PR #${merged_pr% *} is already merged: ${merged_pr#* }"
    echo "Next: scripts/internal/release-cut.sh gate ${VERSION}"
    return 0
  fi
  if [ -n "$open_pr" ]; then
    info "the release PR #${open_pr% *} is already open: ${open_pr#* }"
    print_prepare_next
    return 0
  fi

  local remote_head
  remote_head="$(git ls-remote --heads origin "refs/heads/${branch}" | cut -f1)"
  if [ -n "$remote_head" ]; then
    info "${branch} is already pushed (${remote_head}); only opening the PR"
  else
    if git rev-parse --verify --quiet "refs/heads/${branch}" >/dev/null; then
      die "a local ${branch} exists but was never pushed; delete it (git branch -D ${branch})" \
        "and re-run"
    fi
    local today="${RELEASE_CUT_DATE:-$(date +%F)}"
    change git switch --quiet -c "$branch"
    if grep -Eq "^## \\[${VERSION//./\\.}\\] - Unreleased\$" CHANGELOG.md; then
      if [ "$DRY_RUN" = true ]; then
        echo "[dry-run] would date CHANGELOG.md: '## [${VERSION}] - ${today}'"
      else
        local tmp
        tmp="$(mktemp)"
        awk -v from="## [${VERSION}] - Unreleased" -v to="## [${VERSION}] - ${today}" \
          '$0 == from { print to; next } { print }' CHANGELOG.md >"$tmp"
        cat "$tmp" >CHANGELOG.md
        rm -f "$tmp"
      fi
      change git add CHANGELOG.md
      change git commit --quiet -m "$title"
    else
      info "CHANGELOG.md [${VERSION}] already carries a date; no commit needed"
    fi
    change git push --quiet -u origin "$branch"
    if [ "$DRY_RUN" = false ]; then
      remote_head="$(git ls-remote --heads origin "refs/heads/${branch}" | cut -f1)"
      local local_head
      local_head="$(git rev-parse HEAD)"
      [ "$remote_head" = "$local_head" ] \
        || die "push not visible on origin (${remote_head:-none} != ${local_head}); push again"
      info "pushed ${branch} at ${local_head}"
    fi
    change git switch --quiet develop
  fi

  local body
  body="$(mktemp)"
  cat >"$body" <<EOF
Release v${VERSION}: develop into main.

- Dates the \`## [${VERSION}]\` section of CHANGELOG.md.
- Merge with a merge commit (\`gh pr merge <PR> --merge\`), never squash or rebase.
- After the merge: \`scripts/internal/release-cut.sh gate ${VERSION}\` waits for main's push
  runs, runs the Release Candidate gate and prints the tag commands.

Opened by \`scripts/internal/release-cut.sh prepare ${VERSION}\`.
EOF
  if [ "$DRY_RUN" = true ]; then
    echo "[dry-run] would run: gh pr create --base main --head ${branch} --title \"${title}\""
    sed 's/^/[dry-run]   | /' "$body"
  else
    gh pr create --base main --head "$branch" --title "$title" --body-file "$body"
  fi
  rm -f "$body"
  print_prepare_next
}

print_prepare_next() {
  echo ""
  echo "Next:"
  if node -e 'process.exit(require("./.github/branch-protection.json")?.branches?.main?.pending ? 0 : 1)' \
    2>/dev/null; then
    echo "  1. (Admin, now) main still has pending required checks; apply them:"
    echo "     scripts/internal/apply-branch-protection.sh --branch main --target pending --apply"
  fi
  echo "  - When the PR is green: gh pr merge <PR> --merge"
  echo "    then gh pr view <PR> --json state -q .state must print MERGED"
  echo "  - Then: scripts/internal/release-cut.sh gate ${VERSION}"
}

# ---------------------------------------------------------------------------
# gate

# "<id> <status> <conclusion>" of the newest run of workflow $1 on $SHA for event $2.
newest_run() {
  gh run list --workflow "$1" --commit "$SHA" --event "$2" --limit 1 \
    --json databaseId,status,conclusion --jq '.[] | "\(.databaseId) \(.status) \(.conclusion)"'
}

# Wait until the newest $2-event run of workflow $1 on $SHA is green. A cancelled
# run is re-run once per run id; a failed one is fatal. With $3 = dispatch, a
# missing run is dispatched on main (once).
wait_green() {
  local wf="$1" event="$2" mode="${3:-}" waited=0 rerun_ids=" " dispatched=false
  local line id status conclusion
  while :; do
    line="$(newest_run "$wf" "$event")" || die "could not list runs of ${wf}"
    read -r id status conclusion <<<"${line:-}"
    if [ -z "${id:-}" ]; then
      if [ "$mode" = dispatch ] && [ "$dispatched" = false ]; then
        local main_tip
        main_tip="$(git ls-remote --heads origin refs/heads/main | cut -f1)"
        [ "$main_tip" = "$SHA" ] \
          || die "main moved on (${main_tip}) since the release merge ${SHA}; a candidate" \
            "dispatched on main would grade the newer tip. Release the new tip or dispatch on" \
            "the release commit by hand."
        info "${wf}: no run on ${SHA}; dispatching it on main"
        change gh workflow run "$wf" --ref main
        dispatched=true
      else
        info "${wf}: no ${event} run on ${SHA} yet"
      fi
    elif [ "$status" != completed ]; then
      info "${wf}: run ${id} is ${status}"
    else
      case "$conclusion" in
        success)
          info "${wf}: run ${id} is green"
          return 0
          ;;
        cancelled)
          if [ "${rerun_ids#* "$id" }" = "$rerun_ids" ]; then
            info "${wf}: run ${id} was cancelled; re-running it"
            change gh run rerun "$id"
            rerun_ids="${rerun_ids}${id} "
          else
            die "${wf}: run ${id} was cancelled again; check it: gh run view ${id}"
          fi
          ;;
        *)
          die "${wf}: run ${id} concluded '${conclusion}' on ${SHA}. Fix it on develop and" \
            "release again, or re-run a flaky job: gh run rerun ${id} --failed"
          ;;
      esac
    fi
    if [ "$DRY_RUN" = true ]; then
      echo "[dry-run] would wait for ${wf} on ${SHA}"
      return 0
    fi
    [ "$waited" -lt "$TIMEOUT" ] || die "timed out after ${TIMEOUT}s waiting for ${wf}"
    sleep "$POLL"
    waited=$((waited + POLL))
  done
}

cmd_gate() {
  local branch="chore/release-${VERSION}" tag="v${VERSION}" line number state
  if [ -n "$PR" ]; then
    line="$(gh pr view "$PR" --json number,state,mergeCommit \
      --jq '"\(.number) \(.state) \(.mergeCommit.oid // "")"')" || die "could not read PR #${PR}"
  else
    line="$(gh pr list --head "$branch" --base main --state merged --limit 1 \
      --json number,state,mergeCommit \
      --jq '.[] | "\(.number) \(.state) \(.mergeCommit.oid // "")"')" \
      || die "could not list pull requests"
    [ -n "$line" ] || die "no merged PR from ${branch} into main; merge the release PR first" \
      "(or pass --pr <N>)"
  fi
  read -r number state SHA <<<"$line"
  [ "$state" = MERGED ] || die "PR #${number} is ${state}, not MERGED; merge it first:" \
    "gh pr merge ${number} --merge"
  [ -n "${SHA:-}" ] || die "PR #${number} has no merge commit"
  git fetch --quiet origin main || die "git fetch origin main failed"
  git merge-base --is-ancestor "$SHA" origin/main \
    || die "the merge commit ${SHA} of PR #${number} is not on origin/main"
  info "PR #${number} merged as ${SHA}"

  wait_green code-quality.yml push
  wait_green dev-build.yml push
  wait_green security-audit.yml push
  wait_green release-candidate.yml workflow_dispatch dispatch

  local token repo
  if [ "$DRY_RUN" = true ]; then
    echo "[dry-run] would run: node scripts/internal/release-integration-gate.mjs on ${SHA}"
  else
    token="$(gh auth token)" || die "gh is not logged in (gh auth login)"
    repo="$(repo_name)" || die "could not resolve the repository"
    RELEASE_GATE_LOCAL=1 RELEASE_SHA="$SHA" RELEASE_REF_NAME=main GITHUB_REPOSITORY="$repo" \
      GITHUB_TOKEN="$token" node scripts/internal/release-integration-gate.mjs \
      || die "the release integration gate failed on ${SHA}; see its output above"
    info "release integration gate passed on ${SHA}"
  fi

  echo ""
  report_channel
  echo ""
  echo "Tag the release (the only irreversible step; this script never runs it):"
  echo ""
  echo "  git fetch origin main && git tag -a ${tag} ${SHA} -m \"Release ${tag}\""
  echo "  git push origin ${tag}"
  echo ""
  echo "Then: scripts/internal/release-cut.sh watch ${VERSION}"
}

# ---------------------------------------------------------------------------
# watch

cmd_watch() {
  local tag="v${VERSION}" waited=0 line id status conclusion url
  [ -n "$(git ls-remote --tags origin "refs/tags/${tag}")" ] \
    || die "tag ${tag} is not on origin; run the tag commands that 'gate ${VERSION}' printed"
  while :; do
    line="$(gh run list --workflow release.yml --branch "$tag" --event push --limit 1 \
      --json databaseId,status,conclusion,url \
      --jq '.[] | "\(.databaseId) \(.status) \(.conclusion) \(.url)"')" \
      || die "could not list Release runs"
    read -r id status conclusion url <<<"${line:-}"
    if [ -z "${id:-}" ]; then
      info "no Release run for ${tag} yet"
    elif [ "$status" = completed ]; then
      break
    else
      info "Release run ${id} is ${status}: ${url}"
    fi
    if [ "$DRY_RUN" = true ]; then
      echo "[dry-run] would wait for the Release run of ${tag}"
      [ -n "${id:-}" ] && summarise_release "$id"
      return 0
    fi
    [ "$waited" -lt "$TIMEOUT" ] || die "timed out after ${TIMEOUT}s waiting for the Release run"
    sleep "$POLL"
    waited=$((waited + POLL))
  done

  info "Release run ${id} concluded '${conclusion}': ${url}"
  summarise_release "$id"
  [ "$conclusion" = success ] || exit 1
}

# Print the release-critical jobs of run $1, and the re-run line for failed smokes.
summarise_release() {
  local run="$1" jobs name job_conclusion smoke_failed=false
  jobs="$(gh run view "$run" --json jobs --jq '.jobs[] | "\(.conclusion)\t\(.name)"')" \
    || die "could not read the jobs of run ${run}"
  echo ""
  echo "Release-critical jobs:"
  while IFS=$'\t' read -r job_conclusion name; do
    case "$name" in
      "Verify Integration Lanes"* | "Verify Release Assets"* | "Publish Release"* \
        | "Install smoke - "* | "Mark Latest Release"*)
        printf '  %-10s %s\n' "${job_conclusion:-pending}" "$name"
        case "$name" in
          "Install smoke - "*)
            [ "$job_conclusion" = failure ] && smoke_failed=true
            ;;
        esac
        ;;
    esac
  done <<<"$jobs"
  if [ "$smoke_failed" = true ]; then
    echo ""
    echo "An install smoke failed. After checking it is not a release blocker, re-run it:"
    echo "  gh run rerun ${run} --failed"
  fi
}

# ---------------------------------------------------------------------------

DRY_RUN=false
PR=""
SUBCOMMAND=""
VERSION=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -h | --help)
      usage
      exit 0
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --pr)
      [ -n "${2:-}" ] || die "--pr needs a PR number"
      PR="$2"
      shift 2
      ;;
    prepare | gate | watch)
      [ -z "$SUBCOMMAND" ] || die "only one subcommand at a time"
      SUBCOMMAND="$1"
      shift
      ;;
    -*)
      die "unknown option '$1'"
      ;;
    *)
      [ -z "$VERSION" ] || die "unexpected argument '$1'"
      VERSION="${1#v}"
      shift
      ;;
  esac
done

if [ -z "$SUBCOMMAND" ] || [ -z "$VERSION" ]; then
  usage >&2
  exit 2
fi
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] \
  || die "'${VERSION}' is not a version like 0.1.0"
[ -z "$PR" ] || [ "$SUBCOMMAND" = gate ] || die "--pr only applies to gate"
[ "$DRY_RUN" = false ] || info "dry run: nothing will be changed"

SHA=""
case "$SUBCOMMAND" in
  prepare) cmd_prepare ;;
  gate) cmd_gate ;;
  watch) cmd_watch ;;
esac
