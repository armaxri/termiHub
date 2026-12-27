"""Docker sessions: initial command and command marks in a real app (#9521).

#9504 gave Docker connections an **Initial command** and **Command marks
(shell hook)**. Unit tests cover the parts (the exec output tap, the hook line
under real bash / zsh / sh / dash, the prompt probe, hook-first input); this
suite runs the whole app path against real containers:

- a bash container (the ``ssh-password`` compose fixture, Ubuntu, opened in
  Existing container mode with the Shell left on Auto) runs the initial command
  exactly once, typed after the shell's prompt;
- the same with command marks on: the hook line never shows in the terminal,
  OSC 133 marks arrive (the initial command and the next ones are recorded with
  their exit codes), and the initial command still runs once;
- an Auto-shell container without bash (``alpine:3``, New container mode, so
  the session runs busybox ``sh``): the hook types nothing visible, no marks
  are recorded, the initial command runs and the session works.

The connections are made in the editor (as a user does): a connection seeded
on disk with an initial command is held until it is confirmed (#6065).

Markers are split with ``''`` in what is typed, so only the shell's output,
not the echo of the typed line, contains them.
"""

from __future__ import annotations

from typing import Any, Optional

import pytest

from termihub_harness import (
    LIVE_CONNECT_REQUEST_TIMEOUT,
    ConnectionsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    dev_local,
    tool_preflight,
    unique_name,
)
from termihub_harness.container_images import ALPINE_3, pull_image
from termihub_harness.fixtures import (
    SSH_HOST,
    SSH_PASSWORD_PORT,
    SSH_PASSWORD_SERVICE,
    ComposeFixture,
    ContainerRuntimeUnavailable,
    container_runtime,
)

pytestmark = [pytest.mark.integration]

#: The skip label; ``skip-allowlist.d/9521-docker-session-containers.json``
#: admits it on the runners without a Linux container daemon.
SKIP_LABEL = "Docker session container fixtures unavailable"

#: The initial command as typed, and the line only its output contains.
INITIAL_COMMAND = "echo th-9521-''ran"
INITIAL_OUTPUT = "th-9521-ran"

#: Pieces of the typed hook line (``docker/hook.rs``) and of its done mark: none
#: may reach the screen.
HOOK_TEXT = ("BASH_VERSION", "ZSH_VERSION", "eval '", "termihub-setup-done", "6973")


@pytest.fixture(scope="module")
@tool_preflight.fixture_needs("docker")
def bash_container() -> str:
    """The name of a running bash container: the ``ssh-password`` fixture.

    Always the compose container, also on the lanes where the SSH suites use
    the native sshd: a Docker session needs a container.
    """
    try:
        ComposeFixture().ensure(SSH_PASSWORD_SERVICE, ports=[(SSH_HOST, SSH_PASSWORD_PORT)])
    except ContainerRuntimeUnavailable as exc:
        pytest.skip(f"{SKIP_LABEL}: {exc}")
    return f"{dev_local.compose_project()}-{SSH_PASSWORD_SERVICE}"


@pytest.fixture(scope="module")
@tool_preflight.fixture_needs("docker")
def alpine_image(bash_container: str) -> str:
    """``alpine:3``, pulled here so the app's connect never reaches a registry.

    Asks for ``bash_container`` first, so a host without a runtime skips with
    the same reason before any pull.
    """
    runtime = container_runtime()
    if runtime is None:
        pytest.skip(f"{SKIP_LABEL}: no container runtime available")
    error = pull_image(runtime, ALPINE_3)
    if error is not None:
        pytest.fail(error)
    return ALPINE_3


class TestDockerInitialCommand(TerminalUi, TabsUi, SidebarUi, ConnectionsUi, SystemTest):
    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    # ── helpers ───────────────────────────────────────────────────────────────
    def _open(self, purpose: str, **fields: Any) -> str:
        """Create and connect a Docker connection; return its tab id once the
        initial command's output is on screen."""
        self.close_all_tabs()
        name = unique_name(purpose)
        self.switch_to_connections_sidebar()
        self.create_docker_connection(name, initial_command=INITIAL_COMMAND, connect=True, **fields)
        tab = self.wait(lambda: self.find_tab(name), what=f"the {name!r} tab")
        self.wait_for_output(INITIAL_OUTPUT, tab_id=tab["id"])
        return tab["id"]

    def _send(self, tab_id: str, command: str) -> None:
        """Type ``command`` into the tab's shell (retries while it registers)."""
        self.wait(
            lambda: self.driver.terminal_input(command, tab_id) is None,
            what=f"the shell to accept {command!r}",
        )

    def _marks(self, tab_id: str) -> Optional[dict[str, Any]]:
        return self.driver.inspect_terminal(tab_id)["commandMarks"]

    def _finished_exit_codes(self, tab_id: str) -> list[Any]:
        marks = self._marks(tab_id) or {"commands": []}
        return [c["exitCode"] for c in marks["commands"] if c["state"] == "finished"]

    def _assert_ran_once_after_prompt(self, text: str) -> None:
        """The initial command ran once, typed at a prompt.

        Its output line shows once (a second run would print it again), and
        the line that echoes the typed command starts with the shell's prompt,
        so it was not typed ahead of the shell.
        """
        output_lines = [line for line in text.splitlines() if line.strip() == INITIAL_OUTPUT]
        assert len(output_lines) == 1, f"the initial command must run once:\n{text}"
        typed = [line for line in text.splitlines() if INITIAL_COMMAND in line]
        assert len(typed) == 1, f"the initial command must be typed once:\n{text}"
        prompt = typed[0].split(INITIAL_COMMAND, 1)[0].rstrip()
        assert prompt.endswith(("#", "$")), f"the command must follow a prompt: {typed[0]!r}"

    def _assert_no_hook_text(self, text: str) -> None:
        for piece in HOOK_TEXT:
            assert piece not in text, f"the shell hook leaked {piece!r} onto the screen:\n{text}"

    def _assert_session_works(self, tab_id: str) -> str:
        self._send(tab_id, "echo th-9521-''alive-$((6*7))")
        return self.wait_for_output("th-9521-alive-42", tab_id=tab_id)

    # ── tests ─────────────────────────────────────────────────────────────────
    def test_initial_command_runs_once_after_the_prompt(self, bash_container: str):
        tab_id = self._open("docker-initial", existing_container=bash_container)
        text = self._assert_session_works(tab_id)
        self._assert_ran_once_after_prompt(text)

    def test_command_marks_hide_the_hook_and_mark_commands(self, bash_container: str):
        tab_id = self._open("docker-marks", existing_container=bash_container, command_marks=True)
        # The initial command is typed only once the hook has run, so it is
        # itself a marked command.
        self.wait(
            lambda: 0 in self._finished_exit_codes(tab_id),
            what="the initial command to be recorded as a finished command",
        )
        before = self._finished_exit_codes(tab_id)
        self._send(tab_id, "false")
        self.wait(
            lambda: self._finished_exit_codes(tab_id) == [*before, 1],
            what="`false` to be recorded with exit code 1",
        )
        text = self._assert_session_works(tab_id)
        self._assert_no_hook_text(text)
        self._assert_ran_once_after_prompt(text)

    def test_hook_in_plain_sh_types_nothing_visible(self, alpine_image: str):
        tab_id = self._open("docker-sh", image=alpine_image, command_marks=True)
        text = self._assert_session_works(tab_id)
        self._assert_no_hook_text(text)
        self._assert_ran_once_after_prompt(text)
        marks = self._marks(tab_id)
        assert marks is not None, "the tab must have a command-mark tracker"
        assert marks["commands"] == [], "busybox sh gets no command marks"
