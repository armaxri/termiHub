"""A suite whose tests share one app instance — the common case.

Demonstrates the per-suite model: the app is launched once for the class, and
each test runs against that same instance in order (no relaunch between tests).
A different suite gets its own clean app.
"""

import pytest

from termihub_harness import ConnectionsUi, SidebarUi, SystemTest, TerminalUi
from termihub_harness.shell import ShellCommands

pytestmark = pytest.mark.integration


class TestTerminalBasics(TerminalUi, ConnectionsUi, SidebarUi, SystemTest):
    def test_echo_runs(self):
        self.ensure_terminal()
        self.delay4user(1, reason="terminal opened")  # no-op unless --delay4user
        # Split in the typed line, so only the echo's output matches (#6912).
        self.run_command(ShellCommands.for_host().echo_marker("basics-echo-marker"))
        self.wait_for_output("basics-echo-marker")
        self.delay4user(2, reason="echo output visible")

    def test_pwd_runs_in_the_same_instance(self):
        # No new app launch — reuses the instance from above. `pwd` and the
        # forward-slash assertion are POSIX, so this needs a POSIX shell: on
        # macOS/Linux `ensure_posix_terminal` keeps the existing default-shell
        # terminal (idempotent), while on Windows it opens Git Bash rather than the
        # PowerShell default, whose `pwd` prints backslash paths with no `/` (#2674).
        self.ensure_posix_terminal()
        self.run_command("pwd")
        assert "/" in self.wait_for_output("/")
        self.delay4user(2, reason="pwd output visible")

    def test_app_state_is_introspectable(self):
        state = self.driver.get_state()
        assert isinstance(state, dict)
