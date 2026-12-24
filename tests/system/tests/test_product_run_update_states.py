"""Product run: Settings ▸ Updates with no stable release published (#7325, audit U-04).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). The "No stable release yet" state (#7233) is what every
user of a stable build sees until the first stable release exists, and no run
had captured it. One step with a window capture:

* ``settings.updates.no-stable-release``: against a loopback feed whose stable
  path answers 404 (as GitHub does while only pre-releases are published),
  Check for updates reads "No stable release yet", offers nothing to download and
  records the check.

The feed is :class:`termihub_harness.release_feed.ReleaseFeed`; no request
leaves the machine. A build that reads another channel (a develop build, or
one that does not check at all) cannot reach the state and is recorded as not
tested. The ``test_grade_*`` functions grade fixed values without an app
(normal lane).
"""

from __future__ import annotations

from typing import ClassVar

import pytest

from termihub_harness import SettingsUi, SidebarUi, SystemTest, TabsUi
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.december_features import no_stable_release_problems
from termihub_harness.release_feed import (
    HTTP_BASE_ENV,
    NO_STABLE_RELEASES,
    STABLE_PATH,
    ReleaseFeed,
)

LATEST = "update-latest-version"
#: What the row reads while no check has finished (``UpdateSettings.tsx``).
NO_RESULT_YET = ("", "—", "Checking…", "Not checked yet", "Not checked since launch")


# ── app-free grade tests ──────────────────────────────────────────────────
def test_grade_the_no_stable_release_state_passes():
    assert (
        no_stable_release_problems(
            "No stable release yet", offers_download=False, last_checked="11 Dec 2026, 09:14"
        )
        == []
    )


def test_grade_a_failure_or_an_up_to_date_claim_fails():
    for shown in ("Check failed", "Up to date", None):
        problems = no_stable_release_problems(shown, offers_download=False, last_checked="now")
        assert len(problems) == 1 and "Latest version row" in problems[0]


def test_grade_an_offered_download_or_an_unrecorded_check_fails():
    problems = no_stable_release_problems(
        "No stable release yet", offers_download=True, last_checked="Never"
    )
    assert len(problems) == 2
    assert any("offers a version" in p for p in problems)
    assert any("not shown as done" in p for p in problems)


# ── live grade ────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
class TestProductRunUpdateStates(ProductRunUi, SettingsUi, TabsUi, SidebarUi, SystemTest):
    phase = "Updates"
    request_timeout = 90.0
    feed: ClassVar[ReleaseFeed]

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        env = super().extra_app_env(request)
        cls.feed = ReleaseFeed(NO_STABLE_RELEASES)
        request.addfinalizer(cls.feed.close)
        return {**env, HTTP_BASE_ENV: cls.feed.base}

    def _latest(self) -> str:
        return self.driver.get_text(LATEST).strip() if self.driver.exists(LATEST) else ""

    def test_10_no_stable_release(self):
        with self.step(
            "settings.updates.no-stable-release",
            "With no stable release published, Check for updates says so instead of failing (#7233)",
            expect="Settings ▸ Updates with the Latest version row reading 'No stable "
            "release yet', a Last checked time, and no error or download offer",
            expect_testid=LATEST,
        ):
            self.feed.paths.clear()
            self.open_settings_category("updates")
            self.wait(lambda: self.driver.exists("update-check-now"), what="the Check for updates button")
            self.driver.click("update-check-now")
            self.wait(
                lambda: self._latest() not in NO_RESULT_YET,
                timeout=30,
                what="the update check to finish",
            )
            shown = self._latest()
            self.evidence(f"Latest version: {shown!r}; feed requests: {self.feed.paths}")
            if STABLE_PATH not in self.feed.paths:
                raise pytest.skip.Exception(
                    f"this build does not read the stable feed (it shows {shown!r}), so it "
                    "has no 'No stable release yet' state"
                )
            last_checked = (
                self.driver.get_text("update-last-checked").strip()
                if self.driver.exists("update-last-checked")
                else None
            )
            self.evidence(f"Last checked: {last_checked!r}")
            problems = no_stable_release_problems(
                shown,
                offers_download=self.driver.exists("update-latest-version-label"),
                last_checked=last_checked,
            )
            assert not problems, problems
