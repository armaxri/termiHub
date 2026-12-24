"""The update check, graded against a loopback feed instead of GitHub (#5388).

The harness profile turns automatic update checks off for every test app
(:mod:`termihub_harness.profile_defaults`), and this suite points the app's
update client at an in-process feed with ``TERMIHUB_TEST_HTTP_BASE`` (a
test-bridge-only seam: ``https://api.github.com/<path>`` is fetched from
``<base>/api.github.com/<path>``). It grades both halves of the contract:

* no automatic update request reaches the feed after launch, even past the
  frontend's 5-second startup check (the backend honours ``autoCheck=false``);
* "Check for updates" does reach it, and the newer release it serves is shown. No
  request leaves the machine, so the egress probe has nothing to report.

The feed answers both channels: ``releases/latest`` (stable) and the rolling
``dev-develop-latest`` pre-release (develop builds). A build that does not
check at all says "Not checked for this build" and must not call the feed.

A second suite serves no stable release at all (#7325): GitHub
answers ``releases/latest`` with 404 while only pre-releases are published, and
the page must then read "No stable release yet" (#7233), not "Check failed" and
not "Up to date". The feed stand-in itself is graded without an app.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from typing import Any

import pytest

from termihub_harness import SettingsUi, SystemTest
from termihub_harness.release_feed import (
    DEVELOP_PATH,
    FEED_COMMIT,
    FEED_VERSION,
    HTTP_BASE_ENV,
    NO_STABLE_RELEASES,
    STABLE_PATH,
    ReleaseFeed,
)

#: Past the frontend's 5 s startup check, with margin for a slow runner.
STARTUP_QUIET_SECONDS = 9.0

#: What the "Latest version" row reads while no check has finished
#: (``UpdateSettings.tsx``; the "not checked" wording is #5615's).
_NO_RESULT_YET = ("", "—", "Checking…", "Not checked yet", "Not checked since launch")


def _get(url: str) -> tuple[int, Any]:
    try:
        with urllib.request.urlopen(url, timeout=5) as response:  # noqa: S310 - loopback
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read())


# ── app-free: the feed stand-in ───────────────────────────────────────────
def test_the_feed_serves_both_channels_and_records_each_request():
    feed = ReleaseFeed()
    try:
        status, body = _get(feed.base + STABLE_PATH)
        assert status == 200 and body["tag_name"] == f"v{FEED_VERSION}"
        status, body = _get(feed.base + DEVELOP_PATH)
        assert status == 200 and body["target_commitish"] == FEED_COMMIT
        assert feed.paths == [STABLE_PATH, DEVELOP_PATH]
    finally:
        feed.close()


def test_a_feed_without_a_stable_release_answers_404_as_github_does():
    feed = ReleaseFeed(NO_STABLE_RELEASES)
    try:
        status, body = _get(feed.base + STABLE_PATH)
        assert status == 404 and body == {"message": "Not Found"}
        status, _ = _get(feed.base + DEVELOP_PATH)
        assert status == 200, "only the stable feed is empty"
        assert feed.paths == [STABLE_PATH, DEVELOP_PATH]
    finally:
        feed.close()


def test_the_no_result_wordings_do_not_hide_a_finished_check():
    # A finished check must end the wait in both suites, whatever it reads.
    finished = ("No stable release yet", "Up to date", "Check failed", "Not checked for this build")
    assert not set(finished) & set(_NO_RESULT_YET)


@pytest.mark.integration
class TestUpdateCheckAgainstALoopbackFeed(SettingsUi, SystemTest):
    feed: ReleaseFeed

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        cls.feed = ReleaseFeed()
        request.addfinalizer(cls.feed.close)
        return {HTTP_BASE_ENV: cls.feed.base}

    _NO_RESULT_YET = _NO_RESULT_YET

    def _latest_version_text(self) -> str:
        if not self.driver.exists("update-latest-version"):
            return ""
        return self.driver.get_text("update-latest-version").strip()

    @pytest.mark.smoke
    def test_no_automatic_check_then_check_now_reads_the_feed(self):
        if self.feed.paths:
            # A rerun in the same app: grade a fresh launch against a clean
            # feed, or this attempt only repeats what the last one left behind.
            self.feed.paths.clear()
            self.restart_app()
        assert self.persisted_settings()["updates"]["autoCheck"] is False
        time.sleep(STARTUP_QUIET_SECONDS)
        assert self.feed.paths == [], (
            f"automatic update check reached the feed despite autoCheck=false: {self.feed.paths}"
        )

        self.open_settings_category("updates")
        self.wait(lambda: self.driver.exists("update-check-now"), what="the Check for updates button")
        self.driver.click("update-check-now")
        self.wait(
            lambda: self._latest_version_text() not in self._NO_RESULT_YET,
            timeout=30,
            what="the update check to finish",
        )
        shown = self._latest_version_text()
        if shown == "Not checked for this build":
            assert self.feed.paths == [], "a build without a channel must not check"
            return
        assert self.feed.paths and set(self.feed.paths) <= {STABLE_PATH, DEVELOP_PATH}, (
            f"Check for updates fetched {self.feed.paths} from the loopback feed"
        )
        if self.feed.paths[-1] == STABLE_PATH:
            assert shown == f"v{FEED_VERSION}", f"stable feed offered v{FEED_VERSION}, UI: {shown!r}"
        else:
            # A build without an embedded commit time cannot order itself
            # against the feed and stays "Up to date"; the request is the grade.
            assert FEED_COMMIT[:7] in shown or shown == "Up to date", (
                f"develop feed offered {FEED_COMMIT}, UI: {shown!r}"
            )


@pytest.mark.integration
class TestUpdateCheckWhenNoStableReleaseExists(SettingsUi, SystemTest):
    """#7233 in the real app: a 404 from the stable feed is a state, not a failure."""

    feed: ReleaseFeed

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        cls.feed = ReleaseFeed(NO_STABLE_RELEASES)
        request.addfinalizer(cls.feed.close)
        return {HTTP_BASE_ENV: cls.feed.base}

    def _latest_version_text(self) -> str:
        if not self.driver.exists("update-latest-version"):
            return ""
        return self.driver.get_text("update-latest-version").strip()

    def test_check_now_reads_no_stable_release_yet(self):
        self.feed.paths.clear()
        self.open_settings_category("updates")
        self.wait(lambda: self.driver.exists("update-check-now"), what="the Check for updates button")
        self.driver.click("update-check-now")
        self.wait(
            lambda: self._latest_version_text() not in _NO_RESULT_YET,
            timeout=30,
            what="the update check to finish",
        )
        shown = self._latest_version_text()
        if shown == "Not checked for this build":
            assert self.feed.paths == [], "a build without a channel must not check"
            return
        assert self.feed.paths, "Check for updates did not reach the loopback feed"
        if self.feed.paths[-1] != STABLE_PATH:
            # A develop build reads its own feed, which this suite still serves;
            # it never asks for a stable release, so it has no such state.
            assert set(self.feed.paths) == {DEVELOP_PATH}, self.feed.paths
            assert shown != "No stable release yet", shown
            return
        assert shown == "No stable release yet", (
            f"the stable feed answered 404; the page reads {shown!r}"
        )
        # A state, not an error and not an offer: nothing to download, no failure.
        assert not self.driver.exists("update-latest-version-label")
        # The check still counts as done: its time is recorded, so the hourly
        # limit holds and the feed is not asked again at every launch.
        assert self.persisted_settings()["updates"].get("lastCheckTime"), (
            "a 404 check left no lastCheckTime"
        )
