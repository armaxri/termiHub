"""The WSL and Docker shell **User** setting in the real app (#9528).

#9507 gave WSL (``wsl -u``) and Docker (``docker exec --user``) connections an
optional **User**: who the shell runs as. Unit tests cover the parts (the WSL
user check and its typed ``user_not_found`` error, the Docker engine-error
mapping, the schema, the failure hints); this suite proves they meet in the
running app:

* :class:`TestDockerShellUser`: a Docker connection to the ``ssh-password``
  compose fixture (Ubuntu, Existing container mode) with User ``testuser``
  opens a shell that runs as ``testuser`` (the image's default is root); one
  with a user the container lacks ends on "Couldn't start the shell" with a hint
  that names the user, and **Edit connection** opens the editor on User.
* :class:`TestWslShellUser`: a WSL connection with User ``root`` opens a root
  shell; one with a user the distribution lacks fails before the shell starts
  with the same heading and a hint naming the user and the distribution, and
  **Edit connection** focuses User. Windows only; it runs on the WSL live lane
  (``wsl-live.yml``), which installs the distributions and sets
  ``TERMIHUB_REQUIRE_WSL=1``, and the bulk lanes skip it with the reasons
  ``test_windows_shells.py`` uses.

A Docker user the container lacks can fail in two places (``docker/user.rs``):
the engine rejects it up front (the typed failure, on the connect screen) or
the exec starts and exits at once with 126 (the session-end strip's
start-failure path). Both read "Couldn't start the shell" and name the user,
so the test accepts either screen.

The connections are made in the editor, as a user does. The editor fill is
local to this file: a shared Docker helper is being added by another change.

The ``test_probe_*`` and ``test_failure_*`` functions check the probe line and
the failure-screen reading on fixed inputs, without an app, and run in the
normal lane.
"""

from __future__ import annotations

import os
import re
import sys
from typing import Optional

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
from termihub_harness.fixtures import (
    SSH_HOST,
    SSH_PASSWORD_PORT,
    SSH_PASSWORD_SERVICE,
    ComposeFixture,
    ContainerRuntimeUnavailable,
)
from termihub_harness.wsl import detect_wsl_distros

IS_WINDOWS = sys.platform.startswith("win")

#: The skip label for the Docker cases;
#: ``skip-allowlist.d/9528-docker-shell-user-container.json`` admits it on the
#: runners without a Linux container daemon.
DOCKER_SKIP_LABEL = "Docker shell user container fixture unavailable"

#: A user the ``ssh-password`` fixture has (``tests/docker/ssh-password``) and
#: the image's default user does not equal.
DOCKER_USER = "testuser"
#: A user neither the container nor a WSL distribution has.
MISSING_USER = "th-9528-nouser"

#: Typed into the shell: ``$((6*7))`` stays unexpanded in the echo of the typed
#: line, so only the shell's answer matches :data:`PROBE_LINE`.
PROBE = 'echo "TH-USER $((6*7)) $(id -un) $(id -u)"'
PROBE_LINE = re.compile(r"^TH-USER 42 (?P<name>\S+) (?P<uid>\d+)\s*$", re.M)

#: The heading both failure screens carry for a shell that never started.
SHELL_START_HEADING = "Couldn't start the shell"
#: The connect screen (a typed failure before the shell runs) and its Edit
#: connection button.
CONNECT_OVERLAY = "terminal-connection-overlay"
CONNECT_EDIT_BTN = "terminal-connection-edit-btn"
#: The session-end strip (a shell that exited at once) and its Edit connection
#: button.
END_STRIP = "terminal-disconnect-overlay"
END_EDIT_BTN = "terminal-disconnect-edit-btn"
#: The editor's User field (``field-<schemaKey>``).
USER_FIELD = "field-user"

#: The failure screens in the order they are read, each with its Edit button.
FAILURE_SCREENS = ((CONNECT_OVERLAY, CONNECT_EDIT_BTN), (END_STRIP, END_EDIT_BTN))


def probe_answer(text: str) -> Optional[tuple[str, int]]:
    """The user name and UID the probe printed, or ``None`` before it answers."""
    match = PROBE_LINE.search(text)
    return (match["name"], int(match["uid"])) if match else None


def failure_names_user(text: str, user: str) -> bool:
    """Whether a failure screen's text is the shell-start failure naming ``user``."""
    return SHELL_START_HEADING in text and user in text


# ── app-free tests of the probe and the failure reading ──────────────────────
def test_probe_matches_only_the_answer():
    assert probe_answer(PROBE) is None
    assert probe_answer(f"$ {PROBE}\r\n") is None
    assert probe_answer(f"$ {PROBE}\r\nTH-USER 42 testuser 1001\r\n$ ") == (
        "testuser",
        1001,
    )


def test_probe_reads_root():
    assert probe_answer("TH-USER 42 root 0\n") == ("root", 0)


def test_failure_needs_the_heading_and_the_user():
    hint = (
        f"{SHELL_START_HEADING}\nThe container has no user “{MISSING_USER}”. Fix the "
        "connection's User setting, or leave it blank for the image's default user."
    )
    assert failure_names_user(hint, MISSING_USER)
    assert not failure_names_user(
        hint.replace(SHELL_START_HEADING, "Connection failed"), MISSING_USER
    )
    assert not failure_names_user(
        f"{SHELL_START_HEADING}\nThe shell stopped.", MISSING_USER
    )


def test_failure_screens_pair_each_screen_with_its_edit_button():
    assert dict(FAILURE_SCREENS) == {
        CONNECT_OVERLAY: CONNECT_EDIT_BTN,
        END_STRIP: END_EDIT_BTN,
    }


# ── shared live steps ────────────────────────────────────────────────────────
class _ShellUserSteps(TerminalUi, TabsUi, SidebarUi, ConnectionsUi, SystemTest):
    """Probe a shell's user, and read a shell-start failure and its Edit."""

    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    def reset_before_rerun(self) -> None:
        self.dismiss_modals()
        self.close_all_tabs()

    def _tab_of(self, name: str) -> str:
        tab = self.wait(lambda: self.find_tab(name), what=f"the {name!r} tab")
        return tab["id"]

    def _probe(self, tab_id: str) -> tuple[str, int]:
        """Type the probe into the tab's shell; return the user it runs as."""
        self.wait(
            lambda: self.driver.terminal_input(PROBE, tab_id) is None,
            timeout=60.0,
            what="the shell to accept the probe line",
        )
        return self.wait(
            lambda: probe_answer(self.driver.read_terminal(tab_id)),
            timeout=60.0,
            what="the shell to print its user",
        )

    def _failure_screen(self, user: str) -> tuple[str, str]:
        """Wait for a shell-start failure naming ``user``; return its text and
        its Edit connection button."""

        def shown() -> Optional[tuple[str, str]]:
            for screen, edit in FAILURE_SCREENS:
                if not self.driver.exists(screen):
                    continue
                text = self.driver.get_text(screen) or ""
                if failure_names_user(text, user):
                    return text, edit
            return None

        return self.wait(
            shown,
            timeout=60.0,
            what=f"“{SHELL_START_HEADING}” naming the user {user!r}",
        )

    def _edit_focuses_user(self, edit_btn: str) -> None:
        """Click Edit connection; the editor opens with User focused."""
        self.wait(
            lambda: self.driver.exists(edit_btn), what="the Edit connection button"
        )
        self.driver.click(edit_btn)
        self.wait(
            lambda: self.driver.get_focused() == USER_FIELD,
            what="the editor to open with User focused",
        )
        assert self.driver.get_value(USER_FIELD) == MISSING_USER


# ── live: Docker ─────────────────────────────────────────────────────────────
@pytest.fixture(scope="module")
@tool_preflight.fixture_needs("docker")
def user_container() -> str:
    """The name of a running container with a ``testuser``: ``ssh-password``.

    Always the compose container, also on the lanes where the SSH suites use
    the native sshd: a Docker session needs a container.
    """
    try:
        ComposeFixture().ensure(
            SSH_PASSWORD_SERVICE, ports=[(SSH_HOST, SSH_PASSWORD_PORT)]
        )
    except ContainerRuntimeUnavailable as exc:
        pytest.skip(f"{DOCKER_SKIP_LABEL}: {exc}")
    return f"{dev_local.compose_project()}-{SSH_PASSWORD_SERVICE}"


@pytest.mark.integration
class TestDockerShellUser(_ShellUserSteps):
    """Docker connections with User set, against the ``ssh-password`` container."""

    def _connect_docker(self, purpose: str, container: str, user: str) -> str:
        """Make a Docker connection in the editor (Existing container, Shell on
        Auto, User ``user``), Save and connect; return the connection name."""
        self.close_all_tabs()
        self.switch_to_connections_sidebar()
        name = unique_name(purpose)
        self.open_new_connection_editor()
        self.select_connection_type("docker")
        self.wait(
            lambda: self.driver.exists("field-containerMode"),
            what="the Docker connection fields",
        )
        self.driver.type(self.EDITOR_NAME, name)
        self.driver.select("field-containerMode", "existing")
        self.wait(
            lambda: self.driver.exists("field-existingContainer"),
            what="the Existing container field",
        )
        self.driver.type("field-existingContainer", container)
        # User sits in the Docker options group; open it if it is collapsed.
        self.expand_form_group("docker")
        self.wait(lambda: self.driver.exists(USER_FIELD), what="the User field")
        self.driver.type(USER_FIELD, user)
        self._click_editor_save(True)
        self.require_connection(name)
        return name

    def test_existing_user_runs_the_shell_as_that_user(self, user_container: str):
        name = self._connect_docker("docker-user", user_container, DOCKER_USER)
        user, uid = self._probe(self._tab_of(name))
        assert user == DOCKER_USER, f"the shell runs as {user!r}, want {DOCKER_USER!r}"
        assert uid != 0, "the shell must not run as the image's default root user"
        self.close_all_tabs()

    def test_missing_user_fails_and_edit_focuses_user(self, user_container: str):
        name = self._connect_docker("docker-nouser", user_container, MISSING_USER)
        tab_id = self._tab_of(name)
        text, edit_btn = self._failure_screen(MISSING_USER)
        assert "User setting" in text, text
        assert tab_id in self.tab_ids(), "the tab stays open on the failure screen"
        self._edit_focuses_user(edit_btn)
        assert self.app.is_running()
        self.dismiss_modals()
        self.close_all_tabs()


# ── live: WSL (Windows, the WSL lane) ────────────────────────────────────────
#: Set by ``wsl-live.yml``: a missing distribution fails instead of skipping.
_REQUIRE_WSL = os.environ.get("TERMIHUB_REQUIRE_WSL") == "1"
_WSL_DISTROS = detect_wsl_distros() if IS_WINDOWS else []


def _wsl_gap() -> Optional[str]:
    """Why this host cannot open a WSL shell, or ``None`` when it can.

    The reasons ``test_windows_shells.py`` uses, which the skip allowlist
    admits on the bulk lanes.
    """
    if not IS_WINDOWS:
        return "Windows shells and WSL are a Windows-only feature"
    if not _WSL_DISTROS:
        return "no WSL2 distribution installed on this host"
    return None


_WSL_GAP = _wsl_gap()


@pytest.mark.integration
@pytest.mark.skipif(_WSL_GAP is not None and not _REQUIRE_WSL, reason=_WSL_GAP or "")
class TestWslShellUser(_ShellUserSteps):
    """WSL connections with User set, against the host's default distribution."""

    request_timeout = 90.0

    def setup_method(self) -> None:
        if _WSL_GAP is not None:
            pytest.fail(f"TERMIHUB_REQUIRE_WSL=1 but {_WSL_GAP}")
        # wsl.exe's default distribution (Debian on the WSL lane): it has `id`.
        self.distro = _WSL_DISTROS[0]

    def _connect_wsl(self, purpose: str, user: str) -> str:
        """Make a WSL connection in the editor with User ``user``, Save and
        connect; return the connection name."""
        self.close_all_tabs()
        self.switch_to_connections_sidebar()
        name = unique_name(purpose)
        self.open_wsl_editor()
        self.driver.type(self.EDITOR_NAME, name)
        self._select_when_available(
            "field-distribution",
            self.distro,
            what=f"the {self.distro!r} WSL distribution option to load",
        )
        self.wait(lambda: self.driver.exists(USER_FIELD), what="the User field")
        self.driver.type(USER_FIELD, user)
        self._click_editor_save(True)
        self.require_connection(name)
        return name

    def test_root_user_opens_a_root_shell(self):
        name = self._connect_wsl("wsl-root", "root")
        user, uid = self._probe(self._tab_of(name))
        assert (user, uid) == ("root", 0), f"the shell runs as {user!r} ({uid})"
        self.close_all_tabs()

    def test_missing_user_fails_before_spawn_and_edit_focuses_user(self):
        name = self._connect_wsl("wsl-nouser", MISSING_USER)
        tab_id = self._tab_of(name)
        text, edit_btn = self._failure_screen(MISSING_USER)
        # The typed failure: the connect screen, before any shell ran, naming
        # the distribution too.
        assert edit_btn == CONNECT_EDIT_BTN, (
            "a missing WSL user must fail before the shell starts"
        )
        assert self.distro in text, text
        assert tab_id in self.tab_ids(), "the tab stays open on the failure screen"
        self._edit_focuses_user(edit_btn)
        assert self.app.is_running()
        self.dismiss_modals()
        self.close_all_tabs()
