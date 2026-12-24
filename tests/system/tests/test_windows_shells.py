"""Windows shell selection (PowerShell, cmd.exe, Git Bash) and WSL sessions.

Covers MT-LOCAL-02, 04, 06 and 11..20 on the Python bridge harness (#975, part
of #803 / epic #799).

**Windows-only.** These exercise ConPTY and Windows-native shells/WSL, so the
whole module skips on non-Windows hosts (the inverse of the ``skip_on_windows``
pattern in :mod:`test_cross_platform`). The bridge runs natively on Windows (no
``tauri-driver``), so this suite runs in Windows CI (#804) where the WebdriverIO
spec could not run reliably.

Where the old WebdriverIO tests could only assert "the ``.xterm`` element still
exists" (they could not read the GPU canvas), the bridge reads the reconstructed
terminal buffer — so these assert the **actual** behavior: a selected shell
spawns, accepts input, and echoes a marker; the editor defaults to PowerShell;
and the WSL file browser follows the shell's cwd.

**Architectural divergence from the old spec.** The old MT-LOCAL-11/12 cases
assumed WSL distributions appear *inside the Local shell dropdown*. The codebase
since moved WSL to a **dedicated, Windows-only ``wsl`` connection type** (see
``crates/core/src/backends/wsl.rs`` and ``app/src-tauri/src/session/registry.rs``), with its
own ``field-distribution`` selector — so the Local dropdown lists only the
Windows shells (``powershell``/``cmd``/``gitbash``) and WSL is created from its
own type. These tests follow the code: the Local-dropdown checks assert the
Windows shells, and the WSL cases drive the ``wsl`` type. WSL cases skip cleanly
when no WSL2 distribution is installed (mirroring the backend's own detection).
"""

from __future__ import annotations

import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import pytest

from termihub_harness import (
    ConnectionsUi,
    FilesUi,
    LayoutUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)
from termihub_harness import timing
from termihub_harness.git_bash import detect_git_bash
from termihub_harness.output_stream import consecutive_runs
from termihub_harness.shell import ShellCommands, is_absolute_path
from termihub_harness.ui.files import drive_letter_of, is_drive_root, same_local_folder
from termihub_harness.wsl import detect_wsl_distros

pytestmark = pytest.mark.integration

_IS_WINDOWS = sys.platform.startswith("win")
#: Echo builders that keep the marker out of the typed line (#6353): the wait
#: must match the shell's output, never the echoed command.
_PWSH = ShellCommands(windows=True)
_POSIX = ShellCommands(windows=False)

#: MT-LOCAL-30: untracked files per ``git status`` listing (more than a
#: screenful, so the listing scrolls while it paints) and listings per run.
CMD_PAINT_FILES = 400
CMD_PAINT_RUNS = 3
#: Echoed after the listings: cmd prints it once all of them have painted.
CMD_PAINT_SENTINEL = "PAINT-DONE"
#: A cmd.exe prompt line (``C:\path>``), as the reconstructed buffer shows it.
CMD_PROMPT = re.compile(r"^[A-Za-z]:\\.*>")
#: Ceiling for ``dir /s`` over ``System32\drivers``: observed 1.06 s on the
#: windows-latest integration lane (#4931); ~14x headroom for a loaded runner.
CMD_DIR_S_BUDGET = 15.0

skip_on_non_windows = pytest.mark.skipif(
    not _IS_WINDOWS, reason="Windows shells and WSL are a Windows-only feature"
)

# Probe the host once at import (cheap, cached) so WSL cases skip when WSL2 is
# absent — the same `wsl.exe --list --quiet` the backend uses to populate the
# distribution dropdown, so the gate and the app agree on availability.
_WSL_DISTROS = detect_wsl_distros() if _IS_WINDOWS else []

# Name fragments of general-purpose Linux distros. `wsl.exe --list` also surfaces
# utility/appliance distros (docker-desktop, podman-machine, rancher, and vendor
# packaging environments) whose default shells lack a normal interactive setup or
# `/mnt/<drive>` automount — unsuitable for exercising shell I/O and cwd/path
# translation. Prefer a real distro for the suite; the backend's own default is
# just `distros[0]`, which these tests do not assert.
_GENERAL_PURPOSE_DISTROS = (
    "ubuntu",
    "debian",
    "kali",
    "fedora",
    "opensuse",
    "suse",
    "alma",
    "rocky",
    "oracle",
    "arch",
    "mint",
)


def _pick_wsl_distro(distros: list[str]) -> str | None:
    """Choose a general-purpose distro for the suite, falling back to the first.

    Iterates the families in priority order (Ubuntu/Debian first — the canonical
    WSL distros) and returns the first installed distro matching the
    highest-priority family, so the suite verifies WSL behavior against a
    representative distro rather than whichever happens to enumerate first.
    """
    for family in _GENERAL_PURPOSE_DISTROS:
        for distro in distros:
            if family in distro.lower():
                return distro
    return distros[0] if distros else None


_WSL_DISTRO = _pick_wsl_distro(_WSL_DISTROS)

skip_without_wsl = pytest.mark.skipif(
    not _WSL_DISTROS, reason="no WSL2 distribution installed on this host"
)

# Git Bash — unlike PowerShell and cmd.exe, which the local backend always detects
# on Windows — is only present when Git for Windows is installed, so it appears
# among the detected shells (and in the editor's `field-shell` dropdown) only then.
# Probe the same install paths the backend checks so the gate and the app agree,
# and skip the Git Bash case cleanly when it is absent (mirrors `skip_without_wsl`).
_HAS_GIT_BASH = detect_git_bash() if _IS_WINDOWS else False

skip_without_git_bash = pytest.mark.skipif(
    not _HAS_GIT_BASH, reason="Git Bash (Git for Windows) is not installed on this host"
)


@skip_on_non_windows
class TestWindowsShells(
    TerminalUi, TabsUi, LayoutUi, SidebarUi, FilesUi, ConnectionsUi, SystemTest
):
    """PowerShell / cmd.exe selection, rendering, input, and the shell selector."""

    # ── MT-LOCAL-02/14: a saved PowerShell connection spawns and accepts input ──
    def test_powershell_session_renders_and_accepts_input(self):
        self.close_all_tabs()
        name = unique_name("win-powershell")
        self.create_local_connection(name, shell="powershell")
        self.switch_to_connections_sidebar()
        self.connect_connection(name)

        self.wait(self.has_terminal, what="the PowerShell shell to be readable")
        marker = "WIN_PS_MARKER"
        self.run_command(_PWSH.echo_marker(marker))
        assert marker in self.wait_for_output(marker)

    # ── WIN-SHELL-02: a saved cmd.exe connection spawns and accepts input ───────
    def test_cmd_session_renders_and_accepts_input(self):
        self.close_all_tabs()
        name = unique_name("win-cmd")
        self.create_local_connection(name, shell="cmd")
        self.switch_to_connections_sidebar()
        self.connect_connection(name)

        self.wait(self.has_terminal, what="the cmd.exe shell to be readable")
        marker = "WIN_CMD_MARKER"
        self.run_command(ShellCommands.cmd_echo_marker(marker))
        assert marker in self.wait_for_output(marker)

    # ── MT-LOCAL-30: cmd.exe paints long output in order ────────────────────────
    def test_cmd_output_paints_in_order(self):
        """MT-LOCAL-30: repeated ``git status`` with 400 untracked files paints
        each listing as one unbroken block with the prompt after it, and a
        ``dir /s`` completes within its bound."""
        repo = Path(tempfile.mkdtemp(prefix="thub-cmd-paint-"))
        try:
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            names = [f"untracked-{i:03d}.txt" for i in range(CMD_PAINT_FILES)]
            for name in names:
                (repo / name).write_text("x", encoding="utf-8")
            self.close_all_tabs()
            self.create_local_connection(
                unique_name("cmd-paint"), shell="cmd", starting_directory=str(repo), connect=True
            )
            self.wait(self.has_terminal, what="the cmd tab")
            tab_id = self.wait(self.active_tab, what="the active cmd tab")["id"]
            for _ in range(CMD_PAINT_RUNS):
                self.run_command("git status")
                self.run_command("")
                self.run_command("")
            # cmd.exe runs typed-ahead lines in order, so the sentinel's output
            # paints only after the last listing, its trailer and its prompt.
            # Waiting on the third listing alone raced that tail (2026-12-13
            # nightly: the last listing's prompt had not painted yet). The caret
            # keeps the sentinel out of the typed line (#6353).
            self.run_command(ShellCommands.cmd_echo_marker(CMD_PAINT_SENTINEL))

            def painted() -> str | None:
                text = self.driver.read_terminal(tab_id)
                return text if CMD_PAINT_SENTINEL in text else None

            text = self.wait(painted, timeout=90.0, what="the output after the git status runs")
            runs = consecutive_runs(text, names)
            assert len(runs) >= CMD_PAINT_RUNS, (
                f"{len(runs)} of {CMD_PAINT_RUNS} git status listings painted unbroken"
            )
            lines = text.splitlines()
            for start in runs:
                after = lines[start + len(names) : start + len(names) + 8]
                assert any(CMD_PROMPT.match(line) for line in after), (
                    f"no cmd prompt after the listing at line {start}: {after}"
                )

            started = time.monotonic()
            self.run_command(r'dir /s "%SystemRoot%\System32\drivers" & echo DIR^-DONE')
            self.wait_for_output("DIR-DONE", tab_id=tab_id, timeout=120.0)
            elapsed = time.monotonic() - started
            print(f"\n[termihub-measure] cmd-paint dir_s_seconds={elapsed:.2f}")
            timing.record("measure:cmd-paint:dir_s_seconds", elapsed, CMD_DIR_S_BUDGET)
            assert elapsed <= CMD_DIR_S_BUDGET, f"dir /s took {elapsed:.1f}s"
        finally:
            shutil.rmtree(repo, ignore_errors=True)

    # ── MT-LOCAL-15: a saved Git Bash connection spawns and echoes a POSIX marker
    #    (skips when Git for Windows is not installed) ─────────────────────────────
    @skip_without_git_bash
    def test_gitbash_session_renders_and_accepts_input(self):
        self.close_all_tabs()
        name = unique_name("win-gitbash")
        self.create_local_connection(name, shell="gitbash")
        self.switch_to_connections_sidebar()
        self.connect_connection(name)

        self.wait(self.has_terminal, what="the Git Bash shell to be readable")
        # Git Bash is an MSYS bash, so the POSIX `echo` builtin works — unlike the
        # PowerShell/cmd cases, this asserts the *POSIX* dialect actually runs.
        marker = "WIN_GITBASH_MARKER"
        self.run_command(_POSIX.echo_marker(marker))
        assert marker in self.wait_for_output(marker)

    # ── MT-LOCAL-13: the Local shell dropdown defaults to PowerShell ────────────
    def test_shell_dropdown_defaults_to_powershell(self):
        self.set_sidebar_visible(True)
        self.open_new_connection_editor()
        self.wait(lambda: self.driver.exists("field-shell"), what="the shell field")
        # PowerShell 7 (`pwsh`) is the default when installed, else Windows
        # PowerShell (#3728).
        value = self.driver.get_value("field-shell").lower()
        assert "pwsh" in value or "powershell" in value, value
        self.driver.click(self.EDITOR_CANCEL)

    # ── MT-LOCAL-11: the Local dropdown offers the Windows shells; WSL is its
    #    own type ───────────────────────────────────────────────────────────────
    def test_shell_dropdown_offers_windows_shells_and_wsl_is_a_type(self):
        self.set_sidebar_visible(True)
        self.open_new_connection_editor()
        self.wait(lambda: self.driver.exists("field-shell"), what="the shell field")
        # Both Windows shells must be selectable options (select succeeds only if
        # the <option> exists), proving the dropdown is populated per-OS.
        self.select_shell("powershell")
        self.select_shell("cmd")
        # WSL is no longer a shell-dropdown entry — it is a first-class connection
        # type, so the type <select> must offer it on Windows.
        self.select_connection_type("wsl")
        assert self.driver.get_value(self.EDITOR_TYPE) == "wsl"
        self.driver.click(self.EDITOR_CANCEL)

    # ── MT-LOCAL-04: rapidly created shells each accept input independently ─────
    def test_rapidly_created_shells_accept_input(self):
        self.close_all_tabs()
        cases = [("win-rapid-ps", "powershell"), ("win-rapid-cmd", "cmd")]
        names = []
        for purpose, shell in cases:
            name = unique_name(purpose)
            self.create_local_connection(name, shell=shell)
            self.switch_to_connections_sidebar()
            self.connect_connection(name)
            names.append(name)

        assert self.tab_count() >= len(cases)
        echo_by_shell = {"powershell": _PWSH.echo_marker, "cmd": ShellCommands.cmd_echo_marker}
        for name, (_, shell) in zip(names, cases):
            tab = self.wait(lambda n=name: self.find_tab(n), what=f"tab {name!r}")
            self.switch_to_tab(tab["id"])
            marker = f"RAPID_{name[-8:]}"
            self.run_command(echo_by_shell[shell](marker))
            assert marker in self.wait_for_output(marker, tab_id=tab["id"])

    # ── MT-LOCAL-06: a Windows shell starts without excessive delay ─────────────
    def test_shell_starts_without_excessive_delay(self):
        self.close_all_tabs()
        name = unique_name("win-startup")
        self.create_local_connection(name, shell="powershell", connect=True)
        # A readable buffer means the shell process started and printed; the wait's
        # default timeout (well under the old 5 s budget) is the delay ceiling.
        self.wait(self.has_terminal, what="the shell to start promptly")

    # ── MT-LOCAL-16: the toolbar "new terminal" opens the default shell ─────────
    def test_new_terminal_toolbar_opens_default_shell(self):
        self.close_all_tabs()
        # ensure_terminal clicks the toolbar new-terminal button when none exists,
        # which is the same action as the Ctrl+Shift+` shortcut; it resolves only
        # once a shell has printed a prompt.
        self.ensure_terminal()
        assert self.has_terminal()

    # ── cwd: the local file browser follows a Windows shell's directory ─────────
    def test_file_browser_shows_path_for_a_windows_shell(self):
        self.close_all_tabs()
        name = unique_name("win-fb")
        self.create_local_connection(name, shell="powershell", connect=True)
        self.wait(self.has_terminal, what="the shell to be readable")
        path = self.open_file_browser()
        assert is_absolute_path(path)
        self.switch_to_connections_sidebar()

    def test_file_browser_follows_powershell_cd_with_command_marks(self):
        # #5017: PowerShell's location is not its process directory, so the
        # browser follows its `cd` only with the opt-in Command Marks hook.
        self.close_all_tabs()
        self.open_cwd_following_terminal()
        self.open_file_browser()
        self.switch_to_connections_sidebar()
        self.run_command("cd $env:WINDIR")
        self.switch_to_files_sidebar()
        assert "Windows" in self.wait_for_path_contains("Windows")
        self.switch_to_connections_sidebar()

    # ── #7185: the "This PC" menu lists the drives and switches to one ──────────
    def test_this_pc_menu_lists_the_drives_and_opens_one(self):
        # Driven through the app since #7325: the
        # menu exists only on Windows and the drive list is `cfg(windows)`.
        self.close_all_tabs()
        name = unique_name("win-drives")
        self.create_local_connection(name, shell="powershell", connect=True)
        tab = self.wait(lambda: self.find_tab(name), what=f"the {name!r} terminal tab")
        self.wait(self.has_terminal, what="the shell to be readable")
        self.open_file_browser()
        # The local browser is one pane for every local tab: until this tab's
        # folder is listed it still shows the closed tab's (the cd test above
        # leaves C:\Windows), and Back would not return there. This PowerShell
        # has no Command Marks, so its folder is its process directory, the
        # app's home. The backend reports it once the first prompt is quiet, and
        # the browser then navigates there: a drive picked earlier is undone
        # (nightly 51328200025, #6353).
        start = self.wait_for_reported_folder(tab["id"])
        assert same_local_folder(start, self.shell_home()), (
            f"the new PowerShell reported {start!r}, not the app's home {self.shell_home()!r}"
        )
        current = drive_letter_of(start)
        assert current, f"the browser shows no drive path: {start!r}"

        letters = self.open_drive_menu()
        assert current in letters, f"the menu lists {letters}, the browser is on {current}:"
        assert not self.driver.exists("file-browser-drives-error")
        root = self.switch_drive(current)
        assert is_drive_root(root), f"picking {current}: opened {root!r}, not the drive's root"
        # The switch is one step of the folder history (#7101): Back returns.
        assert self.history_step("back") == start
        self.switch_to_connections_sidebar()


@skip_on_non_windows
@skip_without_wsl
class TestWsl(
    TerminalUi, TabsUi, LayoutUi, SidebarUi, FilesUi, ConnectionsUi, SystemTest
):
    """WSL sessions via the dedicated ``wsl`` type: spawn, cwd, path translation."""

    def _open_wsl_terminal(self, purpose: str) -> str:
        """Create + open a WSL terminal on the default distro and await its prompt.

        Returns the connection name. Uses **Save and connect** — WSL has no auth
        step, so the session opens directly with no password prompt.
        """
        self.close_all_tabs()
        # Connecting a terminal can leave the sidebar on the Files view; the
        # editor's New Connection button only exists on the Connections view, so
        # ensure it before creating (idempotent).
        self.switch_to_connections_sidebar()
        name = unique_name(purpose)
        self.create_wsl_connection(name, distribution=_WSL_DISTRO, connect=True)
        self.wait(self.has_terminal, what="the WSL shell to be readable")
        # Gate on a confirmed *interactive* session before any cwd work: a cold
        # WSL distro can lag in registering the session for input and sourcing its
        # shell integration, longer than the default wait. Echo a marker once (the
        # first time the session accepts input) and wait for it to round-trip, so
        # later run_command/cd calls and OSC 7 cwd-following operate on a ready
        # session rather than racing startup.
        marker = f"WSLRDY{name[-8:]}"
        sent = False

        def interactive() -> bool:
            nonlocal sent
            if not sent:
                # Split, so only the output matches; raises until registered.
                self.driver.terminal_input(_POSIX.echo_marker(marker))
                sent = True  # set only after a successful send (no double-send)
            return marker in self.driver.read_terminal()

        self.wait(interactive, timeout=45, what="the WSL session to accept input")
        return name

    # ── MT-LOCAL-12: a WSL distro launches and accepts POSIX input ──────────────
    def test_wsl_session_renders_and_accepts_input(self):
        self._open_wsl_terminal("wsl-launch")
        marker = "WSL_MARKER"
        self.run_command(_POSIX.echo_marker(marker))
        assert marker in self.wait_for_output(marker)

    # ── MT-LOCAL-20: WSL startup has no "clear: command not found" error ────────
    def test_wsl_has_no_clear_command_error(self):
        self._open_wsl_terminal("wsl-clear")
        text = self.wait(
            lambda: (lambda t: t if t.strip() else None)(self.driver.read_terminal()),
            what="the WSL shell to print its prompt",
        )
        assert "clear: command not found" not in text

    # ── MT-LOCAL-17/18/19: the WSL file browser follows the shell's cwd ─────────
    def test_wsl_file_browser_follows_cwd(self):
        # All three cwd facets run on a single warm WSL session: spinning up a
        # fresh distro per assertion churned WSL hard enough to make OSC 7 lag on
        # the later cases. Each `cd` emits OSC 7 on the next prompt, which the
        # browser follows; the waits allow headroom for that emission.
        self._open_wsl_terminal("wsl-fb")

        # MT-LOCAL-17: the initial path is absolute — a UNC share
        # (\\wsl$\<distro>\... or \\wsl.localhost\) or a drive mount.
        initial = self.open_file_browser()
        assert is_absolute_path(initial)

        # MT-LOCAL-18: a `cd` into a normal Linux dir is followed (the terminal
        # stays active while the Files sidebar is shown, so input reaches it).
        self.run_command("cd /tmp")
        assert "tmp" in self.wait_for_path_contains("tmp", timeout=40)

        # MT-LOCAL-19: /mnt/c is a Windows drive mount, shown as a native drive
        # path (C:/...) rather than the inaccessible \\wsl$\ UNC view.
        self.run_command("cd /mnt/c")
        drive_path = self.wait(
            lambda: (lambda p: p if re.search(r"[A-Za-z]:", p) else None)(
                self.file_browser_path()
            ),
            timeout=40,
            what="a Windows drive path in the file browser",
        )
        assert re.search(r"[Cc]:", drive_path)
