"""Session logging in the real app: start, the background-tab mark, stop (#8823).

The real-app half of #8816 / #8817. A local shell tab starts logging from the
terminal toolbar's "…" menu; the start toast names the transcript, a file in
the ``sessions`` folder beside the app log. With another tab shown, the logging
tab still carries its mark, and its context menu offers **Stop logging
output**. The mark's menu (#9073) stops the log, and the click on the mark
selects its tab: the mark goes, the saved toast names the same file, and the
file on disk holds what the shell printed.

Vitest pins the store, the chip, the mark and the toasts against a mocked
backend; only this suite proves the backend writes the transcript the UI names.

Nothing touches the user's files. The harness pins the app's config and log
folders (and so the transcripts) inside the suite's scratch config dir, and the
suite gives the app a scratch ``HOME`` / ``ZDOTDIR`` / ``XDG_*`` /
``HISTFILE`` that its shells inherit (see
:func:`~termihub_harness.ui.session_log.scratch_shell_env`).

The ``test_*`` functions outside the class are pure and run in the normal lane.
"""

from __future__ import annotations

import shutil
import tempfile
from pathlib import Path

import pytest

from termihub_harness import LayoutUi, SessionLogUi, SystemTest, TabsUi, TerminalUi
from termihub_harness.shell import ShellCommands
from termihub_harness.ui.session_log import (
    CONTEXT_LOGGING,
    CONTEXT_SESSION,
    TRANSCRIPT_DIR,
    new_transcript,
    scratch_shell_env,
    tab_logging_badge_testid,
    toast_names_transcript_problems,
    transcripts,
)

pytestmark = pytest.mark.category("terminal")

#: What the logged shell prints; typed split (``echo SESSIONLOG''…``), so only
#: the shell's output, never the echoed command line, holds it whole.
MARKER = "SESSIONLOG_MARK_8823"


# ── pure helpers (normal lane) ───────────────────────────────────────────────
def test_new_transcript_finds_the_one_added_file(tmp_path: Path):
    old, new = tmp_path / "a.log", tmp_path / "b.log"
    assert new_transcript({old}, {old, new}) == new
    assert new_transcript({old}, {old}) is None
    assert new_transcript(set(), {old, new}) is None


def test_transcripts_lists_only_logs_in_the_sessions_folder(tmp_path: Path):
    assert transcripts(tmp_path) == set()
    folder = tmp_path / TRANSCRIPT_DIR
    folder.mkdir()
    (folder / "zsh-20261225-101010.log").write_text("x", encoding="utf-8")
    (folder / "notes.txt").write_text("x", encoding="utf-8")
    (tmp_path / "termihub.log").write_text("x", encoding="utf-8")
    assert transcripts(tmp_path) == {folder / "zsh-20261225-101010.log"}


def test_toast_grade_wants_the_file_name_in_the_sessions_folder(tmp_path: Path):
    log = tmp_path / TRANSCRIPT_DIR / "zsh-20261225-101010.log"
    good = f"Logging this session to “{log.name}”{log}Reveal in Finder"
    assert toast_names_transcript_problems(good, log) == []
    assert toast_names_transcript_problems(None, log)
    assert toast_names_transcript_problems("Logging this session", log)
    elsewhere = tmp_path / "logs" / log.name
    assert toast_names_transcript_problems(good, elsewhere)


def test_tab_logging_badge_matches_the_app_testid():
    assert tab_logging_badge_testid("tab-7") == "tab-logging-badge-tab-7"


def test_scratch_shell_env_keeps_the_shell_inside_its_root(tmp_path: Path):
    env = scratch_shell_env(tmp_path, platform="darwin")
    for name in ("HOME", "ZDOTDIR", "HISTFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME"):
        assert Path(env[name]).is_relative_to(tmp_path), name
    assert (tmp_path / ".zshenv").is_file()
    assert Path(env["XDG_DATA_HOME"]).is_dir()
    assert env["SHELL_SESSION_HISTORY"] == "0"


def test_scratch_shell_env_adds_nothing_on_windows(tmp_path: Path):
    assert scratch_shell_env(tmp_path / "home", platform="win32") == {}
    assert not (tmp_path / "home").exists()


# ── live (integration) ───────────────────────────────────────────────────────
@pytest.mark.integration
class TestSessionLogging(SessionLogUi, LayoutUi, TerminalUi, TabsUi, SystemTest):
    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        root = Path(tempfile.mkdtemp(prefix="termihub-session-log-home-"))
        request.addfinalizer(lambda: shutil.rmtree(root, ignore_errors=True))
        return scratch_shell_env(root)

    def reset_before_rerun(self) -> None:
        self.reset_tabs()

    def _active_tab_id(self) -> str:
        tab_id = (self.active_tab() or {}).get("id")
        assert tab_id, "expected an active terminal tab"
        return tab_id

    def _open_second_terminal(self, first: str) -> str:
        self.open_new_terminal()
        self.wait(
            lambda: (self.active_tab() or {}).get("id") not in (None, first),
            what="the second terminal to become active",
        )
        self.wait(self._active_terminal_ready, what="the second terminal's prompt")
        return self._active_tab_id()

    def test_log_marks_the_background_tab_and_saves_the_transcript(self):
        self.reset_tabs()
        # A failed attempt's start and saved toasts may still be up: a rerun
        # reads only the ones naming its own transcript.
        self.dismiss_session_log_toasts()
        self.ensure_terminal()
        logged = self._active_tab_id()
        self.wait(self._active_terminal_ready, what="the first terminal's prompt")
        before = transcripts(self.app.log_dir)

        # Start from the "…" menu: the chip shows and the toast names the file.
        self.toggle_session_logging()
        started = self.wait(self.started_toast_text, what="the logging-started toast")
        self.wait(self.logging_chip_shown, what="the Stop logging chip")
        self.run_command(ShellCommands.for_host().echo_marker(MARKER))
        self.wait_for_output(MARKER, tab_id=logged)
        transcript = self.wait(
            lambda: new_transcript(before, transcripts(self.app.log_dir)),
            what=f"one new transcript in {self.app.log_dir / TRANSCRIPT_DIR}",
        )
        problems = [
            f"start: {p}" for p in toast_names_transcript_problems(started, transcript)
        ]

        # Another tab shown: the logging tab keeps its mark; the shown one logs nothing.
        shown = self._open_second_terminal(logged)
        self.wait(
            lambda: self.tab_is_marked_logging(logged),
            what="the logging mark on the background tab",
        )
        if self.tab_is_marked_logging(shown):
            problems.append(
                "the shown tab, which does not log, carries the logging mark"
            )
        if self.logging_chip_shown():
            problems.append("the Stop logging chip shows for a tab that does not log")

        # Its menu's Session ▸ shows Log session output ticked (#9750); close it,
        # then stop from the mark.
        self.driver.context_menu(f"tab-{logged}")
        self.wait(
            lambda: self.driver.exists(CONTEXT_SESSION),
            what="the tab's Session row",
        )
        self.driver.click(CONTEXT_SESSION)
        self.wait(
            self.context_menu_offers_stop_logging,
            what="Log session output ticked in the tab's context menu",
        )
        self.driver.close_menus()
        self.wait(
            lambda: not self.driver.exists(CONTEXT_LOGGING),
            what="the tab's context menu to close",
        )
        self.stop_logging_from_mark(logged)
        saved = self.wait(self.saved_toast_text, what="the session-log-saved toast")
        problems += [
            f"stop: {p}" for p in toast_names_transcript_problems(saved, transcript)
        ]
        self.wait(
            lambda: not self.tab_is_marked_logging(logged),
            what="the logging mark to go once logging stopped",
        )
        # A click on the mark selects its tab as it opens the menu (#9073).
        if (self.active_tab() or {}).get("id") != logged:
            problems.append("clicking the mark did not select the logging tab")

        text = transcript.read_text(encoding="utf-8", errors="replace")
        if MARKER not in text:
            problems.append(f"{transcript} does not hold {MARKER!r}: {text[-400:]!r}")
        assert not problems, problems
