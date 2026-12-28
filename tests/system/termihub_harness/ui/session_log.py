"""Session logging: start, the tab mark, stop and the transcript (#1960, #8816, #8817).

A terminal's output can be written to a file from the terminal toolbar's "…"
menu (**Log session output**). While it logs, the toolbar shows a **Stop
logging** chip for the shown tab, and every logging tab, shown or not, carries
a mark whose menu stops the log (a click on it also selects its tab, #9073). Starting and stopping each raise a
toast that names the transcript; the default transcript folder is ``sessions``
beside the app's log file, which the harness pins inside the suite's scratch
config dir (``TERMIHUB_LOG_DIR``, see
:attr:`~termihub_harness.orchestrator.AppInstance.log_dir`).

:class:`SessionLogUi` drives those controls. The module-level helpers are pure,
so the normal lane can test them without an app.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import TYPE_CHECKING, Iterable, Optional

from .base import HarnessMixin

#: The "…" menu entry that starts (or stops) logging the shown terminal.
TOGGLE_LOGGING = "terminal-view-toggle-logging"
#: The toolbar's **Stop logging** chip, shown while the shown terminal logs.
LOGGING_CHIP = "terminal-view-active-logging"
#: The tab context menu's **Session ▸** row, whose submenu holds the logging row (#9750).
CONTEXT_SESSION = "tab-context-session"
#: The Session submenu's check row **Log session output** (#9750), ticked while that tab logs.
CONTEXT_LOGGING = "tab-context-logging"
#: The toast raised when logging starts; names the transcript.
STARTED_TOAST = "session-log-started"
#: The toast raised when logging stops; names the saved transcript.
SAVED_TOAST = "session-log-saved"
#: The saved toast's **Open** (in termiHub's editor) and show-in-folder buttons.
SAVED_OPEN = "session-log-saved-open"
SAVED_SHOW = "session-log-saved-show"
#: The folder under the app's log directory that holds default transcripts.
TRANSCRIPT_DIR = "sessions"
#: The command palette's input, and its "Dismiss all notifications" row (#9499).
PALETTE_INPUT = "command-palette-input"
PALETTE_DISMISS_ALL = "command-palette-item-command:dismiss-all-notifications"
#: A control that is not a terminal, so xterm does not swallow the palette chord.
SHORTCUT_FOCUS_TARGET = "activity-bar-settings"


def tab_logging_badge_testid(tab_id: str) -> str:
    """The testid of the mark on a logging tab (``TabLoggingBadge``)."""
    return f"tab-logging-badge-{tab_id}"


def transcript_dir(log_dir: Path) -> Path:
    """The default transcript folder for an app whose log directory is ``log_dir``."""
    return Path(log_dir) / TRANSCRIPT_DIR


def transcripts(log_dir: Path) -> set[Path]:
    """The ``*.log`` transcripts in the default folder (empty when it is missing)."""
    folder = transcript_dir(log_dir)
    if not folder.is_dir():
        return set()
    return {p for p in folder.iterdir() if p.is_file() and p.suffix == ".log"}


def new_transcript(before: Iterable[Path], after: Iterable[Path]) -> Optional[Path]:
    """The one transcript in ``after`` that is not in ``before``, else ``None``.

    ``None`` too when more than one appeared: a test cannot tell which is its.
    """
    added = set(after) - set(before)
    return next(iter(added)) if len(added) == 1 else None


def toast_names_transcript_problems(
    toast_text: Optional[str], transcript: Path
) -> list[str]:
    """What is wrong with a start or stop toast that must name ``transcript``.

    The toast's title quotes the file name and its description is the full
    path; ``None`` means the toast was not shown.
    """
    if toast_text is None:
        return [f"no toast naming {transcript.name!r}"]
    problems = []
    if transcript.name not in toast_text:
        problems.append(f"the toast does not name {transcript.name!r}: {toast_text!r}")
    if transcript.parent.name != TRANSCRIPT_DIR:
        problems.append(f"{transcript} is not in a {TRANSCRIPT_DIR!r} folder")
    return problems


def scratch_shell_env(root: Path, platform: str = sys.platform) -> dict[str, str]:
    """Variables that keep a local shell off the user's dotfiles and history.

    The Python twin of the Rust ``ScratchShellEnv``
    (``crates/core/src/backends/local_shell_scratch_env.rs``): ``HOME``,
    ``ZDOTDIR``, the ``XDG_*`` folders and ``HISTFILE`` all point into
    ``root``, which is created along with an empty ``.zshenv`` (it keeps zsh's
    new-user menu away). ``SHELL_SESSION_HISTORY=0`` stops macOS's per-session
    history. On Windows the harness already gives every test app a private
    PSReadLine history (:mod:`termihub_harness.psreadline`) and PowerShell
    reads no ``HOME``, so nothing is added there.
    """
    if platform.startswith("win"):
        return {}
    root = Path(root)
    xdg = {
        "XDG_CONFIG_HOME": root / ".config",
        "XDG_DATA_HOME": root / ".local" / "share",
        "XDG_STATE_HOME": root / ".local" / "state",
        "XDG_CACHE_HOME": root / ".cache",
    }
    for folder in (root, *xdg.values()):
        folder.mkdir(parents=True, exist_ok=True)
    (root / ".zshenv").touch()
    return {
        "HOME": str(root),
        "ZDOTDIR": str(root),
        "HISTFILE": str(root / ".th_history"),
        "SHELL_SESSION_HISTORY": "0",
        **{name: str(path) for name, path in xdg.items()},
    }


class SessionLogUi(HarnessMixin):
    """Start and stop session logging and read its toasts and tab mark.

    Mix in alongside :class:`~termihub_harness.ui.LayoutUi` (for the "…" menu)
    and :class:`~termihub_harness.SystemTest`.
    """

    if TYPE_CHECKING:  # provided by LayoutUi, mixed in alongside

        def invoke_terminal_toolbar_action(self, action: str) -> None: ...

    def toggle_session_logging(self) -> None:
        """Pick **Log session output** / **Stop logging output** in the "…" menu."""
        self.invoke_terminal_toolbar_action(TOGGLE_LOGGING)

    def logging_chip_shown(self) -> bool:
        """Whether the toolbar shows the **Stop logging** chip (the shown tab logs)."""
        return self.driver.exists(LOGGING_CHIP)

    def started_toast_text(self) -> Optional[str]:
        """The logging-started toast's text, or ``None`` while it is not shown."""
        if not self.driver.exists(STARTED_TOAST):
            return None
        return self.driver.get_text(STARTED_TOAST)

    def saved_toast_text(self) -> Optional[str]:
        """The session-log-saved toast's text, or ``None`` while it is not shown."""
        if not self.driver.exists(SAVED_TOAST):
            return None
        return self.driver.get_text(SAVED_TOAST)

    def context_menu_offers_stop_logging(self) -> bool:
        """Whether an open tab context menu shows **Log session output** ticked (#9750)."""
        return (
            self.driver.exists(CONTEXT_LOGGING)
            and self.driver.get_attribute(CONTEXT_LOGGING, "aria-checked") == "true"
        )

    def tab_is_marked_logging(self, tab_id: str) -> bool:
        """Whether the tab ``tab_id`` carries the logging mark."""
        return self.driver.exists(f"tab-logging-badge-{tab_id}")

    def dismiss_session_log_toasts(self) -> None:
        """Take down a previous attempt's start and saved toasts, if any are up.

        Runs the command palette's **Dismiss all notifications** (#9499), so a
        rerun reads only the toasts its own attempt raised.
        """
        if not (self.driver.exists(STARTED_TOAST) or self.driver.exists(SAVED_TOAST)):
            return
        mac = sys.platform == "darwin"
        self.driver.press_key(
            "p", SHORTCUT_FOCUS_TARGET, meta=mac, ctrl=not mac, shift=not mac
        )
        self.wait(lambda: self.driver.exists(PALETTE_INPUT), what="the command palette")
        self.driver.type(PALETTE_INPUT, "Dismiss all notifications")
        self.wait(
            lambda: self.driver.exists(PALETTE_DISMISS_ALL),
            what="the palette's Dismiss all notifications command",
        )
        self.driver.click(PALETTE_DISMISS_ALL)
        self.wait(
            lambda: not self.driver.exists(STARTED_TOAST)
            and not self.driver.exists(SAVED_TOAST),
            what="the previous attempt's session-log toasts to go",
        )

    def stop_logging_from_mark(self, tab_id: str) -> None:
        """Pick **Stop logging output** from the logging mark's menu on ``tab_id``.

        A click on the mark selects its tab and opens its menu (#9073); the
        menu row stops.
        """
        action = f"tab-logging-badge-{tab_id}-action"
        self.driver.click(f"tab-logging-badge-{tab_id}")
        self.wait(lambda: self.driver.exists(action), what="the logging mark's Stop row")
        self.driver.click(action)
