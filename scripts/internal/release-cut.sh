#!/usr/bin/env bash
#
# Release driver for the maintainer (#6274): prepare -> gate -> print the tag
# command -> watch -> verify -> backmerge.
#
# Usage: scripts/internal/release-cut.sh <prepare|gate|watch|verify|backmerge> <X.Y.Z>
#                                        [--dry-run] [--pr <N>]
#                                        [--override "<reason>"]
#
#   prepare <X.Y.Z>  On a clean develop that equals origin/develop, check that
#                    origin/main is an ancestor (#6273), that no docs/changes
#                    fragment is left (#6272) while docs/changes/README.md is still
#                    there (#7216), that every version source is X.Y.Z
#                    (release-check.sh --versions-only) and that CHANGELOG.md has a
#                    "## [X.Y.Z]" section. It also refuses (#7311) without a green
#                    release dry run newer than the last change to the release
#                    workflows, the Tauri bundle configs (updater key), the
#                    release/updater scripts (stable channel) and the updater
#                    secrets, without a green nightly System Integration on
#                    develop, and without a green Update Rehearsal
#                    (release-cut-readiness.mjs). Then date that heading, cut
#                    chore/release-X.Y.Z, commit "chore: release vX.Y.Z", push it,
#                    verify the push with ls-remote and open the PR into main. The
#                    PR body carries two boxes the maintainer ticks before
#                    merging: the X11 licensing sign-off (docs/licensing.md) and
#                    the admin branch-protection step.
#                    The push runs the pre-push hook (ci-local.sh --quick, a few
#                    minutes) and shows its output; if it fails, prepare switches
#                    back to develop and deletes the local branch, so fix the
#                    cause and re-run. Re-running reuses the pushed branch and
#                    the open PR.
#   gate <X.Y.Z>     Require the release PR to be MERGED and take its merge commit.
#                    Dispatch update-rehearsal.yml on main if no run exists on the
#                    commit. Wait for that commit's Code Quality, Build, Dev Build
#                    and Security Audit push runs (re-running a cancelled one),
#                    dispatch release-candidate.yml on main if no run exists on
#                    the commit, wait for the Update Rehearsal and the Release
#                    Candidate, run release-integration-gate.mjs (which requires
#                    all six) and print the two tag commands.
#                    prepare and gate both print the release channel
#                    (release-channel.sh, TERMIHUB_STABLE_RELEASE): a WARNING when
#                    the tag would be a prerelease that update checks never see.
#   watch <X.Y.Z>    Follow the Release run of tag vX.Y.Z and summarise Verify
#                    Integration Lanes, Verify Release Assets, Publish Release, the
#                    five install smokes and Mark Latest Release. On a green run
#                    it prints the after-release steps, the first-hour checks first.
#   verify <X.Y.Z>   The first-hour checks of the published release (#7641),
#                    read-only (release-verify.mjs): the Release run is green,
#                    vX.Y.Z is published, not a prerelease and has notes, every
#                    expected asset is attached, each agent matches its .sha256,
#                    latest.json is right and its signatures verify against the
#                    updater key, every asset passes `gh attestation verify`, and
#                    releases/latest plus the updater endpoint serve vX.Y.Z.
#                    Add --attestations installers|none to check fewer assets.
#   backmerge <X.Y.Z>
#                    After the release: on a clean develop that equals
#                    origin/develop, merge origin/main into
#                    chore/back-merge-X.Y.Z with a merge commit, push it and open
#                    the PR into develop (#6273: without it the next prepare
#                    refuses on ancestry). A conflict or a failed push aborts,
#                    switches back to develop and deletes the local branch.
#
#   --dry-run        Run every read-only check and print each change instead of
#                    making it. Never waits: gate and watch report one pass.
#   --pr <N>         gate: use PR <N> instead of looking up chore/release-X.Y.Z.
#   --attestations all|installers|none
#                    verify: which assets `gh attestation verify` checks
#                    (default all, about 600 MB of downloads).
#   --override "<reason>"
#                    prepare only, for an emergency (maintainer decision
#                    2026-12-11): cut even though entry conditions of
#                    release-cut-readiness.mjs fail (the release dry run, the
#                    develop nightly, the Update Rehearsal). Each overridden
#                    condition is printed, and the PR body gets an "Override"
#                    section with the reason and the list, so the merge review
#                    sees it. The reason must not be empty. It never overrides
#                    the clean tree, develop == origin/develop, main ancestry, the
#                    fragments, the version sources, the CHANGELOG section, an
#                    unreadable readiness check or the pre-push hook.
#   -h, --help       Show this help and exit.
#
# It NEVER tags, merges a PR, creates or edits a release, or changes repository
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
  # The header comment, from line 3 to the first line that is not a comment.
  awk 'NR < 3 { next } !/^#/ { exit } { sub(/^# ?/, ""); print }' "${BASH_SOURCE[0]}"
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

# The X11 licensing sign-off the maintainer records in the release PR (#7312).
# Fixed wording: docs/licensing.md -> "Maintainer sign-off" quotes the same line
# and release-cut.test.mjs fails when the two differ.
X11_SIGNOFF="X11 licensing: maintainer sign-off (arm's-length stance, docs/licensing.md). I confirm"
X11_SIGNOFF="${X11_SIGNOFF} that this release does not host, bundle, redistribute or link against"
X11_SIGNOFF="${X11_SIGNOFF} any X server: VcXsrv (GPL-3.0) and XQuartz (MIT/APSL-2.0) are installed by"
X11_SIGNOFF="${X11_SIGNOFF} winget, Homebrew or the user and run as separate processes that termiHub"
X11_SIGNOFF="${X11_SIGNOFF} talks to only over the X11 protocol."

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

# Undo a branch this run cut but could not deliver ($1), say why ($2...) and
# stop. Leaves develop checked out with a clean tree and no local branch, which
# is exactly what a re-run needs. Nothing reached origin.
abort_branch() {
  local branch="$1"
  shift
  git merge --abort 2>/dev/null || true
  git restore --quiet --staged --worktree -- . 2>/dev/null || true
  git switch --quiet develop || die "$* (and could not switch back to develop)"
  git branch --quiet -D "$branch" 2>/dev/null || true
  die "$*" "Switched back to develop and deleted the local ${branch}; nothing was pushed." \
    "Fix the cause and re-run."
}

# Push the current branch $1 and verify it on origin. Not --quiet: the pre-push
# hook (scripts/hooks/pre-push -> ci-local.sh --quick) runs for minutes and its
# output is the only explanation of a refusal (#7311).
push_branch() {
  local branch="$1" remote_head local_head
  if [ "$DRY_RUN" = true ]; then
    echo "[dry-run] would run: git push -u origin ${branch}"
    return 0
  fi
  info "pushing ${branch} (the pre-push hook runs the quick local checks first)"
  git push -u origin "$branch" \
    || abort_branch "$branch" "git push of ${branch} failed (see the output above)."
  remote_head="$(git ls-remote --heads origin "refs/heads/${branch}" | cut -f1)"
  local_head="$(git rev-parse HEAD)"
  if [ -z "$remote_head" ]; then
    abort_branch "$branch" "the push of ${branch} is not visible on origin."
  fi
  [ "$remote_head" = "$local_head" ] \
    || die "origin/${branch} is ${remote_head}, not the pushed ${local_head}; someone else" \
      "pushed it. Compare them before going on."
  info "pushed ${branch} at ${local_head}"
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

  # Entry conditions (#7311): a fresh green release dry run, a green nightly
  # System Integration and a green Update Rehearsal on develop. Read-only.
  # Only these can be overridden (--override, maintainer decision 2026-12-11);
  # every check above protects correctness and always refuses.
  local readiness=0 readiness_err failed_conditions=""
  readiness_err="$(mktemp)"
  node scripts/internal/release-cut-readiness.mjs 2>"$readiness_err" || readiness=$?
  cat "$readiness_err" >&2
  failed_conditions="$(sed -n 's/^  FAIL: //p' "$readiness_err")"
  rm -f "$readiness_err"
  case "$readiness" in
    0) ;;
    1)
      if [ -n "$OVERRIDE_REASON" ]; then
        [ -n "$failed_conditions" ] || die "the entry conditions failed without naming one" \
          "(release-cut-readiness.mjs); refusing to override an unknown condition"
        OVERRIDDEN="$failed_conditions"
      else
        PREFLIGHT_FAILED=1
      fi
      ;;
    *) die "could not read the release dry run and the develop lanes (see above)" ;;
  esac

  if [ "$PREFLIGHT_FAILED" -ne 0 ] && [ -n "$OVERRIDDEN" ]; then
    die "preflight failed; nothing was changed. --override covers only the entry conditions" \
      "(release dry run, nightly, Update Rehearsal), never the other failures above"
  fi
  [ "$PREFLIGHT_FAILED" -eq 0 ] || die "preflight failed; nothing was changed"
  if [ -n "$OVERRIDDEN" ]; then
    local condition
    echo "release-cut: WARNING: --override: cutting despite failed entry conditions." >&2
    echo "release-cut: WARNING: reason: ${OVERRIDE_REASON}" >&2
    while IFS= read -r condition; do
      echo "release-cut: OVERRIDE: ${condition}" >&2
    done <<<"$OVERRIDDEN"
    info "preflight passed with overridden entry conditions (recorded in the PR body)"
  else
    [ -z "$OVERRIDE_REASON" ] \
      || info "--override given, but every entry condition holds; nothing is overridden"
    info "preflight passed"
  fi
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
    if [ -n "$OVERRIDDEN" ]; then
      echo "release-cut: WARNING: its body was not changed; add this Override section to it" \
        "by hand (gh pr edit ${open_pr% *}):" >&2
      print_override_section >&2
    fi
    print_prepare_next
    return 0
  fi

  local remote_head
  remote_head="$(git ls-remote --heads origin "refs/heads/${branch}" | cut -f1)"
  if [ -n "$remote_head" ]; then
    info "${branch} is already pushed (${remote_head}); only opening the PR"
  else
    if git rev-parse --verify --quiet "refs/heads/${branch}" >/dev/null; then
      # Left by an interrupted run. Only the release commit on top of develop is
      # safe to throw away; anything else is someone's work.
      local extra
      extra="$(git log --format=%s "develop..${branch}")"
      if [ -n "$extra" ] && [ "$extra" != "$title" ]; then
        die "a local ${branch} exists, was never pushed and holds other commits; look at it" \
          "(git log develop..${branch}), delete it (git branch -D ${branch}) and re-run"
      fi
      info "a local ${branch} from an interrupted run was never pushed; cutting it again"
      change git branch --quiet -D "$branch"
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
      change git commit --quiet -m "$title" \
        || abort_branch "$branch" "the commit '${title}' failed (a commit hook?)"
    else
      info "CHANGELOG.md [${VERSION}] already carries a date; no commit needed"
    fi
    push_branch "$branch"
    change git switch --quiet develop
  fi

  local body
  body="$(mktemp)"
  cat >"$body" <<EOF
Release v${VERSION}: develop into main.

- Dates the \`## [${VERSION}]\` section of CHANGELOG.md.
- Merge with a merge commit (\`gh pr merge <PR> --merge\`), never squash or rebase.

Before merging, the maintainer ticks:

- [ ] ${X11_SIGNOFF}
- [ ] Admin: main's pending required checks are applied
      (\`scripts/internal/apply-branch-protection.sh --branch main --target pending --apply\`),
      or \`.github/branch-protection.json\` has no \`branches.main.pending\` block any more.

- After the merge: \`scripts/internal/release-cut.sh gate ${VERSION}\` waits for main's push
  runs, runs the Release Candidate gate and prints the tag commands.

Opened by \`scripts/internal/release-cut.sh prepare ${VERSION}\`.
EOF
  if [ -n "$OVERRIDDEN" ]; then
    {
      echo ""
      print_override_section
    } >>"$body"
  fi
  if [ "$DRY_RUN" = true ]; then
    echo "[dry-run] would run: gh pr create --base main --head ${branch} --title \"${title}\""
    sed 's/^/[dry-run]   | /' "$body"
  else
    gh pr create --base main --head "$branch" --title "$title" --body-file "$body"
  fi
  rm -f "$body"
  print_prepare_next
}

# The "Override" section of the release PR body: the reason and every entry
# condition the cut overrode, so the merge review sees both.
print_override_section() {
  local condition
  echo "## Override"
  echo ""
  echo "This cut was prepared with \`--override\` (emergency override, maintainer decision"
  echo "2026-12-11): the entry conditions below failed and were overridden."
  echo ""
  echo "Reason: ${OVERRIDE_REASON}"
  echo ""
  echo "Overridden entry conditions:"
  echo ""
  while IFS= read -r condition; do
    echo "- ${condition}"
  done <<<"$OVERRIDDEN"
  echo ""
  echo "- [ ] Reviewer: the reason justifies releasing without these conditions."
}

print_prepare_next() {
  echo ""
  echo "Next:"
  if node -e 'process.exit(require("./.github/branch-protection.json")?.branches?.main?.pending ? 0 : 1)' \
    2>/dev/null; then
    echo "  1. (Admin, now) main still has pending required checks; apply them:"
    echo "     scripts/internal/apply-branch-protection.sh --branch main --target pending --apply"
  fi
  echo "  - (Maintainer) Record the X11 licensing sign-off: tick its line in the PR body"
  echo "    (docs/licensing.md -> Maintainer sign-off)"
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

# Dispatch workflow $1 on main unless a workflow_dispatch run of it already
# exists on $SHA. Called once per workflow, before its wait_green.
ensure_dispatched() {
  local wf="$1" line main_tip
  line="$(newest_run "$wf" workflow_dispatch)" || die "could not list runs of ${wf}"
  [ -z "$line" ] || return 0
  main_tip="$(git ls-remote --heads origin refs/heads/main | cut -f1)"
  [ "$main_tip" = "$SHA" ] \
    || die "main moved on (${main_tip}) since the release merge ${SHA}; ${wf}" \
      "dispatched on main would grade the newer tip. Release the new tip or dispatch on" \
      "the release commit by hand."
  info "${wf}: no run on ${SHA}; dispatching it on main"
  change gh workflow run "$wf" --ref main
}

# Wait until the newest $2-event run of workflow $1 on $SHA is green. A cancelled
# run is re-run once per run id; a failed one is fatal.
wait_green() {
  local wf="$1" event="$2" waited=0 rerun_ids=" "
  local line id status conclusion
  while :; do
    line="$(newest_run "$wf" "$event")" || die "could not list runs of ${wf}"
    read -r id status conclusion <<<"${line:-}"
    if [ -z "${id:-}" ]; then
      info "${wf}: no ${event} run on ${SHA} yet"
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

  # The six lanes release-integration-gate.mjs requires on this commit. The
  # rehearsal needs nothing from the push runs, so it starts first and runs
  # alongside them. The candidate is the longest run, so it is dispatched only
  # once the push runs are green and a red push run does not waste it.
  ensure_dispatched update-rehearsal.yml
  wait_green code-quality.yml push
  wait_green build.yml push
  wait_green dev-build.yml push
  wait_green security-audit.yml push
  ensure_dispatched release-candidate.yml
  wait_green update-rehearsal.yml workflow_dispatch
  wait_green release-candidate.yml workflow_dispatch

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
  print_after_release
}

# The steps that follow a green Release run. The back-merge comes first: the
# dated changelog commit and the merge commit exist only on main, and without
# them on develop the next prepare refuses on ancestry (#6273).
print_after_release() {
  echo ""
  echo "Next (after the release):"
  echo "  1. The first-hour checks (read-only): scripts/internal/release-cut.sh verify ${VERSION}"
  echo "  2. Merge main back into develop (merge commit, never squash or rebase):"
  echo "       scripts/internal/release-cut.sh backmerge ${VERSION}"
  echo "     then merge the PR it opens: gh pr merge <PR> --merge"
  echo "  3. Start the next cycle on develop: CHANGELOG.md keeps an empty '## [Unreleased]'"
  echo "     above '## [${VERSION}]', and new work goes into docs/changes fragments."
  echo "  4. If main's pending branch protection was applied for this release, promote it in"
  echo "     .github/branch-protection.json (move branches.main.pending.protection to"
  echo "     branches.main.protection, delete branches.main.pending) in a PR into develop."
  echo "  5. Post-Release Verification: docs/contributing.md"
}

# ---------------------------------------------------------------------------
# verify

# Read-only, so --dry-run changes nothing: the checks run either way.
cmd_verify() {
  local args=(--version "$VERSION")
  [ -z "$ATTESTATIONS" ] || args+=(--attestations "$ATTESTATIONS")
  node scripts/internal/release-verify.mjs "${args[@]}"
}

# ---------------------------------------------------------------------------
# backmerge

cmd_backmerge() {
  local branch="chore/back-merge-${VERSION}" title="chore: merge main back into develop after v${VERSION}"
  [ "$(git rev-parse --abbrev-ref HEAD)" = develop ] \
    || die "not on develop (on '$(git rev-parse --abbrev-ref HEAD)'); run: git switch develop"
  [ -z "$(git status --porcelain --untracked-files=no)" ] \
    || die "the working tree has uncommitted changes; commit or stash them first"
  git fetch --quiet origin develop main || die "git fetch origin failed"
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/develop)" ] \
    || die "develop is not equal to origin/develop; fix: git pull --ff-only"
  if git merge-base --is-ancestor origin/main HEAD; then
    info "origin/main is already an ancestor of develop; nothing to merge back"
    return 0
  fi

  local open_pr
  open_pr="$(gh pr list --head "$branch" --base develop --state open --json number,url \
    --jq '.[] | "\(.number) \(.url)"')" || die "could not list pull requests"
  if [ -n "$open_pr" ]; then
    info "the back-merge PR #${open_pr% *} is already open: ${open_pr#* }"
    echo "Next: gh pr merge ${open_pr% *} --merge"
    return 0
  fi

  if [ -n "$(git ls-remote --heads origin "refs/heads/${branch}" | cut -f1)" ]; then
    info "${branch} is already pushed; only opening the PR"
  else
    if git rev-parse --verify --quiet "refs/heads/${branch}" >/dev/null; then
      info "a local ${branch} from an interrupted run was never pushed; cutting it again"
      change git branch --quiet -D "$branch"
    fi
    info "merging origin/main ($(git rev-parse --short origin/main)) into ${branch}"
    change git switch --quiet -c "$branch"
    # git's own "Merge ..." message: commitlint skips it only with the capital M.
    change git merge --quiet --no-ff --no-edit origin/main \
      || abort_branch "$branch" "origin/main does not merge cleanly into develop." \
        "Resolve it by hand: git switch -c ${branch} origin/develop && git merge origin/main," \
        "fix the conflicts, commit with git's default message, push and open a PR into develop."
    push_branch "$branch"
    change git switch --quiet develop
  fi

  local body
  body="$(mktemp)"
  cat >"$body" <<EOF
Merges \`main\` back into \`develop\` after the v${VERSION} release (#6273).

The release commit (the dated \`## [${VERSION}]\` changelog heading) and the release
merge commit exist only on \`main\`. Until they are on \`develop\`, the next
\`release-cut.sh prepare\` refuses because \`origin/main\` is not an ancestor.

- Merge with a merge commit (\`gh pr merge <PR> --merge\`), never squash or rebase.

Opened by \`scripts/internal/release-cut.sh backmerge ${VERSION}\`.
EOF
  if [ "$DRY_RUN" = true ]; then
    echo "[dry-run] would run: gh pr create --base develop --head ${branch} --title \"${title}\""
    sed 's/^/[dry-run]   | /' "$body"
  else
    gh pr create --base develop --head "$branch" --title "$title" --body-file "$body"
  fi
  rm -f "$body"
  echo ""
  echo "Next: when the PR is green: gh pr merge <PR> --merge"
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
OVERRIDE_REASON=""
OVERRIDDEN=""
ATTESTATIONS=""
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
    --override | --override=*)
      if [ "$1" = --override ]; then
        [ "$#" -ge 2 ] && [ "${2#-}" = "$2" ] \
          || die "--override needs a reason: --override \"<why this cut cannot wait>\""
        OVERRIDE_REASON="$2"
        shift 2
      else
        OVERRIDE_REASON="${1#--override=}"
        shift
      fi
      # One line in the PR body; blank and whitespace-only reasons are refused.
      OVERRIDE_REASON="$(printf '%s' "$OVERRIDE_REASON" | tr '\r\n\t' '   ' \
        | sed 's/^ *//; s/ *$//')"
      [ -n "$OVERRIDE_REASON" ] \
        || die "--override needs a non-empty reason: --override \"<why this cut cannot wait>\""
      ;;
    --attestations)
      [ -n "${2:-}" ] || die "--attestations needs all, installers or none"
      ATTESTATIONS="$2"
      shift 2
      ;;
    prepare | gate | watch | verify | backmerge)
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
[ -z "$ATTESTATIONS" ] || [ "$SUBCOMMAND" = verify ] \
  || die "--attestations only applies to verify"
[ -z "$OVERRIDE_REASON" ] || [ "$SUBCOMMAND" = prepare ] \
  || die "--override only applies to prepare (gate grades the merged commit itself)"
[ "$DRY_RUN" = false ] || info "dry run: nothing will be changed"

SHA=""
case "$SUBCOMMAND" in
  prepare) cmd_prepare ;;
  gate) cmd_gate ;;
  watch) cmd_watch ;;
  verify) cmd_verify ;;
  backmerge) cmd_backmerge ;;
esac
