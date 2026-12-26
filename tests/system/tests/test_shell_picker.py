"""New terminal with a picked shell, and a WSL default shell, in the real app (#8874).

The real-app half of #8845. The tab bar's **+ ▾** lists the local shell
choices (the detected shells, then the WSL distributions) with the default
marked, and the command palette offers one **New terminal: <shell>** entry per
choice. Settings ▸ General ▸ Default shell offers the WSL distributions too, so
a plain New terminal can open one as a WSL tab. Vitest covers the list, the
menu rows and the palette entries, and ``tests/visual/shellPicker.spec.ts``
renders them against a mock backend; only this suite proves the chosen shell is
the one that runs.

* :class:`TestShellPicker`: a non-default detected shell picked from **+ ▾**
  and from the palette opens a tab named after it, and one probe line typed
  into the tab answers with that shell's own name, ``6*7`` worked out by the
  shell and the shell's version (a value only that shell reports), so the
  platform default did not open instead.
* :class:`TestShellPickerWslDefault`: Settings ▸ Default shell set to
  ``wsl:<distro>`` makes **+** open a ``wsl`` tab of that distribution, whose
  ``/etc/os-release`` ``ID`` the tab prints. Windows only; it runs on the WSL
  live lane (``wsl-live.yml``), which imports two distributions and sets
  ``TERMIHUB_REQUIRE_WSL=1``, and the bulk lanes skip it with the reasons
  ``test_windows_shells.py`` uses.

On macOS and Linux the app runs with a scratch ``HOME``, ``ZDOTDIR``,
``XDG_*`` and ``HISTFILE``, so the real shells it opens read and write none of
the user's dotfiles or history, and the probe checks ``HOME`` is the scratch
one. On Windows the harness already gives PowerShell a private history, and
the WSL tab runs in the lane's throwaway distribution.

The ``test_grade_*`` and ``test_pick_*`` functions check the probe grade and
the shell choice on fixed inputs, without an app, and run in the normal lane.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Callable, Iterable, Optional

import pytest

from termihub_harness import SettingsUi, SystemTest, TabsUi, TerminalUi
from termihub_harness.wsl import detect_wsl_distros

#: The local shell feature area of the test inventory, next to the Other shell… suite.
pytestmark = [pytest.mark.category("default_shell")]

IS_WINDOWS = sys.platform.startswith("win")

#: The tab bar's "▾" beside "+", its menu and its rows
#: (``app/src/components/Terminal/NewTerminalSplitButton.tsx``; each row is
#: ``terminal-view-shell-<key>``, ``shellChoiceMenu.tsx``).
NEW_TERMINAL_MENU = "terminal-view-new-terminal-menu"
NEW_TERMINAL_MENU_CONTENT = "terminal-view-new-terminal-menu-content"
SHELL_ROW_PREFIX = "terminal-view-shell-"
#: The command palette's search field and its rows
#: (``PaletteSearchField.tsx``, ``PaletteOption.tsx``).
PALETTE_INPUT = "command-palette-input"
PALETTE_ROW_PREFIX = "command-palette-item-command:new-terminal:"
#: How far ArrowDown may walk the palette's result list to reach a row.
MAX_PALETTE_ROWS = 12
#: Settings ▸ General ▸ Default shell and its "platform default" value
#: (``GeneralSettings.tsx``).
DEFAULT_SHELL_SELECT = "settings-default-shell"
PLATFORM_DEFAULT_SHELL = "__platform_default__"
#: What a choice's label ends with when it is the default (``localShellChoices.ts``).
DEFAULT_MARK = "(default)"

#: Twin of ``SHELL_LABELS`` (``app/src/utils/shellLabels.ts``): the tab title
#: and the menu label of each shell this suite may pick. ``sh`` has no label
#: and keeps its program name.
SHELL_NAMES = {
    "bash": "Bash",
    "zsh": "Zsh",
    "fish": "Fish",
    "pwsh": "PowerShell 7",
    "powershell": "PowerShell",
    "cmd": "Command Prompt",
    "sh": "sh",
}

#: The shells to pick, the ones whose probe proves the most first. The default
#: shell is never picked: opening it proves nothing about the picker.
PICK_ORDER_POSIX = ("bash", "zsh", "fish", "pwsh", "sh")
PICK_ORDER_WINDOWS = ("pwsh", "cmd", "powershell")

#: The answer every probe works out.
ANSWER = "42"

#: One probe line per shell: its name, 6*7, a value only that shell reports and
#: HOME. The typed line holds the arithmetic and the variables unexpanded, so it
#: never parses as an answer.
_PROBES = {
    "bash": 'echo "PICK-SHELL bash $((6*7)) v=$BASH_VERSION HOME=$HOME"',
    "zsh": 'echo "PICK-SHELL zsh $((6*7)) v=$ZSH_VERSION HOME=$HOME"',
    # fish: no $((…)); a command substitution outside quotes.
    "fish": "echo PICK-SHELL fish (math '6*7') v=$version HOME=$HOME",
    # PowerShell expands $(…) sub-expressions inside double quotes.
    "pwsh": 'echo "PICK-SHELL pwsh $(6*7) v=$($PSVersionTable.PSVersion) HOME=$HOME"',
    "powershell": 'echo "PICK-SHELL powershell $(6*7) v=$($PSVersionTable.PSVersion) HOME=$HOME"',
    # sh (dash, or bash as sh on macOS) has no version variable of its own: the
    # process name of the shell itself stands in.
    "sh": 'echo "PICK-SHELL sh $((6*7)) v=$(ps -o comm= -p $$) HOME=$HOME"',
    # cmd has no inline arithmetic; %CMDCMDLINE% expands only in cmd itself
    # (PowerShell and POSIX shells print it as typed).
    "cmd": "echo PICK-SHELL cmd 42 v=%CMDCMDLINE% HOME=%USERPROFILE%",
}

_PROBE_LINE = re.compile(
    r"^PICK-SHELL (?P<shell>\S+) (?P<answer>\S+) v=(?P<version>.*?) HOME=(?P<home>.*?)\s*$",
    re.M,
)


def probe_command(shell: str) -> str:
    """The line typed into ``shell``'s tab (without the Enter)."""
    try:
        return _PROBES[shell]
    except KeyError:
        raise ValueError(f"no probe for shell {shell!r}") from None


def parse_probe(text: str) -> Optional[dict[str, str]]:
    """The last answered probe line in a terminal's text, or ``None``.

    An echoed command line never counts: it is behind a prompt, and it carries
    ``$((6*7))`` / ``(math …)`` / ``$(6*7)`` / ``%CMDCMDLINE%`` unexpanded.
    """
    found = None
    for match in _PROBE_LINE.finditer(text):
        version = match["version"]
        if match["answer"].isdigit() and "%" not in version and "$" not in version:
            found = match.groupdict()
    return found


def probe_problems(
    probe: Optional[dict[str, str]], shell: str, home: Optional[str]
) -> list[str]:
    """What is wrong with ``shell``'s answer; ``home`` is the scratch HOME, if any."""
    if probe is None:
        return [f"{shell} never printed the PICK-SHELL line"]
    problems: list[str] = []
    if probe["shell"] != shell:
        problems.append(f"the probe answered for {probe['shell']}, not {shell}")
    if probe["answer"] != ANSWER:
        problems.append(f"6*7 came out as {probe['answer']}")
    version = probe["version"].strip()
    if shell == "cmd":
        if "cmd.exe" not in version.lower():
            problems.append(f"%CMDCMDLINE% is {version!r}: another shell ran the line")
    elif shell == "sh":
        program = os.path.basename(version).lstrip("-")
        if program != "sh":
            problems.append(f"the shell process is {version!r}, not sh")
    elif not version:
        problems.append(f"no {shell} version: another shell ran the line")
    if home is not None and probe["home"] != home:
        problems.append(f"HOME is {probe['home']}, not the scratch home {home}")
    return problems


def pick_shell(
    rows: dict[str, str], order: Iterable[str]
) -> Optional[str]:
    """The first shell in ``order`` the menu lists and does not mark default.

    ``rows`` maps each listed shell key to its menu label.
    """
    for key in order:
        label = rows.get(key)
        if label is not None and not label.strip().endswith(DEFAULT_MARK):
            return key
    return None


def scratch_shell_env(home: Path) -> dict[str, str]:
    """The variables that keep a real POSIX shell inside ``home``."""
    return {
        "HOME": str(home),
        "ZDOTDIR": str(home),
        "XDG_CONFIG_HOME": str(home / ".config"),
        "XDG_DATA_HOME": str(home / ".local" / "share"),
        "XDG_STATE_HOME": str(home / ".local" / "state"),
        "XDG_CACHE_HOME": str(home / ".cache"),
        "HISTFILE": str(home / ".sh_history"),
    }


# ── app-free tests ────────────────────────────────────────────────────────
@pytest.mark.parametrize(
    ("shell", "line"),
    [
        ("bash", "PICK-SHELL bash 42 v=5.2.37(1)-release HOME=/scratch/home"),
        ("zsh", "PICK-SHELL zsh 42 v=5.9 HOME=/scratch/home"),
        ("fish", "PICK-SHELL fish 42 v=3.7.1 HOME=/scratch/home"),
        ("pwsh", "PICK-SHELL pwsh 42 v=7.4.6 HOME=/scratch/home"),
        ("sh", "PICK-SHELL sh 42 v=-sh HOME=/scratch/home"),
        ("sh", "PICK-SHELL sh 42 v=/bin/sh HOME=/scratch/home"),
    ],
)
def test_grade_an_answered_probe_passes(shell, line):
    probe = parse_probe(f"$ {probe_command(shell)}\n{line}\n$ ")
    assert probe is not None
    assert probe_problems(probe, shell, "/scratch/home") == []


def test_grade_cmd_needs_cmd_to_expand_the_line():
    ok = parse_probe('PICK-SHELL cmd 42 v="C:\\Windows\\system32\\cmd.exe" HOME=C:\\Users\\r\n')
    assert probe_problems(ok, "cmd", None) == []
    # PowerShell or a POSIX shell prints %CMDCMDLINE% as typed: no answer.
    assert parse_probe("PICK-SHELL cmd 42 v=%CMDCMDLINE% HOME=%USERPROFILE%\n") is None


@pytest.mark.parametrize("shell", sorted(_PROBES))
def test_grade_the_typed_line_never_counts_as_an_answer(shell):
    assert parse_probe(probe_command(shell)) is None
    assert parse_probe(f"host% {probe_command(shell)}\n") is None


def test_grade_no_answer_fails():
    assert probe_problems(None, "zsh", None) == ["zsh never printed the PICK-SHELL line"]


def test_grade_the_default_shell_answering_instead_fails():
    # bash's line typed into a dash prompt: $BASH_VERSION is empty.
    probe = parse_probe("PICK-SHELL bash 42 v= HOME=/scratch/home\n")
    assert probe_problems(probe, "bash", "/scratch/home") == [
        "no bash version: another shell ran the line"
    ]


def test_grade_sh_run_by_another_shell_fails():
    probe = parse_probe("PICK-SHELL sh 42 v=-zsh HOME=/scratch/home\n")
    assert probe_problems(probe, "sh", None) == ["the shell process is '-zsh', not sh"]


def test_grade_the_users_own_home_fails():
    probe = parse_probe("PICK-SHELL zsh 42 v=5.9 HOME=/Users/someone\n")
    assert probe_problems(probe, "zsh", "/scratch/home") == [
        "HOME is /Users/someone, not the scratch home /scratch/home"
    ]


def test_grade_the_last_answer_wins():
    text = "PICK-SHELL zsh 42 v=5.8 HOME=/h\nPICK-SHELL zsh 42 v=5.9 HOME=/h\n"
    assert (parse_probe(text) or {}).get("version") == "5.9"


def test_pick_skips_the_default_and_unlisted_shells():
    rows = {"zsh": "Zsh (default)", "bash": "Bash", "sh": "sh"}
    assert pick_shell(rows, PICK_ORDER_POSIX) == "bash"
    assert pick_shell({"bash": "Bash (default)", "sh": "sh"}, PICK_ORDER_POSIX) == "sh"
    assert pick_shell({"bash": "Bash (default)"}, PICK_ORDER_POSIX) is None


def test_pick_on_windows_prefers_powershell_7_then_cmd():
    rows = {"powershell": "PowerShell (default)", "cmd": "Command Prompt", "pwsh": "PowerShell 7"}
    assert pick_shell(rows, PICK_ORDER_WINDOWS) == "pwsh"
    del rows["pwsh"]
    assert pick_shell(rows, PICK_ORDER_WINDOWS) == "cmd"


def test_every_pickable_shell_has_a_probe_and_a_name():
    for key in (*PICK_ORDER_POSIX, *PICK_ORDER_WINDOWS):
        assert probe_command(key)
        assert SHELL_NAMES[key]


def test_scratch_shell_env_keeps_every_dotfile_root_in_the_home(tmp_path):
    env = scratch_shell_env(tmp_path)
    assert env["HOME"] == str(tmp_path)
    for name, value in env.items():
        assert Path(value).is_relative_to(tmp_path), (name, value)


# ── live: the real app ────────────────────────────────────────────────────
@pytest.mark.integration
class TestShellPicker(SettingsUi, TerminalUi, TabsUi, SystemTest):
    """+ ▾ and the palette's "New terminal: <shell>" open the picked shell."""

    #: The scratch HOME the app's shells run in (``None`` on Windows).
    home: Optional[Path] = None
    request_timeout = 90.0

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        if IS_WINDOWS:
            return {}
        root = Path(tempfile.mkdtemp(prefix="thub_shell_picker_"))
        request.addfinalizer(lambda: shutil.rmtree(root, ignore_errors=True))
        home = root / "home"
        home.mkdir()
        cls.home = home
        return scratch_shell_env(home)

    def reset_before_rerun(self) -> None:
        self.dismiss_modals()
        if self.driver.exists(PALETTE_INPUT):
            self.driver.press_key("Escape", PALETTE_INPUT)
        self.driver.close_menus()
        self.close_all_tabs()

    # ── helpers ──────────────────────────────────────────────────────────
    def _open_shell_menu(self) -> dict[str, str]:
        """Open + ▾ and return its shell rows (key -> label) once they are read."""
        self.ensure_terminal()
        self.driver.click(NEW_TERMINAL_MENU)
        self.wait(lambda: self.driver.exists(NEW_TERMINAL_MENU_CONTENT), what="the + ▾ menu")

        def rows() -> Optional[dict[str, str]]:
            found = {
                key: self.driver.get_text(f"{SHELL_ROW_PREFIX}{key}") or ""
                for key in SHELL_NAMES
                if self.driver.exists(f"{SHELL_ROW_PREFIX}{key}")
            }
            # The shells are read when the menu first mounts: wait for the default.
            return found if any(v.strip().endswith(DEFAULT_MARK) for v in found.values()) else None

        return self.wait(rows, what="the + ▾ menu's shells, the default marked")

    def _choose(self) -> tuple[str, dict[str, str]]:
        """Open + ▾ and choose the shell to pick; the menu stays open."""
        rows = self._open_shell_menu()
        order = PICK_ORDER_WINDOWS if IS_WINDOWS else PICK_ORDER_POSIX
        key = pick_shell(rows, order)
        assert key is not None, (
            f"+ ▾ lists no shell but the default to pick from {order}: {rows}"
        )
        return key, rows

    def _new_tab(self, before: set[str], action: Callable[[], Any], what: str) -> str:
        """Run ``action`` and return the id of the one tab it opened."""
        action()
        return self.wait(
            lambda: (lambda new: new[0] if len(new) == 1 else None)(
                [t for t in self.tab_ids() if t not in before]
            ),
            what=what,
        )

    def _tab(self, tab_id: str) -> dict[str, Any]:
        return next((t for t in self._all_tabs() if t.get("id") == tab_id), {})

    def _assert_runs(self, tab_id: str, shell: str) -> None:
        """The tab is a local ``shell`` tab, named after it, and ``shell`` answers."""
        tab = self._tab(tab_id)
        assert (self.active_tab() or {}).get("id") == tab_id, "the new tab is not the active one"
        assert tab.get("connectionType") == "local", tab
        config = (tab.get("config") or {}).get("config") or {}
        assert config.get("shell") == shell, f"the tab opens {config}, not {shell}"
        title = tab.get("title") or ""
        assert title.startswith(SHELL_NAMES[shell]), (
            f"the tab is named {title!r}, not after {SHELL_NAMES[shell]!r}"
        )
        # A prompt first: a line typed before the shell reads input can be lost.
        self.wait(
            lambda: bool(self.driver.read_terminal(tab_id).strip()),
            timeout=60.0,
            what=f"{shell}'s first prompt",
        )
        command = probe_command(shell)
        self.wait(
            lambda: self.driver.terminal_input(command, tab_id) is None,
            what=f"{shell} to accept the probe line",
        )
        probe = self.wait(
            lambda: parse_probe(self.driver.read_terminal(tab_id, join_full_width_rows=True)),
            timeout=30.0,
            what=f"{shell}'s PICK-SHELL answer",
        )
        problems = probe_problems(probe, shell, str(self.home) if self.home else None)
        assert not problems, problems

    def _open_palette(self, query: str) -> None:
        mac = sys.platform == "darwin"
        self.driver.press_key("p", meta=mac, ctrl=not mac, shift=not mac)
        self.wait(lambda: self.driver.exists(PALETTE_INPUT), what="the command palette")
        self.driver.type(PALETTE_INPUT, query)

    def _select_palette_row(self, row: str) -> None:
        """Walk the palette's result list with ArrowDown until ``row`` is selected."""
        self.wait(lambda: self.driver.exists(row), what=f"the palette row {row}")
        for _ in range(MAX_PALETTE_ROWS):
            if self.driver.get_attribute(row, "aria-selected") == "true":
                return
            self.driver.press_key("ArrowDown", PALETTE_INPUT)
        assert self.driver.get_attribute(row, "aria-selected") == "true", (
            f"ArrowDown never reached the palette row {row}"
        )

    # ── tests ────────────────────────────────────────────────────────────
    def test_plus_menu_opens_the_picked_shell(self):
        self.close_all_tabs()
        shell, rows = self._choose()
        default = next(k for k, v in rows.items() if v.strip().endswith(DEFAULT_MARK))
        assert rows[shell].strip() == SHELL_NAMES[shell], rows
        before = set(self.tab_ids())
        tab_id = self._new_tab(
            before,
            lambda: self.driver.click(f"{SHELL_ROW_PREFIX}{shell}"),
            what=f"the {shell} tab from + ▾",
        )
        self.wait(
            lambda: not self.driver.exists(NEW_TERMINAL_MENU_CONTENT), what="the + ▾ menu to close"
        )
        self.delay4user(2, reason=f"+ ▾ opened {shell}; the default is {default}")
        self._assert_runs(tab_id, shell)
        self.close_all_tabs()

    def test_palette_entry_opens_the_picked_shell(self):
        self.close_all_tabs()
        shell, _ = self._choose()
        self.driver.close_menus()
        self.wait(
            lambda: not self.driver.exists(NEW_TERMINAL_MENU_CONTENT), what="the + ▾ menu to close"
        )
        before = set(self.tab_ids())
        row = f"{PALETTE_ROW_PREFIX}{shell}"

        def run_entry() -> None:
            self._open_palette(f"New terminal: {SHELL_NAMES[shell]}")
            self._select_palette_row(row)
            assert self.driver.get_text(row).find(f"New terminal: {SHELL_NAMES[shell]}") >= 0, (
                self.driver.get_text(row)
            )
            self.driver.press_key("Enter", PALETTE_INPUT)
            self.wait(lambda: not self.driver.exists(PALETTE_INPUT), what="the palette to close")

        tab_id = self._new_tab(before, run_entry, what=f"the {shell} tab from the palette")
        self.delay4user(2, reason=f"the palette opened {shell}")
        self._assert_runs(tab_id, shell)
        self.close_all_tabs()


# ── live: a WSL default shell (Windows, the WSL lane) ────────────────────
#: Set by ``wsl-live.yml``: a missing distribution fails instead of skipping.
_REQUIRE_WSL = os.environ.get("TERMIHUB_REQUIRE_WSL") == "1"
_WSL_DISTROS = detect_wsl_distros() if IS_WINDOWS else []


def _wsl_gap() -> Optional[str]:
    """Why this host cannot open a WSL default shell, or ``None`` when it can.

    The reasons ``test_windows_shells.py`` uses, which the skip allowlist
    admits on the bulk lanes.
    """
    if not IS_WINDOWS:
        return "Windows shells and WSL are a Windows-only feature"
    if not _WSL_DISTROS:
        return "no WSL2 distribution installed on this host"
    return None


_WSL_GAP = _wsl_gap()

#: Prints the distribution's ``ID``; the typed line holds ``$((6*7))`` and
#: ``$ID`` unexpanded, so only the shell's output matches.
WSL_PROBE = '. /etc/os-release; echo "PICK-WSL $((6*7)) id=$ID"'
_WSL_PROBE_LINE = re.compile(r"^PICK-WSL 42 id=(?P<id>\S+)\s*$", re.M)


def _os_release_id(distro: str) -> str:
    """``ID`` from the distribution's ``/etc/os-release``, read outside the app."""
    result = subprocess.run(
        ["wsl.exe", "-d", distro, "--exec", "cat", "/etc/os-release"],
        capture_output=True,
        timeout=60,
        check=False,
    )
    text = result.stdout.decode("utf-8", errors="replace")
    match = re.search(r'^ID="?([^"\r\n]+)"?\s*$', text, re.MULTILINE)
    assert result.returncode == 0 and match, (
        f"could not read /etc/os-release of {distro!r}: rc={result.returncode} "
        f"stdout={text!r} stderr={result.stderr!r}"
    )
    return match.group(1)


def test_wsl_probe_matches_only_the_answer():
    assert _WSL_PROBE_LINE.search(WSL_PROBE) is None
    match = _WSL_PROBE_LINE.search(f"$ {WSL_PROBE}\nPICK-WSL 42 id=alpine\n")
    assert match is not None and match["id"] == "alpine"


@pytest.mark.integration
@pytest.mark.skipif(_WSL_GAP is not None and not _REQUIRE_WSL, reason=_WSL_GAP or "")
class TestShellPickerWslDefault(SettingsUi, TerminalUi, TabsUi, SystemTest):
    """Settings ▸ Default shell = ``wsl:<distro>``: New terminal opens a WSL tab."""

    request_timeout = 90.0

    def setup_method(self) -> None:
        if _WSL_GAP is not None:
            pytest.fail(f"TERMIHUB_REQUIRE_WSL=1 but {_WSL_GAP}")
        # Not wsl.exe's own default when there is a second one: a tab of the
        # chosen distribution cannot come from the platform's default.
        self.distro = _WSL_DISTROS[1] if len(_WSL_DISTROS) > 1 else _WSL_DISTROS[0]
        self.os_id = _os_release_id(self.distro)

    def reset_before_rerun(self) -> None:
        self.dismiss_modals()
        self.driver.close_menus()
        self.close_all_tabs()

    def test_wsl_default_shell_opens_a_wsl_tab_of_that_distribution(self):
        value = f"wsl:{self.distro}"
        self.close_all_tabs()
        self.open_settings_category("general")
        self.wait(
            lambda: value in (self.driver.select_options(DEFAULT_SHELL_SELECT) or []),
            what=f"Default shell to offer {value}",
        )
        self.select_setting("general", DEFAULT_SHELL_SELECT, value, key="defaultShell", expected=value)
        self.close_all_tabs()

        # + ▾ marks the distribution as the default.
        self.ensure_terminal()
        self.driver.click(NEW_TERMINAL_MENU)
        row = f"{SHELL_ROW_PREFIX}{value}"
        self.wait(
            lambda: self.driver.exists(row)
            and (self.driver.get_text(row) or "").strip() == f"WSL: {self.distro} {DEFAULT_MARK}",
            what=f"+ ▾ to list WSL: {self.distro} as the default",
        )
        self.driver.close_menus()
        self.wait(
            lambda: not self.driver.exists(NEW_TERMINAL_MENU_CONTENT), what="the + ▾ menu to close"
        )

        # A plain New terminal ("+") opens a WSL tab of that distribution.
        before = set(self.tab_ids())
        self.open_new_terminal()
        tab_id = self.wait(
            lambda: next((t for t in self.tab_ids() if t not in before), None),
            what="the New terminal tab",
        )
        tab = next(t for t in self._all_tabs() if t.get("id") == tab_id)
        assert tab.get("connectionType") == "wsl", tab
        config = (tab.get("config") or {}).get("config") or {}
        assert config.get("distribution") == self.distro, config
        assert (tab.get("title") or "").startswith(f"WSL: {self.distro}"), tab.get("title")

        # The session runs that distribution.
        self.wait(
            lambda: bool(self.driver.read_terminal(tab_id).strip()),
            timeout=60.0,
            what=f"{self.distro}'s first prompt",
        )
        self.wait(
            lambda: self.driver.terminal_input(WSL_PROBE, tab_id) is None,
            what="the WSL shell to accept the probe line",
        )
        found = self.wait(
            lambda: _WSL_PROBE_LINE.search(self.driver.read_terminal(tab_id)),
            timeout=30.0,
            what="the PICK-WSL answer",
        )
        assert found["id"] == self.os_id, (
            f"the tab runs a distribution with ID={found['id']}, not {self.distro} "
            f"(ID={self.os_id})"
        )
        self.delay4user(2, reason=f"New terminal opened WSL: {self.distro}")
        self.close_all_tabs()

        self.select_setting(
            "general", DEFAULT_SHELL_SELECT, PLATFORM_DEFAULT_SHELL, key="defaultShell", expected=None
        )
        self.close_all_tabs()
