"""A portable launch leaves no termiHub file in the host profile (#5766).

#5764 moved every location termiHub writes to on its own into the portable
``data/`` folder: caches (``data/cache``), the WebView2 / WebKitGTK data
(``data/webview``) and temporary files (``data/tmp``, emptied at start and
exit). On macOS, where WKWebView cannot move its data folder, portable windows
use an in-memory web data store. This module launches a staged portable copy
(fresh root with a ``portable.marker``), opens a terminal, opens a second
window, quits normally, and then compares the host profile with a listing
taken before the first launch.

Which profile folders are compared (:func:`termihub_harness.portable.profile_roots`),
and only their ``com.termihub.app`` / ``termihub`` entries, read-only:

* **Linux**: the XDG config, data, cache and state homes. The harness points
  them at a scratch profile for every portable launch, so a broken rule lands
  there and never in the real ``~/.config`` / ``~/.local/share`` / ``~/.cache``.
* **Windows**: the real ``%APPDATA%`` and ``%LOCALAPPDATA%``: the Known Folder
  API ignores environment overrides. Any other test app writes there too, so
  the nightly lane runs this module in its single-worker OS-input step, with
  no other app running (see ``.github/workflows/system-integration.yml``).
* **macOS**: the real ``~/Library`` folders, including
  ``~/Library/WebKit/com.termihub.app``. WebKit writes there whatever ``HOME``
  says, and an installed termiHub shares the bundle id, so this is a
  guided-manual check: quit your installed termiHub first, then run
  ``./pytest.sh --manual -k guided_portable_profile -s``. It only lists files
  and compares sizes and modification times; it never changes or deletes
  anything under ``~/Library``.

What docs/privacy.md lists as unavoidable (on macOS, the system's own per-app
state such as saved window state) is printed, not failed.

The automated half runs in the nightly System Integration lane on Linux and
Windows. The resolver and Tauri's path override are unit-tested in
``app/src-tauri/src/utils/app_dirs_tests.rs``; the footprint helpers in
``tests/test_portable_staging.py``.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Callable, ClassVar, Optional

import pytest

from termihub_harness import ManualUi, SystemTest, TerminalUi, WindowsUi
from termihub_harness import portable

pytestmark = pytest.mark.integration

#: How long a normal quit may take (session teardown runs on the way out).
EXIT_TIMEOUT = 30.0

#: Skip reason of the automated check on macOS (see the skip allowlist).
MACOS_SKIP = (
    "the macOS portable profile check is guided-manual (WebKit writes to the real ~/Library)"
)

#: A staging file the harness drops into ``data/tmp/`` while the app runs, as a
#: VS Code edit copy would; a normal quit must remove it with the folder.
STAGED_TEMP_FILE = "harness-staged.txt"


class _PortableProfileJourney(WindowsUi, TerminalUi, SystemTest):
    """Launch, second window, quit; then diff the host profile (not collected)."""

    portable_mode = portable.MARKER

    #: The profile's termiHub entries before the suite's first launch.
    _profile_before: ClassVar[dict[str, tuple[int, int]]] = {}

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        # Called once, before the suite's app is created and launched, so the
        # very first start of the fresh portable copy is inside the window.
        cls._profile_before = portable.profile_footprint(portable.profile_roots(os.environ))
        return {}

    @property
    def data_dir(self) -> Path:
        root = self.app.portable_root
        assert root is not None, "suite must set portable_mode"
        return portable.data_dir(root)

    def run_journey(self, before_quit: Optional[Callable[[], None]] = None) -> list[str]:
        """Use both windows, quit normally; return the changed profile paths."""
        assert self.driver.get_state("isPortableMode") is True
        self.ensure_terminal()
        second = self.open_new_window()
        self.wait(
            lambda: second.get_state("isPortableMode") is True,
            what="the second window to report portable mode",
        )
        temp_dir = self.data_dir / portable.TEMP_SUBDIR
        temp_dir.mkdir(exist_ok=True)
        (temp_dir / STAGED_TEMP_FILE).write_text("staged by the harness\n", encoding="utf-8")
        if before_quit is not None:
            before_quit()

        self.driver.exit_app()
        assert self.app.wait_exited(EXIT_TIMEOUT), (
            f"the portable app did not quit within {EXIT_TIMEOUT}s"
        )
        after = portable.profile_footprint(portable.profile_roots(self.app.launch_env()))
        return portable.changed_paths(self._profile_before, after)

    def assert_temp_dir_gone(self) -> None:
        temp_dir = self.data_dir / portable.TEMP_SUBDIR
        assert not temp_dir.exists(), f"{temp_dir} should be removed when termiHub quits"


@pytest.mark.skipif(sys.platform == "darwin", reason=MACOS_SKIP)
class TestPortableLaunchLeavesNoProfileFiles(_PortableProfileJourney):
    """Linux / Windows: everything stays in ``data/`` (#5766)."""

    def test_portable_launch_writes_nothing_to_the_host_profile(self):
        if sys.platform.startswith("linux"):
            # The redirect this check relies on: a scratch profile, not ~/.
            env = self.app.launch_env()
            scratch = self.app.log_path.parent
            for var in ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"):
                assert Path(env[var]).is_relative_to(scratch), f"{var} is not redirected"

        changed = self.run_journey()

        webview = self.data_dir / portable.WEBVIEW_SUBDIR
        assert webview.is_dir(), f"the web view data should live in {webview}"
        violations, unavoidable = portable.split_unavoidable(changed, os.environ.get("HOME"))
        if unavoidable:
            print(f"[portable] unavoidable OS state (docs/privacy.md): {unavoidable}")
        assert not violations, f"a portable launch wrote into the host profile: {violations}"
        self.assert_temp_dir_gone()


class TestGuidedPortableProfileMacos(ManualUi, _PortableProfileJourney):
    """macOS: in-memory WKWebView store, nothing new under ``~/Library`` (#5766)."""

    @pytest.mark.manual(platforms=["macos"])
    def test_portable_launch_keeps_web_data_out_of_library(self):
        def glance() -> None:
            self.manual_observe(
                "The harness opened a portable termiHub with two windows and a "
                "terminal in the first one.",
                "Both windows show the normal termiHub UI (no blank or white window).",
            )

        changed = self.run_journey(before_quit=glance)
        violations, unavoidable = portable.split_unavoidable(changed, os.environ.get("HOME"))
        if unavoidable:
            print(f"\n[portable] unavoidable macOS state (docs/privacy.md): {unavoidable}")
        self.assert_temp_dir_gone()
        if not violations:
            return
        print("\n[portable] changed under ~/Library:\n  " + "\n  ".join(violations))
        if self.manual_confirm(
            "Was another termiHub (for example your installed one) running during this check?"
        ):
            pytest.skip(
                "inconclusive: another termiHub shares the bundle id; quit it and re-run"
            )
        pytest.fail(f"a portable launch wrote into ~/Library: {violations}")
