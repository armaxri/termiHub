"""Product run: favorites and offline agent favorites (#7325, audit U-04).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). Favorites (#7230) and agent favorites that stay listed
while their agent is offline (#7237) were in no step, so no UI review saw
them. Steps, each with a window capture:

* ``sidebar.favorites.star``: a connection starred from its row menu shows a
  filled star in the tree;
* ``sidebar.favorites.group``: the pinned group above the tree lists exactly
  the starred connections;
* ``sidebar.favorites.offline-agent``: after a restart, a connection starred
  on a remote agent is listed although the agent is not connected, and says so;
* ``sidebar.favorites.failed-open``: opening it while the agent cannot be
  reached says which agent did not connect, opens nothing and keeps the star.

No server is needed: the agent's address is a closed loopback port. The
``test_grade_*`` functions grade fixed values without an app (normal lane).
"""

from __future__ import annotations

import socket
from typing import ClassVar

import pytest

from termihub_harness import (
    ConnectionsUi,
    FavoritesUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    unique_name,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.december_features import (
    failed_open_problems,
    favorites_group_problems,
    offline_agent_row_problems,
)
from termihub_harness.saved_connections import (
    agent_favorites,
    load_store,
    offline_agent_favorite,
    write_store,
)
from termihub_harness.ui.favorites import (
    FAVORITES_GROUP,
    agent_favorite_key,
    favorite_agent_line_testid,
    favorite_connect_testid,
    favorite_item_testid,
)

SAVED_TOGGLE = "connection-list-group-toggle"
TOAST_REGION = "toast-region"
AGENT_ID = "product-run-offline-agent"
#: The name this run gives its unreachable agent.
AGENT_NAME = "Build box"
DEFINITION_ID = "product-run-def-1"
#: The name of the connection starred on that agent.
DEFINITION_NAME = "Deploy shell"
#: The state word an offline agent favorite carries (``connection.state.notConnected``).
NOT_CONNECTED = "Not connected"


# ── app-free grade tests ──────────────────────────────────────────────────
def _box(y: float) -> dict[str, float]:
    return {"x": 0.0, "y": y, "width": 240.0, "height": 22.0}


def test_grade_the_group_above_the_tree_with_the_starred_names_passes():
    assert favorites_group_problems(_box(40.0), _box(120.0), ["prod", "lab"], ["prod", "lab"]) == []


def test_grade_a_missing_or_misplaced_group_fails():
    assert favorites_group_problems(None, _box(120.0), [], ["prod"]) == [
        "nothing is pinned: the Favorites group is not shown"
    ]
    problems = favorites_group_problems(_box(300.0), _box(120.0), ["prod"], ["prod"])
    assert len(problems) == 1 and "not above the saved tree" in problems[0]


def test_grade_a_group_that_lists_the_wrong_rows_fails():
    problems = favorites_group_problems(_box(40.0), _box(120.0), ["prod", "old"], ["prod", "lab"])
    assert problems == ["starred but not listed: lab", "listed but not starred: old"]


def test_grade_an_offline_agent_row_names_the_agent_and_its_state():
    assert offline_agent_row_problems("On Build box · Not connected", "Build box", NOT_CONNECTED) == []
    problems = offline_agent_row_problems("On Build box", "Build box", NOT_CONNECTED)
    assert len(problems) == 1 and "not connected" in problems[0]
    assert any("which agent" in p for p in offline_agent_row_problems("", "Build box", NOT_CONNECTED))


def test_grade_a_failed_open_says_so_and_changes_nothing():
    toast = "Couldn't connect to “Build box”"
    assert failed_open_problems(toast, "Build box", row_listed=True, opened_tabs=0) == []
    problems = failed_open_problems("", "Build box", row_listed=False, opened_tabs=1)
    assert len(problems) == 3
    assert any("no notice" in p for p in problems)
    assert any("dropped" in p for p in problems)
    assert any("1 tab(s) opened" in p for p in problems)


# ── live grade ────────────────────────────────────────────────────────────
def _closed_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.mark.product_run
@pytest.mark.integration
class TestProductRunFavorites(
    ProductRunUi, FavoritesUi, TabsUi, SettingsUi, SidebarUi, ConnectionsUi, SystemTest
):
    phase = "Favorites"
    request_timeout = 90.0
    names: ClassVar[list[str]] = []

    def _toasts(self) -> str:
        return self.driver.get_text(TOAST_REGION) if self.driver.exists(TOAST_REGION) else ""

    def test_10_star_and_group(self):
        with self.step(
            "sidebar.favorites.star",
            "A connection starred from its row menu shows a filled star (#7230)",
            expect="the saved tree with one connection carrying a filled star, and the "
            "Favorites group above it",
            expect_testid=FAVORITES_GROUP,
        ):
            self.close_all_tabs()
            self.switch_to_connections_sidebar()
            names = [unique_name(f"pr-fav-{label}") for label in ("starred", "second", "plain")]
            for name in names:
                self.create_local_connection(name)
                self.require_stable_connection(name)
            type(self).names = names
            self.star_connection(names[0])
            self.evidence(f"starred {names[0]}; on disk: {self.starred_on_disk(names[0])}")
            assert self.tree_row_starred(names[0]), "the tree row's star is not filled"
            assert not self.tree_row_starred(names[2])
        with self.step(
            "sidebar.favorites.group",
            "The pinned Favorites group lists exactly the starred connections, above the tree",
            expect="a Favorites group with two rows at the top of the sidebar, the SAVED "
            "tree with three connections below it",
            expect_testid=FAVORITES_GROUP,
        ):
            self.require("sidebar.favorites.star")
            names = self.names
            self.star_connection(names[1])
            listed = [n for n in names if self.favorite_row_shown(n)]
            group = self.driver.measure_element(FAVORITES_GROUP)["rect"]
            tree = self.driver.measure_element(SAVED_TOGGLE)["rect"]
            self.evidence(f"listed: {listed}; group y={group['y']:.0f}, tree y={tree['y']:.0f}")
            problems = favorites_group_problems(group, tree, listed, names[:2])
            assert not problems, problems

    def test_20_offline_agent_favorite(self):
        key = agent_favorite_key(AGENT_ID, DEFINITION_ID)
        with self.step(
            "sidebar.favorites.offline-agent",
            "A connection starred on a remote agent stays listed while the agent is offline (#7237)",
            expect="the Favorites group with a muted 'Deploy shell' row reading "
            "'On Build box · Not connected'",
            expect_testid=favorite_item_testid(key),
        ):
            port = _closed_port()

            def seed() -> None:
                doc = load_store(self.config_dir) or {"version": "2", "children": [], "agents": []}
                write_store(
                    self.config_dir,
                    offline_agent_favorite(
                        doc, agent_id=AGENT_ID, agent_name=AGENT_NAME, host="127.0.0.1",
                        port=port, definition_id=DEFINITION_ID, definition_name=DEFINITION_NAME,
                    ),
                )

            self.restart_app(seed)
            self.enable_experimental_features()
            self.switch_to_connections_sidebar()
            self.wait(
                lambda: self.driver.exists(favorite_item_testid(key)),
                what="the offline agent's favorite",
            )
            line = self.driver.get_text(favorite_agent_line_testid(key))
            self.evidence(f"row: {self.driver.get_text(favorite_item_testid(key))!r}; line: {line!r}")
            problems = offline_agent_row_problems(line, AGENT_NAME, NOT_CONNECTED)
            assert not problems, problems
        with self.step(
            "sidebar.favorites.failed-open",
            "Opening an agent favorite whose agent cannot be reached says so and keeps the star",
            expect="a failure toast naming 'Build box' with Retry and the link Show agent; the "
            "favorite still listed, no new tab",
        ):
            self.require("sidebar.favorites.offline-agent")
            tabs_before = len(self.tab_ids())
            self.driver.click(favorite_connect_testid(key), force=True)
            toasts = self.wait(
                lambda: (lambda t: t if AGENT_NAME in t else None)(self._toasts()),
                timeout=60.0,
                what="the notice that the agent did not connect",
            )
            self.evidence(f"toasts: {toasts!r}")
            self.shot()
            problems = failed_open_problems(
                toasts,
                AGENT_NAME,
                row_listed=self.driver.exists(favorite_item_testid(key)),
                opened_tabs=len(self.tab_ids()) - tabs_before,
            )
            starred = agent_favorites(load_store(self.config_dir)).get(AGENT_NAME)
            if starred != [DEFINITION_ID]:
                problems.append(f"the star is no longer stored: {starred}")
            assert not problems, problems
