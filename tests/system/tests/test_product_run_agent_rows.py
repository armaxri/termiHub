"""Product run: agent rows give the name the width and name their next step (#5851).

The live grade is hand-triggered only (``scripts/internal/product-run.sh``;
deselected without ``--product-run``). The UI review of run
``20261123T215628Z`` saw agent names cut short by a text "Connect" button,
a description indented unlike connection descriptions,
a connected agent's four bare icons over "No sessions. Right-click to
create one.", the Remote agents section left collapsed after saving a
new agent, and a red error triangle with focus on Close for the
routine "agent not installed yet" first run.

The grade, against the run's native sshd:

1. a fresh agent with a long name and a description: the name shows in full,
   every action beside it is an icon, the description starts under the name;
2. with Remote agents collapsed, saving a new agent expands the section and
   shows the agent's row;
3. connecting an agent whose host has no agent yet: the dialog names the host,
   shows an info icon and Enter runs Set up agent; the row stays neutral
   ("Agent not installed", Set up agent), its reason line names the host and
   says it once, with one Set up agent and no empty line under it (#7262);
4. a connected agent with nothing saved (its auto-created "Default shell"
   deleted first): "+" and one "…" menu (New folder, Disconnect, Shutdown in
   it), and "No connections yet. New connection".

The ``test_grade_*`` functions grade fixed readings without an app and run in
the normal lane.
"""

from __future__ import annotations

import sys
from typing import Any

import pytest

from termihub_harness import (
    SSH_HOST,
    AgentUi,
    ConnectionsUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    unique_name,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.agent_deploy import AgentDeployUi, reap_agents_under
from termihub_harness.product_run.agent_rows import (
    ExpandedState,
    RowExpander,
    SavedListClearer,
    expand_agent_row,
    expanded_row_ready,
    expanded_row_wait_label,
    not_installed_empty_line_problems,
    connected_actions_problems,
    empty_state_problems,
    not_installed_once_problems,
    not_installed_steps_problems,
    not_installed_row_problems,
    read_agent_row,
    row_width_problems,
)
from termihub_harness.product_run.ssh_steps import SshPhaseUi

REMOTE_AGENTS_TOGGLE = "connection-list-remote-agents-toggle"
INSTALL_DIR = "agent-rows-agent"


# ── app-free grade tests ──────────────────────────────────────────────────
def _box(x: float, width: float, *, scroll: float | None = None, text: str = "") -> dict[str, Any]:
    return {
        "rect": {"x": x, "y": 4.0, "width": width, "height": 18.0},
        "scrollWidth": scroll if scroll is not None else width,
        "clientWidth": width,
        "text": text,
    }


def _button(label: str, text: str = "") -> dict[str, Any]:
    return {"label": label, "text": text, "visible": True}


NAME = "sys-pr-agent-5d5f-rows"


def _row(**over: Any) -> dict[str, Any]:
    r = {
        "name": _box(40.0, 150.0, text=NAME),
        "description": None,
        "buttons": [_button("Connect")],
        "dot_class": "status-dot status-dot--disabled",
        "dot_label": "Not connected",
        "empty_text": "Not connected.",
        "has_reconnect": False,
        "has_setup": False,
        "has_more": False,
    }
    r.update(over)
    return r


def test_grade_full_name_and_icon_actions_pass():
    assert row_width_problems(_row(), NAME) == []
    described = _row(description=_box(40.0, 120.0, text="Lab bench"))
    assert row_width_problems(described, NAME) == []


def test_grade_text_button_cutting_the_name_fails():
    # The failing shape: a worded "Connect" takes a third of the row, the name ellipsizes.
    old = _row(name=_box(40.0, 90.0, scroll=150.0, text=NAME),
               buttons=[_button("Connect", "Connect")])
    problems = row_width_problems(old, NAME)
    assert any("cut short" in p for p in problems)
    assert any("text buttons" in p for p in problems)


def test_grade_too_many_icons_and_misaligned_description_fail():
    # Four bare icons, and a description indented by a guess.
    crowded = _row(
        buttons=[_button(x) for x in ("New folder", "New connection", "Disconnect", "Shutdown")],
        description=_box(52.0, 120.0, text="Lab bench"),
    )
    problems = row_width_problems(crowded, NAME)
    assert any("4 buttons" in p for p in problems)
    assert any("description starts +12px" in p for p in problems)


def test_grade_empty_states():
    assert empty_state_problems("No connections yet. New connection", state="connected") == []
    old = empty_state_problems("No sessions. Right-click to create one.", state="connected")
    assert any("right-click" in p for p in old)
    assert any("'New connection' link" in p for p in old)
    ok = "The agent is not installed on build-01 yet. Set up agent"
    assert empty_state_problems(ok, state="not-installed", host="build-01") == []
    vague = empty_state_problems("Not installed. Set up agent", state="not-installed",
                                 host="build-01")
    assert any("name the host" in p for p in vague)
    assert empty_state_problems(None, state="disconnected") != []
    # #5980: one connect affordance, the row's action; no second link.
    assert empty_state_problems("Not connected.", state="disconnected") == []
    assert empty_state_problems("Not connected. Connect", state="disconnected") != []


def test_grade_not_installed_row():
    neutral = _row(dot_label="Agent not installed", has_setup=True)
    assert not_installed_row_problems(neutral) == []
    # The failing shape: red dot + Reconnect for an expected first run.
    red = _row(dot_class="status-dot status-dot--disconnected", dot_label="Connection failed",
               has_reconnect=True)
    problems = not_installed_row_problems(red)
    assert any("red" in p for p in problems)
    assert any("Reconnect" in p for p in problems)
    assert any("no 'Set up agent'" in p for p in problems)


def test_grade_not_installed_said_once():
    reason = "The termiHub agent is not installed on 127.0.0.1. Set up agent"
    once = _row(has_setup=True)
    once.update(reason_text=reason, empty_text=None, setup_controls=["setup_step"])
    assert not_installed_once_problems(once) == []
    # The #7262 shape: the empty line repeats it with a second Set up agent.
    twice = dict(once, empty_text="The agent is not installed on 127.0.0.1 yet. Set up agent",
                 setup_controls=["setup_step", "empty_setup"])
    problems = not_installed_once_problems(twice)
    assert any("Set up agent 2 times" in p for p in problems)
    assert any("'not installed' 2 times" in p for p in problems)
    silent = dict(once, reason_text=None)
    assert any("does not say" in p for p in not_installed_once_problems(silent))


class _FakeRows:
    """A driver over one agent row: its elements, the node's class, a toggle that toggles."""

    def __init__(self, agent_id: str, *, expanded: bool, shown: set[str]) -> None:
        self.agent_id = agent_id
        self.expanded = expanded
        self.shown = {f"{key}-{agent_id}" for key in shown}
        self.clicks: list[str] = []

    def exists(self, test_id: str) -> bool:
        return test_id in self.shown

    def get_attribute(self, test_id: str, name: str) -> str | None:
        if test_id != f"agent-node-{self.agent_id}" or name != "class":
            return None
        return "connection-list__group" + (
            " connection-list__group--expanded" if self.expanded else ""
        )

    def click(self, test_id: str) -> None:
        self.clicks.append(test_id)
        if test_id == f"agent-name-{self.agent_id}":
            self.expanded = not self.expanded


def test_expanded_not_installed_row_needs_no_empty_line():
    # #7262: the reason line says it once; no empty line renders in this state.
    row = _FakeRows("a1", expanded=True, shown={"agent-name", "agent-reason"})
    assert expanded_row_ready(row, "a1", state="not-installed")
    # Already expanded: a click on the toggle would collapse it again.
    expand_agent_row(row, "a1")
    assert row.clicks == []
    assert expanded_row_ready(row, "a1", state="not-installed")


def test_collapsed_not_installed_row_is_expanded_first():
    # The reason line also shows on a collapsed row: it is no sign of expansion.
    row = _FakeRows("a1", expanded=False, shown={"agent-name", "agent-reason"})
    assert not expanded_row_ready(row, "a1", state="not-installed")
    expand_agent_row(row, "a1")
    assert row.clicks == ["agent-name-a1"]
    assert expanded_row_ready(row, "a1", state="not-installed")
    # Without its reason line the row has nothing to grade yet.
    bare = _FakeRows("a1", expanded=True, shown={"agent-name"})
    assert not expanded_row_ready(bare, "a1", state="not-installed")


class _Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def test_row_expander_re_expands_a_row_that_came_back_collapsed():
    # #7310: the connect re-render collapsed the row after the first click.
    row = _FakeRows("a1", expanded=False, shown={"agent-name", "agent-empty"})
    clock = _Clock()
    ready = RowExpander(row, "a1", clock=clock)
    assert not ready()  # the first poll clicks the toggle
    assert ready()  # the next one sees the expanded row and its empty line
    assert row.clicks == ["agent-name-a1"]
    row.expanded = False  # the re-render
    clock.now = 0.5
    assert not ready()  # too soon after the last click: no second toggle yet
    assert row.clicks == ["agent-name-a1"]
    clock.now = 2.5
    assert not ready()  # the retry click
    assert ready()
    assert row.clicks == ["agent-name-a1", "agent-name-a1"]


def test_row_expander_never_collapses_an_expanded_row():
    waiting = _FakeRows("a1", expanded=True, shown={"agent-name"})
    clock = _Clock()
    ready = RowExpander(waiting, "a1", clock=clock)
    for step in range(5):
        clock.now = step * 3.0
        assert not ready()
    assert waiting.clicks == []


def test_expanded_row_in_other_states_still_waits_for_its_empty_line():
    waiting = _FakeRows("a1", expanded=True, shown={"agent-name"})
    assert not expanded_row_ready(waiting, "a1", state="empty")
    shown = _FakeRows("a1", expanded=True, shown={"agent-name", "agent-empty"})
    assert expanded_row_ready(shown, "a1", state="empty")
    assert expanded_row_wait_label("empty") == "the agent's empty line"
    assert expanded_row_wait_label("not-installed") == "the expanded row's reason line"


def test_grade_not_installed_shows_no_empty_line():
    reason = "The termiHub agent is not installed on 127.0.0.1. Set up agent"
    once = _row(has_setup=True)
    once.update(reason_text=reason, empty_text=None, setup_controls=["setup_step"])
    assert not_installed_empty_line_problems(once) == []
    # Any second line under the reason line is the #7262 shape, whatever it says.
    second = dict(once, empty_text="Not connected.")
    assert any("second line" in p for p in not_installed_empty_line_problems(second))


def test_grade_not_installed_steps():
    assert not_installed_steps_problems(has_error_step=False, setup_opens_wizard=True) == []
    # Before #6692: "Show error" on a first run, as if it had failed.
    problems = not_installed_steps_problems(has_error_step=True, setup_opens_wizard=False)
    assert any("Show error" in p for p in problems)
    assert any("setup wizard" in p for p in problems)


def test_grade_connected_actions():
    row = _row(buttons=[_button("New connection"), _button(f"More actions for {NAME}")])
    entries = ["New folder", "Refresh sessions", "DisconnectBackground sessions keep running.",
               "Shut down agent…"]
    assert connected_actions_problems(row, entries) == []
    four = _row(buttons=[_button(x) for x in
                         ("New folder", "New connection", "Disconnect", "Shut down")])
    problems = connected_actions_problems(four, [])
    assert any("no '…' menu" in p for p in problems)
    assert any("bare icons" in p for p in problems)
    assert any("lacks 'Disconnect'" in p for p in problems)


class _FakeSavedRows(_FakeRows):
    """A connected agent's row with saved connections a right-click menu deletes."""

    def __init__(self, agent_id: str, *, defs: list[str], loading: bool = False) -> None:
        super().__init__(agent_id, expanded=False, shown={"agent-name"})
        self.defs = list(defs)
        self.loading = loading
        self.menu_for: str | None = None
        self.confirming: str | None = None
        self.menus: list[str] = []

    def exists(self, test_id: str) -> bool:
        if test_id == f"agent-loading-{self.agent_id}":
            return self.expanded and self.loading
        if test_id.startswith("agent-definition-"):
            return self.expanded and test_id.removeprefix("agent-definition-") in self.defs
        if test_id == "context-agent-def-delete":
            return self.menu_for is not None
        if test_id == "confirm-delete-confirm":
            return self.confirming is not None
        if test_id == f"agent-empty-{self.agent_id}":
            return self.expanded and not self.loading and not self.defs
        # Not super().exists(test_id): the testid-drift scan would take a
        # method forwarding its argument to exists() for a testid builder.
        return test_id in self.shown

    def context_menu(self, test_id: str) -> None:
        self.menus.append(test_id)
        self.menu_for = test_id.removeprefix("agent-definition-")

    def click(self, test_id: str) -> None:
        if test_id == "context-agent-def-delete":
            self.confirming, self.menu_for = self.menu_for, None
        elif test_id == "confirm-delete-confirm":
            self.defs.remove(self.confirming)
            self.confirming = None
        self.clicks.append(test_id)
        if test_id == f"agent-name-{self.agent_id}":
            self.expanded = not self.expanded


def _poll(ready: Any, times: int = 20) -> bool:
    return any(ready() for _ in range(times))


def test_saved_list_clearer_deletes_the_agents_default_shell():
    # A fresh agent saves "Default shell" on its first start, so its row never
    # says "No connections yet" until that connection is gone.
    row = _FakeSavedRows("a1", defs=["conn-default"])
    clearer = SavedListClearer(row, "a1", lambda: list(row.defs))
    assert _poll(clearer)
    assert row.defs == []
    assert row.menus == ["agent-definition-conn-default"]
    assert clearer.deleted == ["conn-default"]
    assert row.exists("agent-empty-a1")


def test_saved_list_clearer_waits_for_the_list_to_load():
    row = _FakeSavedRows("a1", defs=[], loading=True)
    clearer = SavedListClearer(row, "a1", lambda: list(row.defs))
    assert not _poll(clearer, 5)  # loading: neither empty nor anything to delete
    row.loading, row.defs = False, ["conn-default"]
    assert _poll(clearer)
    assert clearer.deleted == ["conn-default"]


def test_saved_list_clearer_ignores_definitions_not_on_screen():
    # The store can still hold an id whose row already went away.
    row = _FakeSavedRows("a1", defs=[])
    clearer = SavedListClearer(row, "a1", lambda: ["conn-gone"])
    assert _poll(clearer)
    assert row.menus == [] and clearer.deleted == []


# ── live grade ────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
@pytest.mark.skipif(sys.platform.startswith("win"), reason="the run's sshd is POSIX-only")
class TestProductRunAgentRows(
    ProductRunUi,
    AgentDeployUi,
    SshPhaseUi,
    AgentUi,
    SettingsUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    PasswordPromptUi,
    SystemTest,
):
    phase = "Agent rows"
    request_timeout = 90.0

    tag = unique_name("ar").split("-")[-1]
    state: dict[str, Any] = {}

    @pytest.fixture
    def _reap_agent(self, request):
        native = self.hosts.native
        if native is not None and native.session_home:
            request.config.add_cleanup(
                lambda: reap_agents_under(native.session_home / INSTALL_DIR)
            )
        yield

    def _create(self, name: str, **kw: Any) -> dict[str, Any]:
        native = self.need_native()
        return self.create_remote_agent(
            name, host=SSH_HOST, port=native.target.port,
            username=native.target.username, auth_method="key",
            key_path=str(native.client_key), **kw,
        )

    def _expand(self, agent_id: str, *, state: ExpandedState = "empty") -> None:
        """Expand the (content-free) agent until it shows what ``state`` puts under it.

        Its empty line; for a not-installed agent its reason line, which has
        no empty line under it (#7262).
        """
        # Re-expands a row a connect re-render collapsed again (#7310).
        self.wait(RowExpander(self.driver, agent_id, state=state),
                  what=expanded_row_wait_label(state))

    def test_10_name_gets_the_width(self):
        with self.step(
            "agent-rows.name-width",
            "A fresh agent's long name shows in full; Connect is an icon; the description "
            "starts under the name (#5851)",
            expect="#5851: Remote agents: the 'sys-pr-agent-…-long-name' row shows the whole "
            "name, a grey dot and a play icon at the end; 'Lab bench' muted directly under "
            "the name's first letter",
        ):
            name = f"sys-pr-agent-{self.tag}-long-name"
            agent = self._create(name, description="Lab bench")
            self.state["fresh"] = agent["id"]
            self.wait(lambda: self.driver.exists(f"agent-name-{agent['id']}"), what="the row")
            row = read_agent_row(self.driver, agent["id"])
            self.evidence(f"name {row['name']}, description {row['description']}, "
                          f"buttons {row['buttons']}")
            self.shot(label=None)
            problems = row_width_problems(row, name)
            assert not problems, "; ".join(problems)

    def test_20_save_reveals_the_agent(self):
        with self.step(
            "agent-rows.reveal",
            "Saving a new agent expands a collapsed Remote agents and shows its row "
            "(#5851)",
            expect="#5851: Remote agents expanded right after Save, the new 'Reveal agent …' "
            "row visible in the sidebar",
        ):
            self.open_agents_sidebar()
            if self.driver.get_attribute(REMOTE_AGENTS_TOGGLE, "aria-expanded") == "true":
                self.driver.click(REMOTE_AGENTS_TOGGLE)
            self.wait(
                lambda: self.driver.get_attribute(REMOTE_AGENTS_TOGGLE, "aria-expanded")
                == "false",
                what="Remote agents to collapse",
            )
            agent = self._create(f"Reveal agent {self.tag}")
            node = f"agent-node-{agent['id']}"
            shown = self.wait(
                lambda: self.driver.exists(node)
                and self.driver.measure_element(node)["rect"]["height"] > 0,
                timeout=10.0, what="the new agent's row",
            )
            expanded = self.driver.get_attribute(REMOTE_AGENTS_TOGGLE, "aria-expanded")
            self.evidence(f"Remote agents aria-expanded={expanded!r}; row shown {bool(shown)}")
            self.shot(label=None)
            assert expanded == "true", "Remote agents stayed collapsed after saving an agent"

    def _close_dialogs(self) -> None:
        """Close the setup wizard and the connection-error dialog, if open."""
        if self.driver.exists(self.SETUP_CANCEL):
            self.cancel_agent_setup()
        self.dismiss_connection_error_if_present()
        self.dismiss_modals(self.SETUP_CANCEL, self.ERROR_TITLE)

    def test_30_not_installed_is_a_next_step(self):
        with self.step(
            "agent-rows.not-installed",
            "An agent whose host has no agent yet: a neutral row whose one next step is Set "
            "up agent, no Show error and no dialog opened by itself (#5851,"
            "#6184, #6692, #7262)",
            expect="#5851/#6692: the row with a grey dot and 'The termiHub agent is not "
            "installed on 127.0.0.1.' over Set up agent (no Show error), said once with one Set "
            "up agent (#7262); Set up agent opens the setup wizard",
        ):
            native = self.need_native()
            name = f"Missing agent {self.tag}"
            agent = self._create(name)
            # A path with no agent behind it, whatever an earlier phase installed.
            missing = native.session_home / "agent-rows-missing" / "termihub-agent"
            self.set_agent_path(agent["id"], str(missing))
            self.connect_agent(name)
            reason = self.wait_connect_failure(name)
            # #6184: the row says it; no dialog opens by itself.
            auto_opened = self.connection_error_present()
            has_error_step = self.has_failure_step(name, "details")
            try:
                self.click_failure_step(name, "setup")
                try:
                    opened = bool(self.wait(lambda: self.driver.exists(self.SETUP_CANCEL),
                                            timeout=10.0, what="the setup wizard"))
                except AssertionError:
                    opened = False  # graded below, with the dialog closed first
                if opened:
                    self.shot(label="wizard")
                self.evidence(f"reason {reason!r}; Show error offered: {has_error_step}; "
                              f"Set up agent opened the wizard: {opened}")
            finally:
                # Whatever happened above, leave no dialog over the next step's
                # sidebar (#6691: an error dialog left open blocked agent-rows.connected).
                self._close_dialogs()
            problems = not_installed_steps_problems(has_error_step=has_error_step,
                                                    setup_opens_wizard=opened)
            if auto_opened:
                problems.append("the error dialog opened by itself after the connect (#6184)")

            self._expand(agent["id"], state="not-installed")
            row = read_agent_row(self.driver, agent["id"])
            self.evidence(f"row dot {row['dot_class']!r} {row['dot_label']!r}; "
                          f"reason {row['reason_text']!r}; empty {row['empty_text']!r}; "
                          f"Set up agent controls {row['setup_controls']}")
            self.shot(label="row")
            problems += not_installed_row_problems(row)
            # #7262: the reason line says it once, naming the host; no second
            # "not installed … yet" line with its own Set up agent under it.
            problems += not_installed_once_problems(row)
            problems += not_installed_empty_line_problems(row)
            if SSH_HOST not in (row["reason_text"] or ""):
                problems.append(f"the reason line does not name the host {SSH_HOST!r}")
            assert not problems, "; ".join(problems)

    def test_40_connected_agent_actions(self, _reap_agent):
        with self.step(
            "agent-rows.connected",
            "A connected agent shows '+' and one '…' menu; with nothing saved, 'No "
            "connections yet. New connection' (#5851)",
            expect="#5851: the connected 'Rows connected …' row, pointed at, with a green dot, "
            "'+' and '…' at the end of the name line (the '+' shows on hover, #8042); under "
            "it 'No connections yet. New connection' as a link; the open '…' menu lists New folder, Refresh sessions, Running sessions, "
            "Disconnect, Shut down agent…",
        ):
            self._close_dialogs()
            agent = self.deploy_and_connect_agent(f"Rows connected {self.tag}",
                                                  install_dir=INSTALL_DIR)
            agent_id = agent["id"]
            # A new agent saves "Default shell" on its first start; delete it
            # so the row has nothing saved and says so (#7453).
            clearer = SavedListClearer(
                self.driver, agent_id,
                lambda: [d["id"] for d in self.agent_definitions(agent_id) if d.get("id")],
            )
            self.wait(clearer, what="the agent's empty line after deleting its saved connections")
            self.evidence(f"deleted the agent's saved connections {clearer.deleted}")
            # The "+" shows on hover and focus through the shared row-action
            # reveal (#8042), so read the row pointed at, as a user finds it.
            with self.hovered(f"agent-header-{agent_id}"):
                row = read_agent_row(self.driver, agent_id)
                self.evidence(f"buttons {row['buttons']}; empty {row['empty_text']!r}")
                self.shot(label="row")
            self.driver.click(f"agent-more-{agent_id}")
            menu = f"agent-more-menu-{agent_id}"
            self.wait(lambda: self.driver.exists(menu), what="the '…' menu")
            entries = [i["text"] for i in self.driver.measure_element(menu, "text")["items"]
                       if i.get("visible", True)]
            self.evidence(f"'…' menu: {entries}")
            self.shot(label="menu")
            self.driver.press_key("Escape")
            problems = connected_actions_problems(row, entries)
            problems += empty_state_problems(row["empty_text"], state="connected")
            problems += row_width_problems(row, agent["name"])
            try:
                self.disconnect_agent(agent["name"])
            except Exception:  # noqa: BLE001 - best-effort tidy-up; the reaper stops the agent
                pass
            assert not problems, "; ".join(problems)
