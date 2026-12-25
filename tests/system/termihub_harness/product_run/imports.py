"""Fixtures and grades for the product run's import phase (#5518), without an app.

Settings ▸ Import & migration holds the one-time imports. The phase drives each
importer against fixtures this module writes. Every host is invented under the
reserved ``example.test`` domain, and nothing is read from the user's own
files:

* ``~/.ssh/config``: :data:`SSH_CONFIG` goes into the run's scratch ``HOME``
  (:func:`write_ssh_config` refuses the account's real home). The import dialog
  must list the concrete aliases and none of the wildcard blocks
  (:data:`SSH_HOSTS`, :func:`ssh_row_problems`).
* CSV inventory: :data:`INVENTORY_CSV`. One of its hosts is already in the target
  folder, so onboarding adds two and says it skipped one
  (:func:`fleet_skip_problems`).
* termiHub connections JSON: :func:`connections_export` builds an export file.
  Importing the second file after the first adds one connection and skips the
  two that already exist (:func:`expected_json_summary`, the twin of
  ``importSummary`` in ``app/src/components/ExportImport/ImportDialog.tsx`` for
  files that hold only connections).
* MobaXterm: the committed synthetic fixture ``tests/fixtures/mobaxterm/``. The
  row expectations are those of ``tests/test_mobaxterm_import.py``.

:func:`hidden_rows` grades the imported connections in the sidebar.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Iterable, Mapping, Optional

#: The OpenSSH client config the run's scratch home gets.
SSH_CONFIG = """\
# termiHub product run fixture (#5518): invented hosts, nothing here is real.
Host pr-bastion
    HostName bastion.example.test
    User jump
    Port 2201

Host pr-web
    HostName web.example.test
    User deploy
    IdentityFile ~/.ssh/pr_web_ed25519

Host pr-db
    HostName db.example.test
    User dba
    Port 2222
    ProxyJump pr-bastion

# Pattern blocks only set options: they are never offered as hosts.
Host *.example.test
    ServerAliveInterval 30

Host *
    AddKeysToAgent yes
"""

#: alias -> (target line the dialog shows, jump host or None).
SSH_HOSTS: dict[str, tuple[str, Optional[str]]] = {
    "pr-bastion": ("jump@bastion.example.test:2201", None),
    "pr-web": ("deploy@web.example.test", None),
    "pr-db": ("dba@db.example.test:2222", "bastion.example.test"),
}

#: The CSV inventory: web.example.test is already in the target folder.
INVENTORY_CSV = """\
host,label,port,user
web.example.test,pr-web-again,,
db1.example.test,pr-db1,,
db2.example.test,pr-db2,2202,ops
"""
#: label -> (host, port or None, user or None) of the rows onboarding adds.
INVENTORY_ADDED: dict[str, tuple[str, Optional[int], Optional[str]]] = {
    "pr-db1": ("db1.example.test", None, None),
    "pr-db2": ("db2.example.test", 2202, "ops"),
}
INVENTORY_SKIPPED = ("pr-web-again",)

#: The folder the JSON exports put their connections in.
JSON_FOLDER = "PR JSON import"
JSON_FIRST = ("pr-json-a", "pr-json-b")
JSON_SECOND = ("pr-json-a", "pr-json-b", "pr-json-c")


def write_ssh_config(home: Path, *, real_home: Optional[Path] = None) -> Path:
    """Write :data:`SSH_CONFIG` to ``home/.ssh/config``; never into the real home."""
    real = Path(real_home if real_home is not None else os.path.expanduser("~"))
    if os.path.realpath(home) == os.path.realpath(real):
        raise ValueError(f"refusing to write an ssh config into the real home {real}")
    path = Path(home) / ".ssh" / "config"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.parent.chmod(0o700)
    path.write_text(SSH_CONFIG, encoding="utf-8")
    path.chmod(0o600)
    return path


def ssh_row_problems(rows: Mapping[str, Optional[str]], select_line: str) -> list[str]:
    """The dialog's host rows (alias -> row text, ``None`` when missing) and its
    "N of M hosts selected" line as the dialog opens: every host selected (#6698)."""
    problems = []
    for alias, (target, via) in SSH_HOSTS.items():
        text = rows.get(alias)
        if text is None:
            problems.append(f"{alias} is not listed")
            continue
        if target not in text:
            problems.append(f"{alias} does not show {target!r}: {text!r}")
        if via and f"via {via}" not in text:
            problems.append(f"{alias} does not say it goes via {via}: {text!r}")
        if not via and "via" in text:
            problems.append(f"{alias} names a jump host it has none of: {text!r}")
    extra = sorted(a for a, t in rows.items() if a not in SSH_HOSTS and t is not None)
    if extra:
        problems.append(f"pattern blocks offered as hosts: {extra}")
    want = f"{len(SSH_HOSTS)} of {len(SSH_HOSTS)} hosts selected"
    if want not in select_line:
        problems.append(f"the selection line reads {select_line!r}, not {want!r}")
    return problems


def ssh_import_problems(conn: Optional[dict[str, Any]], alias: str) -> list[str]:
    """One imported ``~/.ssh/config`` connection's saved settings."""
    if conn is None:
        return [f"{alias} was not imported"]
    config = (conn.get("config") or {}).get("config") or {}
    target, via = SSH_HOSTS[alias]
    user_host, _, port = target.rpartition(":") if target.count(":") else (target, "", "22")
    user, _, host = user_host.partition("@")
    problems = []
    if (conn.get("config") or {}).get("type") != "ssh":
        problems.append(f"{alias} is not an SSH connection")
    got = (config.get("username"), config.get("host"), int(config.get("port") or 0))
    if got != (user, host, int(port)):
        problems.append(f"{alias} saved as {got}, not {(user, host, int(port))}")
    hops = [h.get("host") for h in config.get("proxyJump") or [] if isinstance(h, dict)]
    if via and hops != [via]:
        problems.append(f"{alias} jumps via {hops}, not [{via!r}]")
    if not via and hops:
        problems.append(f"{alias} got jump hosts it has none of: {hops}")
    return problems


def fleet_skip_problems(toasts: str) -> list[str]:
    """The onboarding toast says which hosts it left out."""
    n = len(INVENTORY_SKIPPED)
    want = f"Skipped {n} host{'' if n == 1 else 's'} already present in this folder."
    return [] if want in (toasts or "") else [f"no {want!r} notice; toasts: {toasts!r}"]


def connections_export(folder: str, names: Iterable[str]) -> dict[str, Any]:
    """A termiHub connections export: ``names`` as SSH connections in ``folder``."""
    children = [
        {
            "type": "connection",
            "name": name,
            "config": {
                "type": "ssh",
                "config": {
                    "host": f"{name}.example.test",
                    "port": 22,
                    "username": "pr",
                    "authMethod": "password",
                },
            },
        }
        for name in names
    ]
    return {
        "version": "2",
        "children": [{"type": "folder", "name": folder, "isExpanded": True, "children": children}],
        "agents": [],
    }


def write_export(path: Path, folder: str, names: Iterable[str]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(connections_export(folder, names), indent=2), encoding="utf-8")
    return path


def _plural(count: int, noun: str) -> str:
    return f"{count} {noun}{'' if count == 1 else 's'}"


def expected_preview(connections: int, folders: int) -> str:
    """The dialog's preview line for a file without agents."""
    text = f"Found {_plural(connections, 'connection')}"
    return text + (f", {_plural(folders, 'folder')}" if folders else "")


def expected_json_summary(imported: int, skipped: int, destination: str = "") -> str:
    """``importSummary`` for a file that holds only connections, no credentials.

    The result toast names the folder the connections went into (#8700); pass
    it as ``destination``.
    """
    if imported:
        text = f"Imported {_plural(imported, 'connection')}"
        if destination:
            text += f" into {destination}"
        if skipped:
            verb = "exists" if skipped == 1 else "exist"
            text += f", skipped {skipped} that already {verb}"
        return text
    if skipped == 1:
        return "Nothing imported — the connection already exists"
    if skipped > 1:
        return f"Nothing imported — all {skipped} connections already exist"
    return "Nothing imported — the file contains no connections or agents"


def hidden_rows(rows: Mapping[str, Optional[dict[str, Any]]]) -> list[str]:
    """Names whose sidebar row is missing or has no visible box.

    ``rows`` maps a connection name to its row's ``measure_element`` result
    (``None`` when the row is not in the DOM).
    """
    hidden = []
    for name, measured in rows.items():
        rect = (measured or {}).get("rect") or {}
        if not measured or rect.get("width", 0) <= 2 or rect.get("height", 0) <= 2:
            hidden.append(name)
    return hidden
