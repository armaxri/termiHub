"""A terminal tab's text size: its tab menu rows, its size badge and the keys (#8858).

The real-app half of #8835. The tab menu's **Increase / Decrease / Reset
terminal text size** rows change the tab's text size for the session; the tab
shows its size ("15 px") on a badge while it differs from the setting, and the
badge's menu (#9073) resets it. Vitest covers the menu entries, the badge and the
wheel step on their own; this suite proves they meet in the running app: the
store's ``tabTextSize`` entry, the badge and xterm's font all follow.

The font is read from ``measure_terminal``'s ``charCell.current``, which is
measured from xterm's own ``options.fontSize``, so a bigger cell is a bigger
font. The keyboard path (Cmd/Ctrl + = and Cmd/Ctrl + 0) runs through the same
store; the Ctrl/Cmd + wheel and pinch steps are not driven here: the bridge has
no wheel or gesture input, and ``terminalWheelZoom.test.ts`` covers them.

On macOS and Linux the terminal runs a scratch ``/bin/sh`` wrapper, set as
Settings ▸ General ▸ Default shell ▸ Other shell…, with a scratch ``HOME``,
``ZDOTDIR``, ``XDG_*`` and ``HISTFILE``: nothing reads or writes the user's
dotfiles or history. Windows keeps its default shell; the suite types nothing
into it. The ``test_wrapper_*`` functions run the wrapper without the app and
run in the normal lane.
"""

from __future__ import annotations

import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Optional

import pytest

from termihub_harness import SettingsUi, SystemTest, TabsUi, TerminalUi
from termihub_harness.ui.settings import SETTINGS_REGION
from termihub_harness.ui.tabs import TAB_TEXT_BIGGER, TAB_TEXT_RESET, TAB_TEXT_SMALLER

IS_WINDOWS = sys.platform.startswith("win")
IS_MAC = sys.platform == "darwin"

#: The scratch shell's file name and what it prints before it execs ``/bin/sh``.
WRAPPER_NAME = "thub-text-size-shell"
WRAPPER_MARKER = "TEXT_SIZE_SHELL_RAN"
#: Settings ▸ General ▸ Default shell, its "Other shell…" value and path field.
DEFAULT_SHELL_SELECT = "settings-default-shell"
OTHER_SHELL = "custom"
PATH_FIELD = "settings-default-shell-path"


def _sh_word(value: str) -> str:
    return "'" + value.replace("'", "'\\''") + "'"


def wrapper_script(home: Path) -> str:
    """A ``/bin/sh`` wrapper whose home, config, history and zsh dir are under ``home``."""
    lines = [
        "#!/bin/sh",
        "# Scratch shell for tests/system/tests/test_terminal_text_size.py (#8858).",
        f"HOME={_sh_word(str(home))}",
        'ZDOTDIR="$HOME"',
        'XDG_CONFIG_HOME="$HOME/.config"',
        'XDG_DATA_HOME="$HOME/.local/share"',
        'XDG_STATE_HOME="$HOME/.local/state"',
        'XDG_CACHE_HOME="$HOME/.cache"',
        'HISTFILE="$HOME/.sh_history"',
        "PS1='size$ '",
        "export HOME ZDOTDIR XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME",
        "export HISTFILE PS1",
        "unset ENV",
        f"printf '%s\\n' '{WRAPPER_MARKER}'",
        'exec /bin/sh "$@"',
    ]
    return "\n".join(lines) + "\n"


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
@pytest.mark.skipif(IS_WINDOWS, reason="the scratch shell is a POSIX sh script")
def test_wrapper_runs_sh_with_a_scratch_home_and_history(tmp_path):
    wrapper, home = make_wrapper(tmp_path / "it's here")
    out = subprocess.run(
        [str(wrapper)],
        input='echo "H=$HOME"\necho "F=$HISTFILE"\necho "Z=$ZDOTDIR"\necho "C=$XDG_CONFIG_HOME"\n',
        capture_output=True,
        text=True,
        timeout=20,
        env={"PATH": "/usr/bin:/bin", "HOME": "/nonexistent-real-home"},
        check=True,
    ).stdout.splitlines()
    assert out[0] == WRAPPER_MARKER
    assert f"H={home}" in out
    assert f"F={home}/.sh_history" in out
    assert f"Z={home}" in out
    assert f"C={home}/.config" in out


# ── live: the real app ────────────────────────────────────────────────────
@pytest.mark.integration
class TestTerminalTextSize(SettingsUi, TerminalUi, TabsUi, SystemTest):
    """The tab menu's text size rows, the tab's size badge and the keys."""

    wrapper: Optional[Path] = None

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        if not IS_WINDOWS:
            root = Path(tempfile.mkdtemp(prefix="thub_text_size_"))
            request.addfinalizer(lambda: shutil.rmtree(root, ignore_errors=True))
            cls.wrapper, _ = make_wrapper(root)
        return {}

    def reset_before_rerun(self) -> None:
        self.dismiss_modals()
        self.driver.close_menus()
        self.close_all_tabs()

    # ── helpers ──────────────────────────────────────────────────────────
    def _use_scratch_shell(self) -> None:
        """Make New terminal open the scratch wrapper (POSIX); a no-op on Windows."""
        if self.wrapper is None:
            return
        path = str(self.wrapper)
        if self.projection_region_cache(SETTINGS_REGION).get("defaultCustomShellPath") == path:
            return
        self.select_setting(
            "general", DEFAULT_SHELL_SELECT, OTHER_SHELL, key="defaultShell", expected=OTHER_SHELL
        )
        self.wait(lambda: self.driver.exists(PATH_FIELD), what="the Other shell… path field")
        self.driver.type(PATH_FIELD, path)
        self.wait(
            lambda: self.persisted_settings().get("defaultCustomShellPath") == path,
            what="the scratch shell saved as the Other shell… path",
        )

    def _open_terminal(self) -> str:
        """Open a fresh terminal on the scratch shell; return its tab id."""
        self._use_scratch_shell()
        self.close_all_tabs()
        before = set(self.tab_ids())
        self.open_new_terminal()
        tab_id = self.wait(
            lambda: next(iter(set(self.tab_ids()) - before), None), what="the new terminal tab"
        )
        if self.wrapper is not None:
            self.wait_for_output(WRAPPER_MARKER, tab_id=tab_id)
        self._wait_terminal_font_loaded(tab_id)
        return tab_id

    def _wait_terminal_font_loaded(self, tab_id: str) -> None:
        """Wait until the tab's terminal is mounted and no web font is loading.

        The bundled terminal face loads on the first terminal's mount
        (``Terminal.tsx`` asks ``document.fonts`` for it as it registers the
        terminal, so a measurable terminal has asked), and until it is in,
        a character measures in a fallback face. A base width read then is a
        fallback's, so a reset that lands back on the real face never matches
        it (the first test of a fresh app on Windows, where the face took
        longer to load than the shell to start).
        """
        self.wait(lambda: self.driver.measure_terminal(tab_id), what="the terminal to mount")
        self.wait(
            lambda: self.driver.render_settled().get("fonts") in ("loaded", "unavailable"),
            what="the terminal's web font to load",
        )

    def _cell_width(self, tab_id: str) -> float:
        """The width of one character at xterm's current font size, in CSS px."""
        measured = self.driver.measure_terminal(tab_id)
        current = (measured.get("charCell") or {}).get("current")
        width = (current or measured.get("cell") or {}).get("width")
        assert width, f"no character cell measured for tab {tab_id}: {measured}"
        return float(width)

    def _font_size(self, tab_id: str) -> Optional[float]:
        """xterm's live font size option, in CSS px (``None`` when unset)."""
        return self.driver.measure_terminal(tab_id).get("fontSize")

    def _badge_text(self, tab_id: str) -> str:
        badge = self.tab_text_size_badge(tab_id)
        return self.driver.get_text(badge) if self.driver.exists(badge) else ""

    def _wait_size(self, tab_id: str, size: Optional[int], what: str) -> None:
        """Wait until the tab's override is ``size`` and its badge says so (or is gone)."""
        self.wait(lambda: self.tab_text_size_override(tab_id) == size, what=f"{what} (store)")
        if size is None:
            self.wait(
                lambda: not self.driver.exists(self.tab_text_size_badge(tab_id)),
                what=f"{what}: the size badge gone",
            )
        else:
            self.wait(
                lambda: self._badge_text(tab_id).strip() == f"{size} px",
                what=f"{what}: the size badge reading {size} px",
            )

    def _wait_wider(self, tab_id: str, than: float, what: str) -> float:
        return self.wait(
            lambda: (lambda w: w if w > than + 0.01 else None)(self._cell_width(tab_id)),
            what=what,
        )

    def _wait_width(self, tab_id: str, width: float, what: str) -> None:
        self.wait(lambda: abs(self._cell_width(tab_id) - width) < 0.01, what=what)

    # ── tests ────────────────────────────────────────────────────────────
    def test_menu_rows_step_the_size_and_reset_it(self):
        tab_id = self._open_terminal()
        base_width = self._cell_width(tab_id)
        base_font = self._font_size(tab_id)
        assert self.tab_text_size_override(tab_id) is None
        assert not self.driver.exists(self.tab_text_size_badge(tab_id))
        # The tab follows the setting: nothing to reset, so Reset is greyed out (#8978).
        rows = self.tab_text_size_rows(
            tab_id, (TAB_TEXT_BIGGER, TAB_TEXT_SMALLER, TAB_TEXT_RESET)
        )
        assert rows == {TAB_TEXT_BIGGER: True, TAB_TEXT_SMALLER: True, TAB_TEXT_RESET: False}

        self.increase_tab_text_size(tab_id)
        self.wait(lambda: self.tab_text_size_override(tab_id), what="a text size override")
        bigger = self.tab_text_size_override(tab_id)
        assert isinstance(bigger, int)
        self._wait_size(tab_id, bigger, "Increase terminal text size")
        one_up = self._wait_wider(tab_id, base_width, "xterm's font one step bigger")
        self.delay4user(1, reason=f"text size {bigger} px")

        self.increase_tab_text_size(tab_id)
        self._wait_size(tab_id, bigger + 1, "Increase terminal text size again")
        self._wait_wider(tab_id, one_up, "xterm's font two steps bigger")

        # One step back keeps the override; the Reset row is enabled now.
        self.decrease_tab_text_size(tab_id)
        self._wait_size(tab_id, bigger, "Decrease terminal text size")
        self._wait_width(tab_id, one_up, "xterm's font one step bigger again")
        assert self.tab_text_size_rows(tab_id, (TAB_TEXT_RESET,)) == {TAB_TEXT_RESET: True}

        self.reset_tab_text_size(tab_id)
        self._wait_size(tab_id, None, "Reset terminal text size")
        self._wait_width(tab_id, base_width, "xterm's font back at the setting's size")
        assert self.tab_text_size_rows(tab_id, (TAB_TEXT_RESET,)) == {TAB_TEXT_RESET: False}

        # Decrease from the setting's size: the badge shows the smaller size.
        self.decrease_tab_text_size(tab_id)
        self._wait_size(tab_id, bigger - 2, "Decrease terminal text size below the setting")
        # Grade xterm's font size, not only a width: a rounded cell width can be
        # the same one step down (WebKitGTK at DPR 1, #9238).
        self.wait(
            lambda: self._font_size(tab_id) == bigger - 2,
            what="xterm's font one step smaller",
        )
        if base_font is not None:
            assert bigger - 2 < base_font, f"{bigger - 2} px is not below {base_font} px"
        # One step down the cell may keep its width: WebKitGTK measures whole-pixel
        # (hinted) advances even for the char cell, so two neighbouring sizes can
        # share one width (#9238, #9624). It must not grow, though, and a second
        # step down (two sizes, ~1.2 px of a monospace advance) must narrow it,
        # on every platform and by either width source.
        self.wait(
            lambda: self._cell_width(tab_id) <= base_width + 0.01,
            what="xterm's cell no wider one step down",
        )
        self.decrease_tab_text_size(tab_id)
        self._wait_size(tab_id, bigger - 3, "Decrease terminal text size twice below the setting")
        self.wait(
            lambda: self._font_size(tab_id) == bigger - 3,
            what="xterm's font two steps smaller",
        )
        self.wait(
            lambda: self._cell_width(tab_id) < base_width - 0.01,
            what="xterm's cell two steps narrower",
        )
        self.reset_tab_text_size(tab_id)
        self._wait_size(tab_id, None, "Reset terminal text size from smaller")
        self._wait_width(tab_id, base_width, "xterm's font back at the setting's size")
        self.close_all_tabs()

    def test_size_badge_menu_resets_the_size(self):
        tab_id = self._open_terminal()
        base_width = self._cell_width(tab_id)

        self.increase_tab_text_size(tab_id)
        self.wait(lambda: self.tab_text_size_override(tab_id), what="a text size override")
        size = self.tab_text_size_override(tab_id)
        self._wait_size(tab_id, size, "Increase terminal text size")
        self._wait_wider(tab_id, base_width, "xterm's font one step bigger")

        # A bare click on the badge only opens its menu (#9073); the menu's
        # "Reset to N px" row resets.
        self.reset_text_size_from_badge(tab_id)
        self._wait_size(tab_id, None, "the size badge menu's Reset row")
        self._wait_width(tab_id, base_width, "xterm's font back at the setting's size")
        assert tab_id in self.tab_ids(), "the badge click left the tab open"
        self.close_all_tabs()

    def test_shortcuts_step_and_reset_the_focused_terminal(self):
        tab_id = self._open_terminal()
        base_width = self._cell_width(tab_id)
        terminal_input = f"terminal-input-{tab_id}"

        # Cmd (macOS) or Ctrl (Windows, Linux) + = is one step bigger …
        self.driver.press_key("=", terminal_input, meta=IS_MAC, ctrl=not IS_MAC)
        self.wait(lambda: self.tab_text_size_override(tab_id), what="a text size override")
        size = self.tab_text_size_override(tab_id)
        self._wait_size(tab_id, size, "Cmd/Ctrl + =")
        self._wait_wider(tab_id, base_width, "xterm's font one step bigger")

        # … and Cmd/Ctrl + 0 resets it.
        self.driver.press_key("0", terminal_input, meta=IS_MAC, ctrl=not IS_MAC)
        self._wait_size(tab_id, None, "Cmd/Ctrl + 0")
        self._wait_width(tab_id, base_width, "xterm's font back at the setting's size")
        self.close_all_tabs()
