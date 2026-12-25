"""Terminal-driving helpers (issue #831).

``TerminalUi`` covers the create/type/read loop nearly every suite needs: make a
terminal exist, send a command, and poll its output. Suites that touch a shell
mix this in alongside :class:`~termihub_harness.SystemTest`.
"""

from __future__ import annotations

import os
import sys
import time
from typing import TYPE_CHECKING, Callable, Optional, TypeVar

import pytest

from ..bridge import BridgeError
from ..git_bash import detect_git_bash
from ..systemtest import DEFAULT_WAIT_TIMEOUT, unique_name
from .base import HarnessMixin
from .lookups import active_leaf, iter_tabs

NEW_TERMINAL = "terminal-view-new-terminal"

#: The ``field-shell`` value that selects a POSIX shell on Windows. The local
#: backend defaults to PowerShell there, so suites that drive POSIX command syntax
#: (``printf '\xNN'``, ``exit``, forward-slash paths) request Git Bash instead —
#: the repo's POSIX-on-Windows shell (see ``tests/system/tests/test_windows_shells.py``).
WINDOWS_POSIX_SHELL = "gitbash"

#: Projection region of the session-lifecycle domain (twin of the frontend
#: ``SESSION_LIFECYCLE_REGION`` in ``app/src/store/sessionBridge.ts``). Its view is
#: ``{"sessions": {<tabId>: {status, exit, …}}}``.
SESSION_LIFECYCLE_REGION = "session-lifecycle"

#: Session statuses that mean the terminal has ended (twin of the frontend
#: ``regionExited`` in ``app/src/store/sessionBridge.ts``).
_EXITED_STATUSES = frozenset({"disconnected", "failed", "sessionLost"})


#: How soon after its start a shell's exit counts as "never started", in seconds
#: (twin of ``SHELL_START_WINDOW_MS`` in
#: ``app/src/components/Terminal/shellStartFailure.ts``). A clean ``exit`` inside
#: it keeps the tab on the start-failed strip instead of closing it (#8846).
SHELL_START_WINDOW_S = 2.0


#: Lines of a terminal a failed wait shows.
TAIL_LINES = 15


def terminal_tail(text: str, lines: int = TAIL_LINES) -> str:
    """The last non-blank ``lines`` of a terminal, for a failure message."""
    shown = [line.rstrip() for line in text.splitlines() if line.strip()]
    return "\n".join(f"  | {line}" for line in shown[-lines:]) or "  | (nothing)"


#: How long an idempotent command's output may take before the harness types
#: the line once more (#6361). Well above a loaded runner's echo round trip; on
#: a contended worker the wait's own contended deadline applies instead.
RETYPE_AFTER = 8.0

#: Set to ``1`` to turn the retype off (the stress-repeat job, #6361): an MSYS
#: line is then typed once with the full timeout, like every other line, so a
#: lost key fails the test instead of being typed past.
NO_RETYPE_ENV = "TERMIHUB_STRESS_NO_RETYPE"

T = TypeVar("T")


def prompt_after_line(text: str, line: str) -> bool:
    """Whether ``text`` has the whole line ``line`` and a non-blank line after it.

    For a command whose last output line is ``line``: the next non-blank line
    is the shell's prompt, printed once the command has finished and the shell
    reads input again. Seeing ``line`` alone means only that the output
    rendered; the command can still own the terminal (#6353).
    """
    lines = [row.strip() for row in text.splitlines()]
    hits = [i for i, row in enumerate(lines) if row == line]
    return bool(hits) and any(lines[hits[-1] + 1 :])


def type_until_shown(
    send: Callable[[], None],
    shown: Callable[[float], T],
    *,
    what: str,
    timeout: float = DEFAULT_WAIT_TIMEOUT,
) -> T:
    """Type a line with ``send``; if ``shown`` times out, type it once more.

    For idempotent lines only (an ``echo``, a size query): a line can be
    typed twice. ``shown(timeout)`` waits for the line's effect and raises
    ``AssertionError`` on a timeout.

    A shell can lose part of a line the harness typed whole (#6361). Bash on
    the MSYS runtime (Git Bash, also over SSH into Windows OpenSSH, whose
    ConPTY termiHub cannot nudge) loses the first key typed after a terminal
    resize, however long after the resize it comes (#6078, upstream
    msys2/msys2-runtime#414); no readiness signal can wait that out. The
    second line is typed after the first one failed, so it does not follow a
    resize unless the layout changed again in between. The retype is printed
    so a recurrence stays visible in the test output.

    Use it only where that cause applies (an MSYS shell after a resize). Any
    other lost input is a bug to diagnose, not to retype past: those lines are
    typed once and fail visibly, with the app log's ``Sending input`` line
    recording the bytes written.

    With :data:`NO_RETYPE_ENV` set the line is typed once and waited for with
    the full ``timeout``, so every loss fails (the stress-repeat job counts
    them).
    """
    send()
    if os.environ.get(NO_RETYPE_ENV) == "1":
        return shown(timeout)
    try:
        return shown(RETYPE_AFTER)
    except AssertionError as exc:
        first_line = str(exc).splitlines()[0] if str(exc) else ""
        print(
            f"[#6361] {what}: not shown after {RETYPE_AFTER:g}s, typing it again ({first_line})",
            file=sys.stderr,
        )
    send()
    return shown(timeout)


class TerminalUi(HarnessMixin):
    """Create a terminal, send commands, and poll its output."""

    if TYPE_CHECKING:  # provided by ConnectionsUi / SidebarUi, mixed in alongside
        def create_local_connection(
            self,
            name: str,
            *,
            shell: Optional[str] = None,
            command_marks: bool = False,
            connect: bool = False,
        ) -> str: ...

        def switch_to_connections_sidebar(self) -> None: ...

    def posix_shell_name(self) -> Optional[str]:
        """The ``field-shell`` value that yields a POSIX shell on this host.

        Returns :data:`WINDOWS_POSIX_SHELL` (``"gitbash"``) on Windows, where the
        local backend otherwise defaults to PowerShell, and ``None`` on macOS/Linux,
        where the default shell is already POSIX (so ``create_local_connection``
        keeps the platform default). On Windows without Git for Windows installed
        there is no POSIX shell, so the calling test is **skipped** — mirroring the
        ``skip_without_git_bash`` gate in ``test_windows_shells.py``.
        """
        if not sys.platform.startswith("win"):
            return None
        if not detect_git_bash():
            pytest.skip("Git Bash (Git for Windows) is not installed; no POSIX shell on Windows")
        return WINDOWS_POSIX_SHELL

    def ensure_posix_terminal(self) -> None:
        """Ensure a terminal running a **POSIX** shell exists and has printed a prompt.

        The generic terminal suites drive POSIX command syntax; :meth:`ensure_terminal`
        opens the platform *default* shell, which on Windows is PowerShell — where
        that syntax does not run, so those tests hung or mismatched once the Windows
        integration lane went live (#2674). On macOS/Linux the default shell is
        already POSIX, so this defers to :meth:`ensure_terminal` unchanged. On Windows
        it opens a Git Bash connection instead (the repo's POSIX-on-Windows shell,
        see ``test_windows_shells.py``), skipping the test when Git Bash is absent.
        """
        shell = self.posix_shell_name()
        if shell is None:
            self.ensure_terminal()
            return
        self.switch_to_connections_sidebar()
        self.create_local_connection(unique_name("posix-shell"), shell=shell, connect=True)
        self.wait(self.has_terminal, what="the Git Bash POSIX shell to be readable")

    def terminal_session_exited(self, tab_id: str) -> bool:
        """Whether the terminal session of tab ``tab_id`` has ended.

        Region-authoritative since #2625: the per-client ``terminalExitedTabs``
        slice was deleted, so the exited flag is read off the
        ``session-lifecycle`` region. A tab is exited when its lifecycle reports
        a terminal status or carries an ``exit``; a missing entry (never
        connected) reads as not exited.
        """
        sessions = self.projection_region_cache(SESSION_LIFECYCLE_REGION).get("sessions")
        life = sessions.get(tab_id) if isinstance(sessions, dict) else None
        if not isinstance(life, dict):
            return False
        return life.get("status") in _EXITED_STATUSES or life.get("exit") is not None

    def terminal_session_lifecycle(self, tab_id: str) -> dict:
        """The ``session-lifecycle`` region entry of tab ``tab_id`` (``status``,
        ``reconnect``, ``reconnectError``, ``sessionId``, …), or ``{}`` when it
        has no entry."""
        sessions = self.projection_region_cache(SESSION_LIFECYCLE_REGION).get("sessions")
        life = sessions.get(tab_id) if isinstance(sessions, dict) else None
        return life if isinstance(life, dict) else {}

    def terminal_session_status(self, tab_id: str) -> Optional[str]:
        """The ``session-lifecycle`` status of tab ``tab_id`` (e.g.
        ``"connected"``, ``"reconnecting"``), or ``None`` when it has no entry."""
        return self.terminal_session_lifecycle(tab_id).get("status")

    def has_terminal(self) -> bool:
        """Whether the **active** tab is a readable terminal.

        Reads the active-tab default (no ``tabId``). SSH/telnet suites poll this
        right after opening a connection, where the just-opened terminal becomes
        the active tab — so "active tab is a terminal" is the signal they want
        (e.g. waiting for a *second* connection's terminal). :meth:`ensure_terminal`
        deliberately does **not** rely on it (see there).
        """
        try:
            self.driver.read_terminal()
            return True
        except BridgeError:
            return False

    def _terminal_buffers(self) -> list[str]:
        """Buffer text of every registered terminal tab, by id (not active-tab).

        Walks the panel tree and reads each tab by its own id, skipping tabs that
        are not terminals or whose xterm is not registered yet (``BridgeError``).
        Reading by id sidesteps the active-tab default, which is the whole point
        for the post-restart focus race in :meth:`ensure_terminal`.
        """
        buffers: list[str] = []
        try:
            tabs = iter_tabs(self.driver.get_state("rootPanel"))
        except BridgeError:
            return buffers
        for tab in tabs:
            tab_id = tab.get("id")
            if not tab_id:
                continue
            try:
                buffers.append(self.driver.read_terminal(tab_id))
            except BridgeError:
                continue
        return buffers

    def ensure_terminal(self) -> None:
        """Make sure a terminal exists and its shell has printed a prompt.

        Polls terminal tabs **by id** rather than the active-tab default: right
        after :meth:`~termihub_harness.SystemTest.restart_app` the freshly-spawned
        terminal can briefly not be the active tab, so reading the active tab
        (``read_terminal()`` with no id) sees an empty/other buffer and times out
        even though the shell has already started (#867). Accepting a prompt on
        any terminal tab sidesteps that focus race. A non-empty buffer already
        implies a terminal exists, so a single wait covers both conditions.
        """
        if not self._terminal_buffers():
            self.driver.click(NEW_TERMINAL)
        self.wait(
            lambda: any(buf.strip() for buf in self._terminal_buffers()),
            what="a terminal with a shell prompt",
        )

    def ensure_terminal_in_active_panel(self) -> None:
        """Ensure the **active** panel holds a readable terminal.

        Unlike :meth:`ensure_terminal`, which is satisfied by a terminal *anywhere*
        in the tree, this targets the panel that ``addTab`` and terminal input
        actually hit — ``activePanelId``. Right after a split the freshly-created
        active panel is empty while the original panel still holds a readable
        terminal, so the tree-wide check would wrongly conclude "a terminal exists"
        and never populate the new panel — leaving input with nowhere to go ("no
        active terminal", #1656). Synchronise on the *active panel's own* terminal
        instead: create one there if it has none, then wait until that terminal is
        readable (a non-empty active buffer is exactly the ``getActiveTabId`` +
        registered-xterm signal input needs).
        """
        leaf = active_leaf(self.driver)
        has_terminal = bool(leaf and any(
            (tab.get("contentType") or "terminal") == "terminal" for tab in (leaf.get("tabs") or [])
        ))
        if not has_terminal:
            self.driver.click(NEW_TERMINAL)
        self.wait(self._active_terminal_ready, what="a readable terminal in the active panel")

    def _active_terminal_ready(self) -> bool:
        """Whether the active tab is a terminal with a shell prompt already printed."""
        try:
            return bool(self.driver.read_terminal().strip())
        except BridgeError:
            return False

    def open_new_terminal(self) -> None:
        """Click the toolbar "new terminal" button to open another terminal tab.

        Unlike :meth:`ensure_terminal` (which creates the *first* terminal only if
        none exists), this always opens an additional one — the primitive the
        performance suite uses to stand up many concurrent terminals.
        """
        self.driver.click(NEW_TERMINAL)

    def wait_past_shell_start_window(self) -> None:
        """Let a just-started shell outlive the start window before ``exit`` (#8846).

        A shell that ends inside :data:`SHELL_START_WINDOW_S` never started, so
        its clean exit keeps the tab on the start-failed strip. A suite that
        grades the clean-exit close waits this out first.
        """
        time.sleep(SHELL_START_WINDOW_S + 0.5)

    def run_command(self, command: str) -> None:
        """Type a command into the active terminal (a newline is appended).

        Retries while the backend session is still registering: an SSH session
        connects asynchronously, so the terminal buffer can be readable a moment
        before its session accepts input. A failed send transmits nothing, so the
        retry never double-sends.
        """
        self.wait(
            lambda: self._send_terminal_input(command),
            what="the terminal session to accept input",
        )

    def run_command_for_output(
        self,
        command: str,
        needle: str,
        *,
        msys_after_resize: bool,
        timeout: float = DEFAULT_WAIT_TIMEOUT,
    ) -> str:
        """Run an idempotent ``command`` until ``needle`` shows; return the text.

        :meth:`run_command` + :meth:`wait_for_output`. Only when
        ``msys_after_resize`` says the shell runs on the MSYS runtime and the
        terminal was just resized is the command typed a second time when its
        output does not show (see :func:`type_until_shown`, #6361); otherwise it
        is typed once and a lost line fails. ``needle`` must not appear in the
        typed line itself.
        """
        if not msys_after_resize:
            self.run_command(command)
            return self.wait_for_output(needle, timeout=timeout)
        return type_until_shown(
            lambda: self.run_command(command),
            lambda limit: self.wait_for_output(needle, timeout=limit),
            what=f"{needle!r} from {command!r}",
            timeout=timeout,
        )

    def wait_for_line_then_prompt(
        self, line: str, *, timeout: float = DEFAULT_WAIT_TIMEOUT
    ) -> str:
        """Poll the active terminal until ``line`` shows and a prompt follows it.

        For a command whose last output line is ``line`` (``seq 1 500`` ends
        with ``500``). The next command must not be typed before the prompt:
        on Windows, a line typed into PowerShell while a native MSYS command
        such as ``seq`` still ran was mangled (``seq 501 600m``, its Enter
        lost) in the nightly's auto-scroll grade (#6353). ``line`` is matched
        as a whole line, so an echoed command line that contains it does not
        count. On a timeout the error ends with what the terminal shows.
        """
        last = ""

        def found() -> Optional[str]:
            nonlocal last
            last = self.driver.read_terminal()
            return last if prompt_after_line(last, line) else None

        try:
            return self.wait(
                found, timeout=timeout, what=f"the line {line!r} and the prompt after it"
            )
        except AssertionError as exc:
            raise AssertionError(f"{exc}\nthe terminal shows:\n{terminal_tail(last)}") from None

    def _send_terminal_input(self, command: str) -> bool:
        """``driver.terminal_input`` that returns True, for :meth:`wait`."""
        self.driver.terminal_input(command)
        return True

    def wait_for_output(
        self, needle: str, *, tab_id: Optional[str] = None, timeout: float = DEFAULT_WAIT_TIMEOUT
    ) -> str:
        """Poll a terminal until it contains ``needle``; return the full text.

        Reads the active terminal unless ``tab_id`` names a specific one. On a
        timeout the error ends with what the terminal shows (#6046): only the
        last attempt of a rerun test keeps its ``terminal.txt``.
        """
        last = ""

        def found() -> Optional[str]:
            nonlocal last
            last = self.driver.read_terminal(tab_id)
            return last if needle in last else None

        try:
            return self.wait(found, timeout=timeout, what=f"{needle!r} in terminal output")
        except AssertionError as exc:
            raise AssertionError(f"{exc}\nthe terminal shows:\n{terminal_tail(last)}") from None
