"""Grade the local shells the product run opens (#5518), without an app.

The run opens one local connection per shell the issue names (zsh, bash, fish
and PowerShell 7). Each shell gets one probe line that only that shell can
answer correctly: it prints its own name, ``6*7`` worked out by the shell, the
shell's version variable and ``$HOME``::

    PR-SHELL bash 42 v=5.2.37(1)-release HOME=/…/profile/…/home

The typed line holds the arithmetic and the variables unexpanded, so the line
is only there once the shell ran it. A version proves the chosen shell started
(not the platform default), and ``HOME`` proves the session runs in the run's
scratch profile, never in the user's own home.

* :data:`SHELLS` — the shells of this phase, in run order.
* :func:`installed_shells` — which of them sit at a path the app looks at
  (twin of the Unix candidates in ``detect_available_shells``,
  ``crates/core/src/session/shell.rs``).
* :func:`offered_problems` — the editor's whole shell list (:data:`OFFERABLE`)
  against what is installed.
* :func:`probe_command` / :func:`parse_probe` / :func:`probe_problems` — the
  probe line and its grade.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any, Callable, Iterable, Optional, Protocol

#: The shells this phase opens, in run order (the ``field-shell`` values).
SHELLS = ("zsh", "bash", "fish", "pwsh")

#: Every shell the editor can offer on Unix, in offer order (#6321): the list is
#: graded whole, so a shell outside SHELLS that is offered but missing shows.
OFFERABLE = ("zsh", "bash", "sh", "fish", "nushell", "pwsh")

#: Twin of ``UNIX_SHELL_CANDIDATES`` (``crates/core/src/session/shell.rs``).
CANDIDATE_PATHS: dict[str, tuple[str, ...]] = {
    "zsh": ("/bin/zsh", "/usr/bin/zsh"),
    "bash": ("/bin/bash", "/usr/bin/bash"),
    "sh": ("/bin/sh",),
    "fish": ("/usr/local/bin/fish", "/usr/bin/fish", "/opt/homebrew/bin/fish"),
    "nushell": ("/usr/local/bin/nu", "/usr/bin/nu", "/opt/homebrew/bin/nu"),
    "pwsh": ("/usr/local/bin/pwsh", "/usr/bin/pwsh", "/snap/bin/pwsh"),
}

#: What each probe works out; the grade expects exactly this number.
ANSWER = 42

#: One probe line per shell: name, 6*7, version variable, HOME.
_PROBES = {
    "zsh": 'echo "PR-SHELL zsh $((6*7)) v=$ZSH_VERSION HOME=$HOME"',
    "bash": 'echo "PR-SHELL bash $((6*7)) v=$BASH_VERSION HOME=$HOME"',
    # fish: no $((…)); a command substitution outside quotes, variables never split.
    "fish": "echo PR-SHELL fish (math '6*7') v=$version HOME=$HOME",
    # PowerShell expands $(…) sub-expressions inside double quotes.
    "pwsh": 'echo "PR-SHELL pwsh $(6*7) v=$($PSVersionTable.PSVersion) HOME=$HOME"',
}

_PROBE_LINE = re.compile(
    r"^PR-SHELL (?P<shell>\S+) (?P<answer>\S+) v=(?P<version>\S*) HOME=(?P<home>.*?)\s*$",
    re.M,
)


def is_executable_file(path: str) -> bool:
    """Twin of the app's check (#6321): a file the user can run, symlinks followed."""
    return os.path.isfile(path) and os.access(path, os.X_OK)


def installed_shells(
    exists: Callable[[str], bool] = is_executable_file,
    shells: Iterable[str] = SHELLS,
) -> dict[str, str]:
    """shell -> the first candidate path it is installed at (only installed ones)."""
    found: dict[str, str] = {}
    for shell in shells:
        path = next((p for p in CANDIDATE_PATHS[shell] if exists(p)), None)
        if path is not None:
            found[shell] = path
    return found


def not_installed_reason(shell: str) -> str:
    """Why a shell's steps are *not tested* on this machine."""
    return f"{shell} is not installed here (looked at {', '.join(CANDIDATE_PATHS[shell])})"


def offered_problems(offered: Iterable[str], installed: Iterable[str]) -> list[str]:
    """The editor's shell list must offer every installed shell and no missing one.

    Graded over :data:`OFFERABLE`, so ``installed`` should come from
    ``installed_shells(shells=OFFERABLE)``; ``custom`` and unknown values are
    not shells and are ignored.
    """
    offered_set = {o for o in offered if o in OFFERABLE}
    installed_set = set(installed)
    problems = [
        f"{s} is installed but the editor does not offer it"
        for s in OFFERABLE
        if s in installed_set and s not in offered_set
    ]
    problems += [
        f"the editor offers {s}, which is not installed at any known path"
        for s in OFFERABLE
        if s in offered_set and s not in installed_set
    ]
    return problems


def open_list_problems(
    trigger_width: float, list_width: float, list_text: str, installed: dict[str, str]
) -> list[str]:
    """The open Shell list is as wide as its field and names each shell's binary (#6327).

    ``installed`` maps each installed shell to its path (:func:`installed_shells`).
    """
    problems: list[str] = []
    if list_width + 1 < trigger_width:
        problems.append(
            f"the shell list opens {list_width:.0f}px wide under a {trigger_width:.0f}px field"
        )
    problems += [
        f"the shell list does not show {shell}'s path {path}"
        for shell, path in installed.items()
        if path not in list_text
    ]
    return problems


#: The new connection editor's Shell select and its open list (#6321).
SHELL_TRIGGER = "field-shell"
#: The Shell picker's chevron, which opens its list (#9582).
SHELL_TOGGLE = "field-shell-toggle"
SHELL_LISTBOX = "field-shell-listbox"


class ShellListDriver(Protocol):
    """The bridge calls :func:`read_open_shell_list` makes."""

    def exists(self, test_id: str) -> bool: ...

    def click(self, test_id: str) -> Any: ...

    def select_options(self, test_id: str) -> list[str]: ...

    def close_menus(self) -> list[str]: ...


def read_open_shell_list(
    driver: ShellListDriver,
    wait: Callable[..., Any],
    capture: Callable[[], Any],
) -> list[str]:
    """Open the Shell list once, capture it, read its values and close it (#6321).

    An open list makes the rest of the page inert (Radix sets
    ``pointer-events: none``), so the trigger is clicked only while the list is
    closed, and the step returns only once the list is gone, so the next click
    (Cancel) reaches the page. Reading the values with the list already open
    does not reopen it; Escape is sent again until the list has closed.
    """
    if not driver.exists(SHELL_LISTBOX):
        driver.click(SHELL_TOGGLE)
    wait(lambda: driver.exists(SHELL_LISTBOX), what="the shell list to open")
    capture()
    offered = wait(
        lambda: driver.select_options(SHELL_TRIGGER), what="the shell list's values"
    )

    def closed() -> bool:
        if driver.exists(SHELL_LISTBOX):
            driver.close_menus()
            return False
        return True

    wait(closed, what="the shell list to close")
    return list(offered)


def probe_command(shell: str) -> str:
    """The line typed into ``shell``'s tab (without the Enter)."""
    try:
        return _PROBES[shell]
    except KeyError:
        raise ValueError(f"no probe for shell {shell!r}") from None


def parse_probe(text: str) -> Optional[dict[str, str]]:
    """The last answered probe line in a terminal's text, or ``None``.

    The echoed command line never matches: it carries ``$((6*7))`` / ``(math …)``
    / ``$(6*7)`` where the answer goes, and the grade wants a number there.
    """
    found = None
    for match in _PROBE_LINE.finditer(text):
        if match["answer"].isdigit():
            found = match.groupdict()
    return found


def _same_path(a: str, b: str) -> bool:
    return os.path.realpath(a) == os.path.realpath(b)


def probe_problems(probe: Optional[dict[str, str]], shell: str, home: Path | str) -> list[str]:
    """What is wrong with ``shell``'s answered probe line for the scratch ``home``."""
    if probe is None:
        return [f"{shell} never printed the PR-SHELL line"]
    problems = []
    if probe["shell"] != shell:
        problems.append(f"the line names {probe['shell']!r}, not {shell!r}")
    if probe["answer"] != str(ANSWER):
        problems.append(f"{shell} worked 6*7 out as {probe['answer']}, not {ANSWER}")
    if not probe["version"]:
        problems.append(f"no {shell} version: another shell ran the line")
    if not probe["home"]:
        problems.append("HOME is empty in the session")
    elif not _same_path(probe["home"], str(home)):
        problems.append(f"HOME is {probe['home']}, not the run's scratch home {home}")
    return problems
