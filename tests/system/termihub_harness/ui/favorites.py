"""Favorites helpers: star a connection and read the pinned group (#7325).

The Favorites group (``FavoritesGroup.tsx``, #7230) sits at the top of the
connection sidebar while something is starred. A row's testid carries the
entry's key: ``saved:<connection id>`` for a saved connection and
``agent:<agent id>:<definition id>`` for a connection saved on a remote agent
(listed even while the agent is offline, #7237).
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Optional

from ..saved_connections import is_starred, load_store, stored_connection
from .base import HarnessMixin
from .lookups import connection_item_testid, find_connection

#: The pinned group; mounted only while something is starred.
FAVORITES_GROUP = "favorites-group"
#: "Add to favorites" / "Remove from favorites" in a connection's row menu.
CTX_FAVORITE = "context-connection-favorite"
#: The same entry in the row menu of a connection saved on an agent.
CTX_AGENT_FAVORITE = "context-agent-def-favorite"


def saved_favorite_key(connection_id: str) -> str:
    """The Favorites entry key of a saved connection."""
    return f"saved:{connection_id}"


def agent_favorite_key(agent_id: str, definition_id: str) -> str:
    """The Favorites entry key of a connection saved on a remote agent."""
    return f"agent:{agent_id}:{definition_id}"


def favorite_item_testid(key: str) -> str:
    """The Favorites row of the entry ``key``."""
    return f"favorite-item-{key}"


def favorite_connect_testid(key: str) -> str:
    """The Connect button beside a Favorites row."""
    return f"favorite-connect-{key}"


def favorite_unstar_testid(key: str) -> str:
    """The filled star beside a Favorites row (removes it from the group)."""
    return f"favorite-unstar-{key}"


def favorite_agent_line_testid(key: str) -> str:
    """The "On <agent>" line under an agent favorite's name."""
    return f"favorite-agent-{key}"


class FavoritesUi(HarnessMixin):
    """Star and unstar saved connections; read the Favorites group and the disk."""

    if TYPE_CHECKING:  # borrowed from ConnectionsUi, with which suites combine this
        def connection_context_action(self, name: str, action_test_id: str) -> None: ...

        # supplied by SystemTest
        @property
        def config_dir(self) -> Path: ...

    def favorite_row_shown(self, name: str) -> bool:
        """Whether the Favorites group lists the saved connection ``name``."""
        conn = find_connection(self.driver, name)
        return conn is not None and self.driver.exists(
            favorite_item_testid(saved_favorite_key(conn["id"]))
        )

    def starred_on_disk(self, name: str) -> Optional[bool]:
        """Whether ``name`` is stored as a favorite; ``None`` while it is not stored."""
        node = stored_connection(load_store(self.config_dir), name)
        return None if node is None else is_starred(node)

    def _wait_star(self, name: str, starred: bool) -> None:
        word = "starred" if starred else "unstarred"
        self.wait(
            lambda: self.favorite_row_shown(name) is starred,
            what=f"the Favorites group to {'list' if starred else 'drop'} {name!r}",
        )
        self.wait(
            lambda: self.starred_on_disk(name) is starred,
            what=f"{name!r} to be stored as {word}",
        )

    def star_connection(self, name: str) -> None:
        """Star ``name`` from its row menu; wait for the group and the disk."""
        assert not self.favorite_row_shown(name), f"{name!r} is already a favorite"
        self.connection_context_action(name, CTX_FAVORITE)
        self._wait_star(name, True)

    def unstar_favorite(self, name: str) -> None:
        """Remove ``name`` from the Favorites group with the star beside its row."""
        conn = self.wait(lambda: find_connection(self.driver, name), what=f"connection {name!r}")
        star = favorite_unstar_testid(saved_favorite_key(conn["id"]))
        self.wait(lambda: self.driver.exists(star), what=f"the star beside {name!r}")
        self.driver.click(star, force=True)
        self._wait_star(name, False)

    def tree_row_starred(self, name: str) -> bool:
        """Whether ``name``'s row in the tree shows a filled star."""
        conn = find_connection(self.driver, name)
        if conn is None or not self.driver.exists(connection_item_testid(conn["id"])):
            return False
        star = f"connection-favorite-{conn['id']}"
        return self.driver.exists(star) and self.driver.get_attribute(star, "data-starred") == "true"
