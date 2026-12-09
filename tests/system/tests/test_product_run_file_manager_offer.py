"""Product run: the one-time file-manager offer is a toast (#5753).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). Maintainer decision 2026-11-13: the "Open in termiHub"
file-manager offer is shown **once**, as a toast with *Not now* and the primary
*Add to Finder* side by side (#5845; the place follows the platform), closing it
counts as *Not now*, and *Not now* says where it lives: Settings ▸ Open in
termiHub (#5616). It never shows in a session with the crash banner. The docked
bottom bar it replaced (#5638) is gone.

The grade:

1. A fresh, crash-free profile with nothing saved does not show the offer yet:
   the start screen's first step comes first (#6578). Once a connection is
   saved (seeded, then relaunched) the offer shows as a toast with Not now and
   the primary Add to … next to it (no docked bar), using "▸" like the rest of
   the app, and records at once that it was shown (#7033).
2. *Not now* closes it and leaves a note pointing at Settings ▸ Open in
   termiHub; after a relaunch the offer does not come back.
3. A profile that has not had the offer yet but starts with a crash report shows
   the crash banner and no offer, not even after the banner is closed.

Nothing is installed: the grade never presses *Add to …*, so the user's real
file-manager registration is never touched.

Every other suite's fresh profile counts the offer as already shown (the
harness's hermetic defaults); this one opts out with ``file_manager_offer``.
"""

from __future__ import annotations

import json
import time

import pytest

from termihub_harness import CrashReportUi, SettingsUi, SystemTest
from termihub_harness.product_run.file_manager_settings import (
    OFFER_LATER,
    later_note_problems,
    measure_offer,
    offer_problems,
    offer_ready_connections,
    saved_connection_count,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.store_versions import current_store_version
from termihub_harness.ui.diagnostics import CRASH_NOTICE, CRASH_NOTICE_DISMISS, crash_report_name

pytestmark = [pytest.mark.product_run, pytest.mark.integration]

OFFER = "file-manager-offer"
OFFER_NOT_NOW = "file-manager-offer-not-now"
#: The docked bar the toast replaced (#5638); it must never render again.
OLD_BANNER = "shell-integration-banner"
#: How long the offer must stay away where it must not show.
QUIET_SECONDS = 6.0
#: How long the empty first launch must stay without the offer (#6578).
EMPTY_PROFILE_QUIET_SECONDS = 3.0


class TestProductRunFileManagerOffer(ProductRunUi, CrashReportUi, SettingsUi, SystemTest):
    phase = "File-manager offer"
    #: Keep the offer pending in the fresh profile (the harness default hides it).
    file_manager_offer = True

    def _offer_shown_flag(self) -> object:
        """``shellIntegration.firstLaunchBannerDismissed`` in ``settings.json``."""
        si = self.persisted_settings().get("shellIntegration") or {}
        return si.get("firstLaunchBannerDismissed") if isinstance(si, dict) else None

    def _assert_no_offer_for(self, seconds: float) -> None:
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            assert not self.driver.exists(OFFER), "the file-manager offer toast showed"
            assert not self.driver.exists(OLD_BANNER), "the docked file-manager bar is back"
            time.sleep(0.25)

    def _saved_connections(self) -> int:
        path = self.config_dir / "connections.json"
        if not path.exists():
            return 0
        return saved_connection_count(json.loads(path.read_text(encoding="utf-8")))

    def _seed_saved_connection(self) -> None:
        """While the app is down: one saved connection, so the offer is due (#6578)."""
        doc = offer_ready_connections(current_store_version("connections.json"))
        (self.config_dir / "connections.json").write_text(
            json.dumps(doc, indent=2) + "\n", encoding="utf-8"
        )

    def _forget_offer_and_seed_crash(self) -> None:
        """While the app is down: offer not shown yet, and a crash report waiting."""
        si = self.persisted_settings().get("shellIntegration") or {}
        self.write_settings_file(shellIntegration={**si, "firstLaunchBannerDismissed": False})
        self.seed_local_crash_report(
            crash_report_name(),
            "termiHub product run: SEEDED crash report (not a real crash).\n"
            "It exists only to check the file-manager offer stays away (#5753).\n",
        )

    def test_10_offer_is_a_toast(self):
        with self.step(
            "fm-offer.toast",
            "A crash-free launch with a saved connection offers 'Open in termiHub' once, as a "
            "toast (#5753, #6578)",
            expect="the main window with one toast at the bottom right: 'Add “Open in termiHub” "
            "to Finder?' (File Explorer / your file manager elsewhere), Not now and a filled "
            "'Add to Finder' button side by side at the right; no docked bar at the bottom",
        ):
            # Nothing saved yet: the start screen's first step comes first and
            # the offer stays pending (#6578).
            assert self._saved_connections() == 0, "the fresh profile already has connections"
            self._assert_no_offer_for(EMPTY_PROFILE_QUIET_SECONDS)
            assert self._offer_shown_flag() is not True, "the offer was recorded as shown"
            self.evidence(
                f"no offer within {EMPTY_PROFILE_QUIET_SECONDS:.0f}s of an empty first launch"
            )
            # The first crash-free launch with a saved connection offers it (#7033).
            self.restart_app(self._seed_saved_connection)
            self.wait(lambda: self.driver.exists(OFFER), what="the file-manager offer toast")
            time.sleep(0.4)  # let the toast finish sliding in before measuring
            measured = measure_offer(self.driver)
            self.evidence(f"measured {measured}")
            problems = offer_problems(measured)
            assert not problems, "; ".join(problems)
            assert not self.driver.exists(OLD_BANNER), "the docked file-manager bar still shows"
            assert not self.driver.exists(CRASH_NOTICE), "a crash banner shows beside the offer"
            self.wait(
                lambda: self._offer_shown_flag() is True,
                what="the offer recorded as shown in settings.json",
            )

    def test_20_not_now_and_never_again(self):
        with self.step(
            "fm-offer.not-now",
            "Not now closes the offer and says where to find it; it does not come back after a "
            "relaunch (#5753, #5845)",
            expect="the relaunched main window without the file-manager offer toast",
        ):
            self.require("fm-offer.toast")
            self.driver.click(OFFER_NOT_NOW)
            self.wait(lambda: not self.driver.exists(OFFER), what="the offer toast to close")
            self.wait(lambda: self.driver.exists(OFFER_LATER), what="the where-to-find-it note")
            note = self.driver.get_text(OFFER_LATER)
            self.evidence(f"Not now note: {note!r}")
            self.shot(label="not-now-note", expect=OFFER_LATER)
            problems = later_note_problems(note)
            assert not problems, "; ".join(problems)
            self.restart_app()
            self._assert_no_offer_for(QUIET_SECONDS)
            self.evidence(f"no offer within {QUIET_SECONDS:.0f}s of the relaunch")

    def test_30_never_with_crash_banner(self):
        with self.step(
            "fm-offer.crash-session",
            "The offer never shows in a session with the crash banner, even once it is closed "
            "(#5753)",
            expect="the main window after the crash banner was closed, with no file-manager "
            "offer toast",
        ):
            self.require("fm-offer.toast")
            self.restart_app(self._forget_offer_and_seed_crash)
            self.wait_notice_visible(CRASH_NOTICE)
            self._assert_no_offer_for(2.0)
            self.driver.click(CRASH_NOTICE_DISMISS)
            self.wait(lambda: not self.driver.exists(CRASH_NOTICE), what="the banner to close")
            self._assert_no_offer_for(QUIET_SECONDS)
            # It was not shown, so a later crash-free launch still offers it.
            assert self._offer_shown_flag() is False, "the offer was recorded as shown"
            self.evidence("no offer in the crash session; still pending for a later launch")
