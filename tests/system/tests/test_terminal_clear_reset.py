"""Clear terminal and Reset terminal in the real app, on a live shell (#8839).

The real-app half of #8832. A local POSIX shell (Git Bash on Windows) prints a
few screens of lines, then:

- **Clear terminal** from the tab menu (``tab-context-clear``): the prompt line
  stays as the first row, the earlier output and the scrollback are gone, and
  the shell still takes commands.
- The shell switches the terminal to the DEC line-drawing charset, turns on
  mouse reporting and hides the cursor
  (``printf '\\033(0\\033[?1000h\\033[?25l'``): ``echo qxjm`` now prints
  ``─│┘└`` and a plain right-click belongs to the "program", so termiHub's menu
  stays shut. **Reset terminal** (``tab-context-reset``) puts it right: the
  same ``echo`` prints ``qxjm``, right-click opens termiHub's menu again, and
  the scrollback printed before the garbling survives.
- ``less`` shows a file on the alternate screen; Clear leaves that screen
  alone and its toast says why.

Vitest pins the buffer logic against the real ``@xterm/xterm``; only this suite
drives it through the menus and a live session.

The right-click checks run where the terminal's right-click opens the menu by
default (macOS and Linux). On Windows it runs Quick Copy/Paste instead, so
there is no menu to look for.

Nothing touches the user's files: the app, and so its shells, get a scratch
``HOME`` / ``ZDOTDIR`` / ``XDG_*`` / ``HISTFILE`` (:func:`scratch_shell_env`).

The ``test_*`` functions outside the class are pure and run in the normal lane.
"""

from __future__ import annotations

import shutil
import sys
import tempfile
import time
from pathlib import Path
from typing import Optional

import pytest

from termihub_harness import ConnectionsUi, SidebarUi, SystemTest, TabsUi, TerminalUi
from termihub_harness.ui.terminal import terminal_tail

pytestmark = pytest.mark.category("terminal")

CLEAR = "tab-context-clear"
RESET = "tab-context-reset"
TOAST_REGION = "toast-region"
#: An item termiHub's terminal right-click menu always holds.
TERMINAL_MENU_ITEM = "terminal-context-paste"
#: What the Clear toast says while a full-screen program runs.
CLEAR_LEFT_ALONE = "Clear left its screen alone"

#: Prefixes of the lines each test prints. The typed command holds only the
#: prefix (``seq 1 150 | sed 's/^/CLR8839_/'``), never a whole output line.
CLEARED = "CLR8839_"
KEPT = "RST8839_"
PAGED = "LESS8839_"
#: Enough lines to push the first ones into the scrollback.
LINES = 150

#: Letters the DEC special graphics charset (``ESC ( 0``) draws as box lines.
LINE_DRAWING = {"j": "┘", "k": "┐", "l": "┌", "m": "└", "q": "─", "x": "│"}
#: Echoed before and after Reset: all of its letters turn into box lines.
PROBE = "qxjm"
#: The line-drawing charset, mouse reporting on, the cursor hidden.
GARBLE = r"printf '\033(0\033[?1000h\033[?25l'"

#: How long a right-click is given to open a menu that should stay shut.
MENU_GRACE = 1.5


# ── pure helpers ─────────────────────────────────────────────────────────────
def scratch_shell_env(root: Path, platform: str = sys.platform) -> dict[str, str]:
    """Variables that keep a local shell off the user's dotfiles and history.

    The twin of ``scratch_shell_env`` in
    ``termihub_harness/ui/session_log.py`` (PR #8850, not yet on develop) and
    of the Rust ``ScratchShellEnv``: ``HOME``, ``ZDOTDIR``, the ``XDG_*``
    folders and ``HISTFILE`` all point into ``root``, which is created along
    with an empty ``.zshenv`` (it keeps zsh's new-user menu away).
    ``SHELL_SESSION_HISTORY=0`` stops macOS's per-session history.

    On Windows this suite runs Git Bash, which reads ``HOME`` and
    ``HISTFILE``, so those two are set there too; PowerShell's history is
    already redirected by the harness (:mod:`termihub_harness.psreadline`).
    Once #8850 lands, move the Windows pair into its helper and import that.
    """
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    if platform.startswith("win"):
        return {"HOME": str(root), "HISTFILE": str(root / ".th_history")}
    xdg = {
        "XDG_CONFIG_HOME": root / ".config",
        "XDG_DATA_HOME": root / ".local" / "share",
        "XDG_STATE_HOME": root / ".local" / "state",
        "XDG_CACHE_HOME": root / ".cache",
    }
    for folder in xdg.values():
        folder.mkdir(parents=True, exist_ok=True)
    (root / ".zshenv").touch()
    return {
        "HOME": str(root),
        "ZDOTDIR": str(root),
        "HISTFILE": str(root / ".th_history"),
        "SHELL_SESSION_HISTORY": "0",
        **{name: str(path) for name, path in xdg.items()},
    }


def numbered_lines_command(prefix: str, count: int = LINES) -> str:
    """A command printing ``<prefix>1`` … ``<prefix><count>``, one per line."""
    return f"seq 1 {count} | sed 's/^/{prefix}/'"


def as_line_drawing(text: str) -> str:
    """``text`` as the DEC line-drawing charset shows it (``qx`` → ``─│``)."""
    return "".join(LINE_DRAWING.get(ch, ch) for ch in text)


def shown_lines(text: str) -> list[str]:
    """The non-blank lines of a terminal, right-trimmed."""
    return [line.rstrip() for line in text.splitlines() if line.strip()]


def last_prompt(text: str) -> Optional[str]:
    """The last non-blank line: the prompt once a command has finished."""
    lines = shown_lines(text)
    return lines[-1] if lines else None


def has_line(text: str, line: str) -> bool:
    """Whether ``text`` holds ``line`` as a whole line (spaces trimmed)."""
    return any(row.strip() == line for row in text.splitlines())


def cleared_problems(text: str, prompt: str, prefix: str, base_y: int) -> list[str]:
    """What is wrong with a terminal after Clear, or ``[]``.

    Clear keeps the prompt line, alone, as the first row; no line it printed
    before (``prefix``) stays, and the scrollback is empty (``baseY == 0``).
    """
    problems = []
    lines = shown_lines(text)
    if not lines or lines[0] != prompt:
        first = lines[0] if lines else None
        problems.append(f"the first row is {first!r}, not the prompt {prompt!r}")
    if len(lines) > 1:
        problems.append(f"{len(lines) - 1} more line(s) stayed below the prompt")
    if prefix in text:
        problems.append(f"earlier output ({prefix}…) is still in the buffer")
    if base_y:
        problems.append(f"the scrollback still holds {base_y} line(s)")
    return problems


def test_numbered_lines_command_never_types_a_whole_line():
    command = numbered_lines_command(CLEARED, 3)
    assert command == "seq 1 3 | sed 's/^/CLR8839_/'"
    for n in (1, 2, 3):
        assert f"{CLEARED}{n}" not in command


def test_line_drawing_turns_the_probe_into_box_lines():
    assert as_line_drawing(PROBE) == "─│┘└"
    assert as_line_drawing("a1q") == "a1─"
    assert not set(as_line_drawing(PROBE)) & set(PROBE)


def test_has_line_matches_whole_lines_only():
    text = "$ echo qxjm\nqxjm\n$ "
    assert has_line(text, "qxjm")
    assert not has_line(text, "echo")
    assert not has_line("$ echo qxjm", "qxjm")


def test_last_prompt_is_the_last_non_blank_line():
    assert last_prompt("a\nCLR8839_150\nhost% \n\n") == "host%"
    assert last_prompt("\n  \n") is None


def test_cleared_problems_wants_the_prompt_alone_and_no_scrollback():
    assert cleared_problems("host% \n\n\n", "host%", CLEARED, 0) == []
    assert cleared_problems("CLR8839_150\nhost%", "host%", CLEARED, 0)
    assert cleared_problems("host%\nleft over", "host%", CLEARED, 0)
    assert cleared_problems("host%", "host%", CLEARED, 12)
    assert cleared_problems("", "host%", CLEARED, 0)


def test_scratch_shell_env_keeps_the_shell_inside_its_root(tmp_path: Path):
    env = scratch_shell_env(tmp_path, platform="darwin")
    for name in ("HOME", "ZDOTDIR", "HISTFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME"):
        assert Path(env[name]).is_relative_to(tmp_path), name
    assert (tmp_path / ".zshenv").is_file()
    assert Path(env["XDG_STATE_HOME"]).is_dir()
    assert env["SHELL_SESSION_HISTORY"] == "0"


def test_scratch_shell_env_gives_git_bash_a_home_on_windows(tmp_path: Path):
    env = scratch_shell_env(tmp_path / "home", platform="win32")
    assert set(env) == {"HOME", "HISTFILE"}
    assert Path(env["HISTFILE"]).is_relative_to(tmp_path / "home")
    assert (tmp_path / "home").is_dir()


# ── live (integration) ───────────────────────────────────────────────────────
@pytest.mark.integration
class TestTerminalClearReset(ConnectionsUi, SidebarUi, TerminalUi, TabsUi, SystemTest):
    #: The scratch home the app's shells get; the less test pages a file in it.
    home: Path

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        root = Path(tempfile.mkdtemp(prefix="termihub-clear-reset-home-"))
        request.addfinalizer(lambda: shutil.rmtree(root, ignore_errors=True))
        cls.home = root
        return scratch_shell_env(root)

    def reset_before_rerun(self) -> None:
        self.driver.close_menus()
        self.reset_tabs()

    # ── helpers ──────────────────────────────────────────────────────────────
    def _fresh_shell(self) -> str:
        """Close every tab, open one POSIX shell, wait for its prompt; its tab id."""
        self.reset_tabs()
        self.ensure_posix_terminal()
        self.wait(self._active_terminal_ready, what="the shell's prompt")
        tab_id = (self.active_tab() or {}).get("id")
        assert tab_id, "expected an active terminal tab"
        return tab_id

    def _print_lines(self, prefix: str) -> str:
        """Print :data:`LINES` numbered lines; wait for the last and the prompt."""
        self.run_command(numbered_lines_command(prefix))
        return self.wait_for_line_then_prompt(f"{prefix}{LINES}")

    def _echo(self, word: str, shown_as: str) -> str:
        """``echo word``; wait until ``shown_as`` shows as a line and a prompt follows."""
        self.run_command(f"echo {word}")
        return self.wait_for_line_then_prompt(shown_as)

    def _from_tab_menu(self, tab_id: str, item: str) -> None:
        """Right-click the tab and choose ``item``."""
        self.driver.context_menu(f"tab-{tab_id}")
        self.wait(lambda: self.driver.exists(item), what=f"{item} in the tab menu")
        self.driver.click(item)
        self.wait(lambda: not self.driver.exists(item), what="the tab menu to close")

    def _right_click_opens_menu(self, tab_id: str, *, expect: bool) -> bool:
        """Right-click the terminal; whether termiHub's menu opened.

        Waits up to the full wait for a menu it expects, and :data:`MENU_GRACE`
        for one it does not. Closes the menu again either way.
        """
        self.driver.context_menu(f"terminal-context-trigger-{tab_id}")
        if expect:
            try:
                self.wait(
                    lambda: self.driver.exists(TERMINAL_MENU_ITEM),
                    what="termiHub's terminal menu",
                )
            except AssertionError:
                return False
        else:
            deadline = time.monotonic() + MENU_GRACE
            while time.monotonic() < deadline and not self.driver.exists(TERMINAL_MENU_ITEM):
                time.sleep(0.1)
        opened = self.driver.exists(TERMINAL_MENU_ITEM)
        self.driver.close_menus()
        return opened

    def _toasts(self) -> str:
        return self.driver.get_text(TOAST_REGION) if self.driver.exists(TOAST_REGION) else ""

    # ── tests ────────────────────────────────────────────────────────────────
    def test_clear_keeps_the_prompt_and_drops_the_scrollback(self):
        tab = self._fresh_shell()
        printed = self._print_lines(CLEARED)
        prompt = last_prompt(printed)
        assert prompt, f"no prompt after the output:\n{terminal_tail(printed)}"
        assert self.driver.terminal_viewport(tab)["baseY"] > 0, (
            f"{LINES} lines did not reach the scrollback, so Clear has nothing to drop"
        )

        self._from_tab_menu(tab, CLEAR)
        last: list[str] = []

        def cleared() -> bool:
            last[:] = cleared_problems(
                self.driver.read_terminal(tab),
                prompt,
                CLEARED,
                self.driver.terminal_viewport(tab)["baseY"],
            )
            return not last

        try:
            self.wait(cleared, what="Clear to leave only the prompt")
        except AssertionError as exc:
            shows = terminal_tail(self.driver.read_terminal(tab))
            raise AssertionError(f"{exc}\n{last}\nthe terminal shows:\n{shows}") from None

        # The kept prompt is the live one: the shell still runs what is typed.
        self._echo("AFTER''CLEAR", "AFTERCLEAR")

    def test_reset_undoes_a_garbled_terminal_and_keeps_the_scrollback(self):
        tab = self._fresh_shell()
        menu_checks = not sys.platform.startswith("win")
        self._print_lines(KEPT)

        # Garble it: box lines for letters, mouse reporting on, cursor hidden.
        self.run_command(GARBLE)
        self._echo(PROBE, as_line_drawing(PROBE))
        if menu_checks:
            assert not self._right_click_opens_menu(tab, expect=False), (
                "termiHub's menu opened on a plain right-click while mouse reporting was on, "
                "so the garbled state never took hold"
            )

        self._from_tab_menu(tab, RESET)

        text = self._echo(PROBE, PROBE)
        problems = []
        for n in (1, LINES):
            if not has_line(text, f"{KEPT}{n}"):
                problems.append(f"the scrollback lost {KEPT}{n}")
        if self.driver.terminal_viewport(tab)["baseY"] == 0:
            problems.append("the scrollback is empty after Reset")
        if menu_checks and not self._right_click_opens_menu(tab, expect=True):
            problems.append("a plain right-click no longer opens termiHub's menu after Reset")
        assert not problems, f"{problems}\nthe terminal shows:\n{terminal_tail(text)}"

    def test_clear_leaves_a_full_screen_program_alone(self):
        tab = self._fresh_shell()
        page = self.home / "page-8839.txt"
        page.write_text(
            "".join(f"{PAGED}{n}\n" for n in range(1, 21)), encoding="utf-8", newline="\n"
        )
        # -+F / -+X: stay open and on the alternate screen whatever LESS says.
        self.run_command(f"less -+F -+X '{page.as_posix()}'")
        self.wait(
            lambda: has_line(self.driver.read_terminal(tab), f"{PAGED}1"),
            what="less to show the file",
        )

        self._from_tab_menu(tab, CLEAR)
        self.wait(
            lambda: CLEAR_LEFT_ALONE in self._toasts(),
            what="the toast saying Clear left the screen alone",
        )
        shown = self.driver.read_terminal(tab)
        problems = [
            f"Clear erased {PAGED}{n} from less's screen"
            for n in (1, 20)
            if not has_line(shown, f"{PAGED}{n}")
        ]

        # Quit less (its "q"; the newline after it reaches the shell, harmlessly).
        self.run_command("q")
        self._echo("LESS''DONE", "LESSDONE")
        assert not problems, f"{problems}\nthe terminal showed:\n{terminal_tail(shown)}"
