"""Product run, phase: local shells — zsh, bash, fish and PowerShell 7 (#5518).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). No Docker and no fixture server: every step opens a local
connection on this machine, in the run's scratch profile (``HOME``, ``XDG_*``,
``ZDOTDIR``, ``HISTFILE``), so no shell writes to the user's history or
dotfiles.

* ``terminal.local-shells.offered``: the new connection editor's shell list
  offers every shell installed at a path the app looks at (zsh, bash, sh, fish,
  nushell, pwsh), and none that is missing; the open list is captured too.
* ``terminal.local-shells.<shell>``: a local connection with that shell and
  Command Marks on opens a tab, and one probe line answers with the shell's own
  name, ``6*7`` worked out by the shell, its version and the scratch ``HOME``
  (:mod:`termihub_harness.product_run.local_shells`).
* ``terminal.local-shells.<shell>.marks``: ``false`` and ``true`` leave exit
  codes 1 and 0 and a failure and a success mark in the gutter.

A shell that is not installed is *not tested* with the paths that were looked
at. The ``test_grade_*`` functions grade fixed inputs without an app and run in
the normal lane.
"""

from __future__ import annotations

import sys
from typing import Any

import pytest

from termihub_harness import (
    ConnectionsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.local_shells import (
    OFFERABLE,
    SHELL_LISTBOX,
    SHELLS,
    installed_shells,
    is_executable_file,
    not_installed_reason,
    offered_problems,
    open_list_problems,
    parse_probe,
    probe_command,
    probe_problems,
    read_open_shell_list,
)

HOME = "/runs/r1/profile/TestProductRunLocalShells/home"
FAILURE_CLASS = "terminal-command-mark--failure"
SUCCESS_CLASS = "terminal-command-mark--success"


# ── app-free grade tests ──────────────────────────────────────────────────
def test_grade_installed_shells_take_the_first_known_path():
    present = {"/bin/zsh", "/usr/bin/bash", "/opt/homebrew/bin/fish"}
    assert installed_shells(present.__contains__) == {
        "zsh": "/bin/zsh",
        "bash": "/usr/bin/bash",
        "fish": "/opt/homebrew/bin/fish",
    }


def test_grade_the_whole_list_counts_shells_outside_the_run_order():
    # nushell and sh are not opened by the run, but offering them while they
    # are missing is still wrong (#6321).
    assert offered_problems(["zsh", "nushell"], ["zsh"]) == [
        "the editor offers nushell, which is not installed at any known path"
    ]
    assert offered_problems(["zsh"], ["zsh", "nushell"]) == [
        "nushell is installed but the editor does not offer it"
    ]


def test_grade_open_list_as_wide_as_the_field_with_paths_passes():
    text = "zsh (default)/bin/zshfish/opt/homebrew/bin/fishCustom..."
    installed = {"zsh": "/bin/zsh", "fish": "/opt/homebrew/bin/fish"}
    assert open_list_problems(420, 420, text, installed) == []


def test_grade_a_narrow_list_without_paths_fails():
    assert open_list_problems(420, 180, "zsh (default)fish", {"zsh": "/bin/zsh"}) == [
        "the shell list opens 180px wide under a 420px field",
        "the shell list does not show zsh's path /bin/zsh",
    ]


def test_grade_installed_shells_can_cover_every_offerable_shell():
    present = {"/bin/zsh", "/bin/sh", "/opt/homebrew/bin/nu"}
    assert installed_shells(present.__contains__, shells=OFFERABLE) == {
        "zsh": "/bin/zsh",
        "sh": "/bin/sh",
        "nushell": "/opt/homebrew/bin/nu",
    }
    # The run's own order stays the four shells it opens.
    assert "nushell" not in installed_shells(present.__contains__)


def test_grade_only_executable_files_count_as_installed(tmp_path):
    exe = tmp_path / "nu"
    exe.write_text("#!/bin/sh\n")
    exe.chmod(0o755)
    plain = tmp_path / "plain"
    plain.write_text("")
    plain.chmod(0o644)
    assert is_executable_file(str(exe))
    assert not is_executable_file(str(plain))
    assert not is_executable_file(str(tmp_path))
    assert not is_executable_file(str(tmp_path / "missing"))


class _FakeShellList:
    """A Select whose open list makes the page inert, like Radix (#6321)."""

    def __init__(self, escapes_to_close: int = 1):
        self.open = False
        self.calls: list[str] = []
        self.escapes_to_close = escapes_to_close
        self.escapes = 0

    def exists(self, test_id: str) -> bool:
        return test_id == SHELL_LISTBOX and self.open

    def click(self, test_id: str) -> None:
        self.calls.append(f"click {test_id}")
        if self.open:
            raise AssertionError(f"{test_id} clicked while the list is open")
        self.open = True

    def select_options(self, test_id: str) -> list[str]:
        self.calls.append("select_options")
        return ["zsh", "nushell", "custom"] if self.open else []

    def close_menus(self) -> list[str]:
        self.calls.append("close_menus")
        self.escapes += 1
        if self.escapes >= self.escapes_to_close:
            self.open = False
        return []


def _poll(predicate, *, what: str = "", timeout: int = 10):
    for _ in range(timeout):
        value = predicate()
        if value:
            return value
    raise AssertionError(f"timed out waiting for {what}")


def test_grade_the_open_list_is_opened_once_captured_read_and_closed():
    driver = _FakeShellList()
    shots: list[bool] = []
    offered = read_open_shell_list(driver, _poll, lambda: shots.append(driver.open))
    assert offered == ["zsh", "nushell", "custom"]
    assert shots == [True], "the capture shows the open list"
    assert driver.calls == ["click field-shell", "select_options", "close_menus"]
    assert not driver.open, "the list is closed before the next click"
    driver.click("connection-editor-cancel")  # the step's next click works


def test_grade_an_already_open_list_is_not_clicked_and_escape_is_retried():
    driver = _FakeShellList(escapes_to_close=2)
    driver.open = True
    read_open_shell_list(driver, _poll, lambda: None)
    assert "click field-shell" not in driver.calls
    assert driver.calls.count("close_menus") == 2
    assert not driver.open


def test_grade_a_missing_shell_names_where_it_was_looked_for():
    reason = not_installed_reason("pwsh")
    assert reason.startswith("pwsh is not installed here")
    assert "/usr/local/bin/pwsh" in reason


def test_grade_the_editor_offers_exactly_the_installed_shells():
    offered = ["zsh", "bash", "sh", "fish", "custom"]
    assert offered_problems(offered, ["zsh", "bash", "sh", "fish"]) == []
    assert offered_problems(["zsh"], ["zsh", "bash"]) == [
        "bash is installed but the editor does not offer it"
    ]
    assert offered_problems(["zsh", "pwsh"], ["zsh"]) == [
        "the editor offers pwsh, which is not installed at any known path"
    ]


@pytest.mark.parametrize("shell", SHELLS)
def test_grade_the_typed_probe_line_never_counts_as_an_answer(shell):
    command = probe_command(shell)
    assert command.startswith("echo ") and shell in command
    assert parse_probe(f"product-run ~ % {command}\n") is None


def test_grade_an_unknown_shell_has_no_probe():
    with pytest.raises(ValueError):
        probe_command("tcsh")


@pytest.mark.parametrize(
    "shell,version", [("zsh", "5.9"), ("bash", "5.2.37(1)-release"), ("fish", "3.7.1"),
                      ("pwsh", "7.4.6")]
)
def test_grade_an_answered_probe_passes(shell, version):
    text = (
        f"product-run ~ % {probe_command(shell)}\n"
        f"PR-SHELL {shell} 42 v={version} HOME={HOME}\n"
        "product-run ~ % \n"
    )
    probe = parse_probe(text)
    assert probe == {"shell": shell, "answer": "42", "version": version, "home": HOME}
    assert probe_problems(probe, shell, HOME) == []


def test_grade_the_last_answer_wins():
    text = f"PR-SHELL zsh 42 v=5.8 HOME={HOME}\nPR-SHELL zsh 42 v=5.9 HOME={HOME}\n"
    assert parse_probe(text)["version"] == "5.9"


def test_grade_no_answer_fails():
    assert probe_problems(None, "fish", HOME) == ["fish never printed the PR-SHELL line"]


def test_grade_the_default_shell_answering_instead_fails():
    """The tab opened the platform default shell, not the chosen one."""
    probe = parse_probe(f"PR-SHELL bash 42 v= HOME={HOME}\n")
    assert probe_problems(probe, "bash", HOME) == ["no bash version: another shell ran the line"]


def test_grade_the_users_own_home_fails():
    probe = parse_probe("PR-SHELL zsh 42 v=5.9 HOME=/Users/someone\n")
    assert probe_problems(probe, "zsh", HOME) == [
        f"HOME is /Users/someone, not the run's scratch home {HOME}"
    ]


def test_grade_wrong_shell_and_arithmetic_fail():
    probe = parse_probe(f"PR-SHELL sh 41 v=1 HOME={HOME}\n")
    assert probe_problems(probe, "zsh", HOME) == [
        "the line names 'sh', not 'zsh'",
        "zsh worked 6*7 out as 41, not 42",
    ]


# ── live phase ────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
@pytest.mark.skipif(sys.platform.startswith("win"), reason="the four shells' paths are POSIX")
class TestProductRunLocalShells(
    ProductRunUi, TerminalUi, TabsUi, SidebarUi, ConnectionsUi, SystemTest
):
    phase = "Local shells"
    request_timeout = 90.0

    offered: list[str] = []

    def _finished_exit_codes(self, tab_id: str) -> list[Any]:
        marks = self.driver.inspect_terminal(tab_id).get("commandMarks") or {"commands": []}
        return [c["exitCode"] for c in marks["commands"] if c["state"] == "finished"]

    def _has_mark(self, tab_id: str, cls: str) -> bool:
        decorations = self.driver.measure_terminal(tab_id)["decorations"]
        return any(cls in d["classes"] and d["height"] > 0 for d in decorations)

    def _send(self, tab_id: str, command: str) -> None:
        self.wait(
            lambda: self.driver.terminal_input(command, tab_id) is None,
            what=f"the shell to accept {command!r}",
        )

    def _text(self, tab_id: str) -> str:
        return self.driver.read_terminal(tab_id, join_full_width_rows=True)

    def _tail(self, tab_id: str, lines: int = 4) -> str:
        rows = self._text(tab_id).strip().splitlines()
        return " | ".join(r.rstrip() for r in rows[-lines:])

    def test_00_offered(self):
        installed = installed_shells(shells=OFFERABLE)
        with self.step(
            "terminal.local-shells.offered",
            "The new connection's shell list offers the shells installed on this machine",
            expect="the new connection editor with its Shell field; open, its list is as "
            "wide as the field and shows each shell's path muted under its name (#6327)",
            expect_testid="field-shell",
        ):
            self.close_all_tabs()
            self.switch_to_connections_sidebar()
            self.open_new_connection_editor()
            self.wait(lambda: self.driver.exists("field-shell"), what="the Shell field")
            self.shot()
            # One open of the list (#6321): captured, read, closed before Cancel.
            opened: dict[str, Any] = {}

            def capture() -> None:
                self.shot(label="open", expect=SHELL_LISTBOX)
                opened["trigger"] = self.driver.measure_element("field-shell")
                opened["list"] = self.driver.measure_element(SHELL_LISTBOX)

            offered = read_open_shell_list(self.driver, self.wait, capture)
            type(self).offered = offered
            self.evidence(f"offered: {', '.join(offered)}")
            self.evidence(
                "installed: "
                + (", ".join(f"{s} ({p})" for s, p in installed.items()) or "(none)")
            )
            self.driver.click(self.EDITOR_CANCEL)
            if self.driver.exists("unsaved-changes-just-close"):
                self.driver.click("unsaved-changes-just-close")
            problems = offered_problems(offered, installed)
            problems += open_list_problems(
                opened["trigger"]["rect"]["width"],
                opened["list"]["rect"]["width"],
                opened["list"].get("text") or "",
                installed,
            )
            assert not problems, problems

    @pytest.mark.parametrize("shell", SHELLS)
    def test_10_shell(self, shell: str):
        step_id = f"terminal.local-shells.{shell}"
        if shell not in installed_shells():
            self.not_tested(step_id, f"A {shell} tab runs {shell}", not_installed_reason(shell))
            self.not_tested(
                f"{step_id}.marks", f"{shell}: command marks", not_installed_reason(shell)
            )
            return
        name = unique_name(f"pr-shell-{shell}")
        tab_id = ""
        with self.step(
            step_id,
            f"A {shell} tab runs {shell} in the run's own home",
            expect=f"one {shell} tab whose last output line reads "
            f"'PR-SHELL {shell} 42 v=<version> HOME=<the run's scratch home>'",
        ):
            # Not require(offered): one shell the list gets wrong must not block the rest.
            if self.offered and shell not in self.offered:
                raise AssertionError(f"{shell} is installed but the editor does not offer it")
            self.close_all_tabs()
            self.switch_to_connections_sidebar()
            self.create_local_connection(name, shell=shell, command_marks=True, connect=True)
            tab_id = self.wait(lambda: self.find_tab(name), what=f"the {shell} tab")["id"]
            self.wait(
                lambda: (self.driver.inspect_terminal(tab_id).get("commandMarks") or {}).get(
                    "commands"
                ),
                timeout=60.0,
                what=f"{shell}'s first marked prompt",
            )
            self._send(tab_id, probe_command(shell))
            probe = self.wait(
                lambda: parse_probe(self._text(tab_id)), timeout=30.0,
                what=f"{shell}'s PR-SHELL answer",
            )
            self.evidence(f"answer: {probe}")
            self.evidence(f"terminal: {self._tail(tab_id)}")
            problems = probe_problems(probe, shell, self.profile_home)
            assert not problems, problems
        with self.step(
            f"{step_id}.marks",
            f"{shell}: false and true get a failure and a success mark",
            expect=f"the {shell} tab with a notched red mark by false and a solid green "
            "mark by true in the gutter",
        ):
            self.require(step_id)
            before = len(self._finished_exit_codes(tab_id))
            self._send(tab_id, "false")
            self.wait(
                lambda: len(self._finished_exit_codes(tab_id)) > before, what="false to finish"
            )
            self._send(tab_id, "true")
            self.wait(
                lambda: self._finished_exit_codes(tab_id)[-2:] == [1, 0],
                what="exit codes 1 (false) and 0 (true)",
            )
            self.evidence(f"finished exit codes: {self._finished_exit_codes(tab_id)}")
            self.wait(
                lambda: self._has_mark(tab_id, FAILURE_CLASS)
                and self._has_mark(tab_id, SUCCESS_CLASS),
                what="a failure and a success mark",
            )
        self.close_all_tabs()
