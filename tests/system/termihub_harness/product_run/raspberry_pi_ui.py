"""App-driving helpers of the product run's Raspberry Pi phase (#470, #473).

Mixed into ``tests/test_product_run_raspberry_pi.py`` beside ``ProductRunUi``,
``AgentUi``, ``TerminalUi`` and friends. The decisions they feed live in
:mod:`.raspberry_pi` (pure, unit-tested); these only read the app.
"""

from __future__ import annotations

import itertools
import json
from typing import TYPE_CHECKING, Any, Optional

from ..bridge import BridgeError
from ..real_host import output_between
from .raspberry_pi import line_shown
from ..ui.base import HarnessMixin

#: Projection region of the monitoring domain (``SYSTEM_MONITORS_REGION``).
SYSTEM_MONITORS_REGION = "system-monitors"

HOSTKEY_PROMPT = "ssh-hostkey-prompt"
HOSTKEY_HOST = "ssh-hostkey-host"
HOSTKEY_FINGERPRINT = "ssh-hostkey-fingerprint"
HOSTKEY_ACCEPT_REMEMBER = "ssh-hostkey-accept-remember"

#: The reconnect strip's Stop reconnecting button.
STOP_RECONNECTING = "terminal-auto-reconnect-cancel-btn"
#: The agent-definition editor's serial port field and its device line.
PORT_FIELD = "field-port"
PORT_DEVICE = "field-port-device"
PORT_COUNT = "field-port-count"

_MARKERS = itertools.count(1)


class PiPhaseUi(HarnessMixin):
    """Shell, monitoring and editor reads for the Raspberry Pi phase."""

    #: Shell tabs that already answered :meth:`wait_shell_ready` (tab ids are unique).
    _ready_tabs: set[str] = set()

    if TYPE_CHECKING:  # supplied by the other mixins

        def evidence(self, text: str, step_id: Optional[str] = None) -> None: ...
        def terminal_session_lifecycle(self, tab_id: str) -> dict: ...
        def find_agent(self, name: str) -> Optional[dict[str, Any]]: ...
        def require_agent(self, name: str) -> dict[str, Any]: ...
        def agent_menu_action(self, name: str, action: str, *, sentinel: Optional[str] = None) -> None: ...
        CTX_NEW_CONNECTION: str
        DEF_EDITOR_NAME: str
        DEF_EDITOR_TYPE: str
        DEF_EDITOR_SAVE: str

        @property
        def config_dir(self): ...

    # ── host-key prompt ──────────────────────────────────────────────────────
    def hostkey_prompt_open(self) -> bool:
        return (
            self.driver.exists(HOSTKEY_PROMPT)
            and self.driver.get_attribute(HOSTKEY_PROMPT, "data-state") == "open"
        )

    def accept_pi_hostkey(self) -> Optional[str]:
        """Accept an open host-key prompt with "Accept for host"; its text, else ``None``."""
        if not self.hostkey_prompt_open():
            return None
        shown = (
            f"{self.driver.get_text(HOSTKEY_HOST).strip()} "
            f"{self.driver.get_text(HOSTKEY_FINGERPRINT).strip()}"
        )
        self.driver.click(HOSTKEY_ACCEPT_REMEMBER)
        return shown

    # ── shell ────────────────────────────────────────────────────────────────
    def wait_shell_ready(self, tab_id: str, *, timeout: float = 60.0) -> int:
        """Wait until shell tab ``tab_id`` runs typed commands; return the tries it took.

        A fresh tab takes input only once its session is registered (the bridge
        answers "no terminal session registered" before that), and the shell's
        startup may swallow the first keys (oh-my-zsh's "update? [Y/n]" reads
        one character). So a split ``echo`` (only its output matches as a whole
        line) is typed every 2 s until its marker shows. It starts with ``e``,
        which such a prompt reads as "no".
        """
        marker = f"PR_PI_READY_{next(_MARKERS)}"
        head, tail = marker[: len(marker) // 2], marker[len(marker) // 2 :]
        tries = 0

        def ready() -> bool:
            nonlocal tries
            text = self.driver.read_terminal(tab_id, join_full_width_rows=True)
            if line_shown(text, marker):
                return True
            tries += 1
            try:
                self.driver.terminal_input(f"echo {head}''{tail}", tab_id=tab_id)
            except BridgeError:
                pass  # not registered yet: the next poll types again
            return False

        self.wait(ready, timeout=timeout, interval=2.0, what=f"the shell in tab {tab_id}")
        self._ready_tabs.add(tab_id)
        return tries

    def shell_output(self, tab_id: str, command: str, *, timeout: float = 60.0) -> str:
        """Run ``command`` in shell tab ``tab_id``; return what it printed between fences.

        The first command in a tab waits for :meth:`wait_shell_ready`.
        """
        if tab_id not in self._ready_tabs:
            self.wait_shell_ready(tab_id, timeout=timeout)
        n = next(_MARKERS)
        begin, end = f"PR_PI_BEGIN_{n}", f"PR_PI_END_{n}"
        self.driver.terminal_input(f"echo {begin}; {command}; echo {end}", tab_id=tab_id)
        seen: dict[str, str] = {}

        def done() -> bool:
            text = self.driver.read_terminal(tab_id, join_full_width_rows=True)
            out = output_between(text, begin, end)
            if out is None:
                return False
            seen["out"] = out
            return True

        self.wait(done, timeout=timeout, what=f"the output of {command!r}")
        return seen["out"]

    def visible_rows(self, tab_id: str) -> list[str]:
        """The terminal's visible viewport rows (buffer cell model, right-trimmed)."""
        return [str(r.get("text", "")) for r in self.driver.read_terminal_cells(tab_id=tab_id)]

    def grid(self, tab_id: str) -> dict[str, int]:
        """The terminal's ``{"cols", "rows"}`` grid (xterm and PTY size)."""
        return dict(self.driver.measure_terminal(tab_id)["grid"])

    # ── monitoring ───────────────────────────────────────────────────────────
    def monitor_sample(self, tab_id: str) -> Optional[dict[str, Any]]:
        """The latest monitoring sample for ``tab_id``'s session, or ``None``."""
        cache = self.projection_region_cache(SYSTEM_MONITORS_REGION).get("statsCache")
        if not isinstance(cache, dict) or not cache:
            return None
        key = self.terminal_session_lifecycle(tab_id).get("sessionId")
        stats = cache.get(key) if key else None
        if stats is None and len(cache) == 1:
            stats = next(iter(cache.values()))
        return stats if isinstance(stats, dict) else None

    # ── serial definition editor ─────────────────────────────────────────────
    def open_serial_definition_editor(self, agent_name: str, def_name: str) -> None:
        """Open "New connection" under the agent, name it and pick the Serial type."""
        self.agent_menu_action(agent_name, self.CTX_NEW_CONNECTION)
        self.wait(lambda: self.driver.exists(self.DEF_EDITOR_NAME), what="the definition editor")
        self.driver.type(self.DEF_EDITOR_NAME, def_name)

        def selected() -> bool:
            self.driver.select(self.DEF_EDITOR_TYPE, "serial")
            return True

        self.wait(selected, what="the agent's serial session type")
        self.wait(lambda: self.driver.exists(PORT_FIELD), what="the serial port field")

    def port_device_name(self) -> Optional[str]:
        """The device line under the port field (``FT232R USB UART``), or ``None``."""
        try:
            return self.driver.get_text(PORT_DEVICE).strip() if self.driver.exists(PORT_DEVICE) else None
        except BridgeError:
            return None

    def remembered_serial_devices(self) -> list[dict[str, Any]]:
        """``serialDeviceMemory`` from the run's ``settings.json`` (the USB identities)."""
        try:
            doc = json.loads((self.config_dir / "settings.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return []
        entries = doc.get("serialDeviceMemory") if isinstance(doc, dict) else None
        return [e for e in entries or [] if isinstance(e, dict)]
