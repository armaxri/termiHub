"""Settings ▸ General ▸ Default shell ▸ Other shell… opens that program (#7919).

The real-app half of #7896: a shell termiHub does not detect, set by its path
in Settings, is what **New terminal** opens, and a path that names nothing gets
a warning under the field and the typed "couldn't start the shell" failure in
the tab. Vitest covers the store and the field, and Rust covers the path
check; only this suite proves the three meet in the running app.

The "other shell" is a scratch wrapper script, not a real shell on the
machine: it gives the shell a scratch ``HOME`` and ``HISTFILE`` (so nothing
reads or writes the user's dotfiles or history), prints a marker, then execs
``/bin/sh``. A wrapper script is one of the cases the setting is for, and its
file name is what the tab is named after.

POSIX only: the wrapper is a ``#!/bin/sh`` script. The ``test_wrapper_*``
functions run the wrapper without the app and run in the normal lane.
"""

from __future__ import annotations

import os
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
import pytest

from termihub_harness import SettingsUi, SystemTest, TabsUi, TerminalUi
from termihub_harness.ui.settings import SETTINGS_REGION

#: The wrapper's file name, which New terminal names the tab after.
WRAPPER_NAME = "thub-other-shell"
#: What the wrapper prints before it execs ``/bin/sh``.
WRAPPER_MARKER = "OTHER_SHELL_WRAPPER_RAN"
#: Settings ▸ General ▸ Default shell, and its "Other shell…" value.
DEFAULT_SHELL_SELECT = "settings-default-shell"
OTHER_SHELL = "custom"
#: The Other shell… path field and the line under it.
PATH_FIELD = "settings-default-shell-path"
PATH_HINT = "settings-default-shell-path-hint"
#: The failure screen over a tab whose session could not start.
OVERLAY = "terminal-connection-overlay"
OPEN_SETTINGS_BTN = "terminal-connection-open-settings-btn"

POSIX_ONLY = pytest.mark.skipif(
    sys.platform.startswith("win"),
    reason="the Other shell… wrapper is a POSIX sh script",
)


def wrapper_script(home: Path) -> str:
    """The wrapper's text: scratch ``HOME``/``HISTFILE``, a marker, then ``/bin/sh``.

    ``ENV`` is cleared so an interactive ``sh`` reads no startup file, and a
    plain ``PS1`` gives the terminal a prompt to wait for. Arguments the app
    passes are handed on to ``sh``.
    """
    home_word = "'" + str(home).replace("'", "'\\''") + "'"
    return (
        "#!/bin/sh\n"
        "# Scratch shell for tests/system/tests/test_default_shell_other_path.py (#7919).\n"
        f"HOME={home_word}\n"
        'HISTFILE="$HOME/.sh_history"\n'
        "PS1='other$ '\n"
        "export HOME HISTFILE PS1\n"
        "unset ENV\n"
        f"printf '%s\\n' '{WRAPPER_MARKER}'\n"
        'exec /bin/sh "$@"\n'
    )


def make_wrapper(root: Path) -> tuple[Path, Path]:
    """Write the wrapper and its scratch home under ``root``; return both."""
    home = root / "home"
    home.mkdir(parents=True, exist_ok=True)
    wrapper = root / "bin" / WRAPPER_NAME
    wrapper.parent.mkdir(parents=True, exist_ok=True)
    wrapper.write_text(wrapper_script(home), encoding="utf-8")
    wrapper.chmod(wrapper.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return wrapper, home


# ── app-free tests of the wrapper ─────────────────────────────────────────
@POSIX_ONLY
def test_wrapper_prints_its_marker_then_runs_sh_in_the_scratch_home(tmp_path):
    wrapper, home = make_wrapper(tmp_path / "it's here")
    out = subprocess.run(
        [str(wrapper)],
        input='echo "H=$HOME"\necho "F=$HISTFILE"\necho SH_$((6*7))\n',
        capture_output=True,
        text=True,
        timeout=20,
        env={"PATH": "/usr/bin:/bin", "HOME": "/nonexistent-real-home"},
        check=True,
    ).stdout.splitlines()
    assert out[0] == WRAPPER_MARKER
    assert f"H={home}" in out
    assert f"F={home}/.sh_history" in out
    assert "SH_42" in out


@POSIX_ONLY
def test_wrapper_is_named_for_the_tab(tmp_path):
    wrapper, _ = make_wrapper(tmp_path)
    assert wrapper.name == WRAPPER_NAME
    assert os.access(wrapper, os.X_OK)


# ── live: the real app ────────────────────────────────────────────────────
@POSIX_ONLY
@pytest.mark.integration
class TestDefaultShellOtherPath(SettingsUi, TerminalUi, TabsUi, SystemTest):
    """Settings ▸ Default shell ▸ Other shell… with a path; New terminal opens it."""

    wrapper: Path
    home: Path

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        root = Path(tempfile.mkdtemp(prefix="thub_other_shell_"))
        request.addfinalizer(lambda: shutil.rmtree(root, ignore_errors=True))
        cls.wrapper, cls.home = make_wrapper(root)
        return {}

    def reset_before_rerun(self) -> None:
        self.dismiss_modals()
        self.close_all_tabs()

    # ── helpers ──────────────────────────────────────────────────────────
    def _settings(self) -> dict:
        return self.projection_region_cache(SETTINGS_REGION)

    def _hint(self) -> str:
        if not self.driver.exists(PATH_HINT):
            return ""
        return self.driver.get_text(PATH_HINT) or ""

    def _overlay_text(self) -> str:
        if not self.driver.exists(OVERLAY):
            return ""
        return self.driver.get_text(OVERLAY) or ""

    def _choose_other_shell(self, path: str) -> None:
        """Pick Other shell… and type ``path``, like a user; wait until saved."""
        self.select_setting(
            "general", DEFAULT_SHELL_SELECT, OTHER_SHELL, key="defaultShell", expected=OTHER_SHELL
        )
        self.wait(lambda: self.driver.exists(PATH_FIELD), what="the Other shell… path field")
        self.driver.type(PATH_FIELD, path)
        self.wait(
            lambda: self._settings().get("defaultCustomShellPath") == path,
            what=f"defaultCustomShellPath={path!r} in the settings region",
        )
        self.wait(
            lambda: self.persisted_settings().get("defaultCustomShellPath") == path,
            what=f"defaultCustomShellPath={path!r} saved to settings.json",
        )

    def _new_terminal(self) -> str:
        """Click New terminal; return the new tab's id."""
        before = set(self.tab_ids())
        self.open_new_terminal()
        return self.wait(
            lambda: next(iter(set(self.tab_ids()) - before), None), what="the new terminal tab"
        )

    def _title(self, tab_id: str) -> str:
        return next((t.get("title") or "" for t in self._all_tabs() if t["id"] == tab_id), "")

    # ── tests ────────────────────────────────────────────────────────────
    def test_new_terminal_opens_the_other_shell_path(self):
        self.close_all_tabs()
        path = str(self.wrapper)
        self._choose_other_shell(path)
        # A runnable path gets the plain hint, not a warning.
        self.wait(
            lambda: self._hint().startswith("The program New terminal opens"),
            what="the Other shell… field's plain hint",
        )
        self.close_all_tabs()

        tab_id = self._new_terminal()
        # The wrapper ran: its marker is the first thing in the terminal …
        self.wait_for_output(WRAPPER_MARKER, tab_id=tab_id)
        # … and the tab is named after it, not after the platform default.
        title = self._title(tab_id)
        assert title.startswith(WRAPPER_NAME), f"tab named {title!r}, want {WRAPPER_NAME!r}"
        # It execs a working sh in the scratch home: input reaches it.
        self.run_command("echo OTHER_SH_$((6*7))")
        self.wait_for_output("OTHER_SH_42", tab_id=tab_id)
        self.run_command('echo "H=$HOME"')
        self.wait_for_output(f"H={self.home}", tab_id=tab_id)
        self.close_all_tabs()

    def test_a_missing_path_warns_and_new_terminal_reports_not_found(self):
        self.close_all_tabs()
        missing = str(self.home.parent / "no-such-dir" / "no-such-shell")
        self._choose_other_shell(missing)
        # The field says the program is missing before anything is opened.
        hint = self.wait(
            lambda: (lambda h: h if "was not found" in h else None)(self._hint()),
            what="the not-found warning under the Other shell… field",
        )
        assert missing in hint, hint
        # A path that cannot start is a warning, not an error (#8240): the
        # field keeps no red invalid state, so it carries no aria-invalid.
        assert self.driver.get_attribute(PATH_FIELD, "aria-invalid") in (None, "false")
        self.close_all_tabs()

        tab_id = self._new_terminal()
        text: str = self.wait(
            lambda: (lambda t: t if "Couldn't start the shell" in t else None)(
                self._overlay_text()
            ),
            what="the couldn't-start-the-shell failure screen",
        )
        assert f"could not find {missing}" in text, text
        # Fixed in Settings, not in a connection: the screen links there.
        assert self.driver.exists(OPEN_SETTINGS_BTN)
        assert tab_id in self.tab_ids(), "the tab stays open on the failure screen"
        assert self.app.is_running()
        self.close_all_tabs()
