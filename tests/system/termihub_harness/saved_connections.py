"""What the app stored: read ``connections.json`` from a config dir (#7325).

The store's projection region says what the running app *shows*. A test of a
change that must survive a restart (a star, a bulk edit, its Undo) has to grade
what is on disk instead, or a write that never left the window would pass.

The file is a tree: ``children`` holds ``folder`` and ``connection`` nodes, and
``agents`` the saved remote agents. A field that has its default is left out
(``favorite`` is absent, not ``false``), so the readers here return plain
Python values with that default filled in.

Pure (no app, only reading one file), so it is unit-tested in the normal lane
(``tests/test_favorites.py``, ``tests/test_bulk_edit.py``).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Iterator, Optional

#: The connection store in the app's config dir.
CONNECTIONS_FILE = "connections.json"


def load_store(config_dir: Path) -> Optional[dict[str, Any]]:
    """The decoded ``connections.json`` of ``config_dir``.

    ``None`` while the file is missing or half-written (the app replaces it
    atomically, but a poll can still catch the moment before the first save).
    """
    try:
        doc = json.loads((Path(config_dir) / CONNECTIONS_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) else None


def _walk(nodes: Any, path: tuple[str, ...]) -> Iterator[tuple[tuple[str, ...], dict[str, Any]]]:
    for node in nodes if isinstance(nodes, list) else ():
        if not isinstance(node, dict):
            continue
        if node.get("type") == "connection":
            yield path, node
        elif node.get("type") == "folder":
            yield from _walk(node.get("children"), (*path, str(node.get("name", ""))))


def stored_connections(doc: Any) -> list[dict[str, Any]]:
    """Every saved connection of a store document, in tree order.

    Each entry is the stored node plus ``folderPath`` (the names of the folders
    it sits in, outermost first), so two connections with one name in different
    folders can be told apart.
    """
    if not isinstance(doc, dict):
        return []
    return [{**node, "folderPath": list(path)} for path, node in _walk(doc.get("children"), ())]


def stored_connection(doc: Any, name: str) -> Optional[dict[str, Any]]:
    """The stored connection named ``name`` (the first in tree order), or ``None``."""
    return next((c for c in stored_connections(doc) if c.get("name") == name), None)


def stored_setting(node: Optional[dict[str, Any]], key: str) -> Any:
    """One setting of a stored connection's own config (``config.config.<key>``)."""
    config = (node or {}).get("config")
    inner = config.get("config") if isinstance(config, dict) else None
    return inner.get(key) if isinstance(inner, dict) else None


def stored_settings(doc: Any, names: list[str], key: str) -> dict[str, Any]:
    """``key`` of each named connection as stored; a missing connection reads ``None``."""
    return {name: stored_setting(stored_connection(doc, name), key) for name in names}


def is_starred(node: Optional[dict[str, Any]]) -> bool:
    """Whether a stored connection is a favorite (the key is absent when it is not)."""
    return bool(node) and node.get("favorite") is True


def starred_names(doc: Any) -> list[str]:
    """The names of the starred saved connections, in tree order."""
    return [str(c.get("name")) for c in stored_connections(doc) if is_starred(c)]


def favorite_key_problems(doc: Any) -> list[str]:
    """What is wrong with how the stars are stored (empty when nothing is).

    A star is ``"favorite": true``; an unstarred connection carries no key at
    all (#7230), so a file never grows a ``false`` per connection.
    """
    problems = []
    for connection in stored_connections(doc):
        if "favorite" in connection and connection["favorite"] is not True:
            problems.append(
                f"{connection.get('name')!r} stores favorite={connection['favorite']!r}; "
                "an unstarred connection carries no key"
            )
    return problems


def agent_favorites(doc: Any) -> dict[str, list[str]]:
    """Saved agent name -> the ids of its starred connections (``[]`` when none)."""
    agents = doc.get("agents") if isinstance(doc, dict) else None
    result: dict[str, list[str]] = {}
    for agent in agents if isinstance(agents, list) else ():
        if isinstance(agent, dict):
            starred = agent.get("favoriteConnections")
            result[str(agent.get("name"))] = list(starred) if isinstance(starred, list) else []
    return result


def renamed_export(doc: Any, suffix: str) -> dict[str, Any]:
    """A copy of an export in which every connection's name ends in ``suffix``.

    Importing an export into the profile it came from skips every connection
    (they already exist). Renamed, the same nodes import as new connections, so
    a round trip can be graded in one app: what the copies carry is what the
    export and the import kept.
    """

    def rename(nodes: Any) -> list[Any]:
        out = []
        for node in nodes if isinstance(nodes, list) else ():
            if isinstance(node, dict) and node.get("type") == "connection":
                node = {**node, "name": f"{node.get('name')}{suffix}"}
            elif isinstance(node, dict) and node.get("type") == "folder":
                node = {**node, "children": rename(node.get("children"))}
            out.append(node)
        return out

    if not isinstance(doc, dict):
        raise ValueError("an export is a JSON object")
    return {**doc, "children": rename(doc.get("children"))}


def offline_agent_favorite(
    doc: Any,
    *,
    agent_id: str,
    agent_name: str,
    host: str,
    port: int,
    definition_id: str,
    definition_name: str,
) -> dict[str, Any]:
    """A copy of a store document with one saved agent that has a starred connection.

    The agent is never reachable (``host``/``port`` is the caller's closed
    port), so this is the state after a restart with the agent offline: the
    Favorites group can only list the definition from the look kept with the
    saved agent (``favoriteConnectionDetails``, #7237).
    """
    if not isinstance(doc, dict):
        raise ValueError("a connection store is a JSON object")
    agent = {
        "id": agent_id,
        "name": agent_name,
        "config": {"host": host, "port": port, "username": "nobody", "authMethod": "agent"},
        "favoriteConnections": [definition_id],
        "favoriteConnectionDetails": {
            definition_id: {"name": definition_name, "sessionType": "shell"}
        },
    }
    agents = [a for a in doc.get("agents") or [] if not (isinstance(a, dict) and a.get("id") == agent_id)]
    return {**doc, "agents": [*agents, agent]}


def write_store(config_dir: Path, doc: dict[str, Any]) -> Path:
    """Replace ``connections.json`` in ``config_dir`` (only while the app is down)."""
    path = Path(config_dir) / CONNECTIONS_FILE
    tmp = path.with_name(f"{path.name}.harness.tmp")
    tmp.write_text(json.dumps(doc, indent=2), encoding="utf-8")
    tmp.replace(path)
    return path
