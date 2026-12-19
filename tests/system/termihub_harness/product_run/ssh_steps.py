"""Shared SSH helpers of the product run's SSH and file-browser phases (#5535).

:class:`SshPhaseUi` gives a product-run suite the run's hosts
(:func:`~.hosts.run_hosts`, brought up before the app launches so its
``SSH_AUTH_SOCK`` can point at the run's private agent) and small reads the
steps grade on: a tab's session status, a typed-marker round trip, the host-key
prompt's contents.
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any, ClassVar, Optional

import pytest

from ..bridge import BridgeError
from ..ui.base import HarnessMixin
from .hostkey_changed_safe import changed_safe_problems
from .hostkey_compare import changed_compare_problems, connection_problems, fingerprint_groups
from .hostkey_emphasis import changed_emphasis_problems, first_contact_emphasis_problems
from .hostkey_layout import fingerprint_layout_problems, rejected_screen_problems
from .hosts import RunHosts, run_hosts
from .ui import run_recorder

#: Projection region of the session lifecycle (``SESSION_LIFECYCLE_REGION`` in
#: ``app/src/store/sessionBridge.ts``): ``{"sessions": {<tabId>: {"status": …}}}``.
SESSION_LIFECYCLE_REGION = "session-lifecycle"

HOSTKEY_PROMPT = "ssh-hostkey-prompt"
HOSTKEY_HOST = "ssh-hostkey-host"
HOSTKEY_TYPE = "ssh-hostkey-type"
HOSTKEY_FINGERPRINT = "ssh-hostkey-fingerprint"
HOSTKEY_PREV_FINGERPRINT = "ssh-hostkey-prev-fingerprint"
HOSTKEY_PREV_TYPE = "ssh-hostkey-prev-fingerprint-type"
HOSTKEY_MITM = "ssh-hostkey-mitm-warning"
HOSTKEY_ACCEPT_REMEMBER = "ssh-hostkey-accept-remember"
HOSTKEY_REJECT = "ssh-hostkey-reject"
HOSTKEY_ACCEPT_ONCE = "ssh-hostkey-accept-once"
HOSTKEY_CONNECTION = "ssh-hostkey-connection"
HOSTKEY_CHANGES = "ssh-hostkey-changes"
HOSTKEY_GLYPH = "ssh-hostkey-fingerprint-glyph"
HOSTKEY_PREV_GLYPH = "ssh-hostkey-prev-fingerprint-glyph"
HOSTKEY_COPY = "ssh-hostkey-fingerprint-copy"


class SshPhaseUi(HarnessMixin):
    """The run's hosts plus session / prompt reads (mix in after ProductRunUi)."""

    hosts: ClassVar[RunHosts]

    if TYPE_CHECKING:  # supplied by ProductRunUi / SystemTest
        def evidence(self, text: str, step_id: Optional[str] = None) -> None: ...

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        env = super().extra_app_env(request)  # type: ignore[misc]
        cls.hosts = run_hosts(request.config, run_recorder().run_dir)
        return {**env, **cls.hosts.app_env()}

    # ── needs ────────────────────────────────────────────────────────────────
    def need_native(self):
        """The native sshd, or skip the step (not tested) with the reason."""
        if self.hosts.native is None:
            raise pytest.skip.Exception(f"no native sshd: {self.hosts.native_reason}")
        return self.hosts.native

    def need_compose(self, service: str) -> None:
        reason = self.hosts.compose.missing(service)
        if reason:
            raise pytest.skip.Exception(reason)

    # ── sessions ─────────────────────────────────────────────────────────────
    def session_status(self, tab_id: str) -> Optional[str]:
        sessions = self.projection_region_cache(SESSION_LIFECYCLE_REGION).get("sessions")  # type: ignore[attr-defined]
        life = sessions.get(tab_id) if isinstance(sessions, dict) else None
        return life.get("status") if isinstance(life, dict) else None

    def wait_connected(self, tab_id: str, *, timeout: float = 90.0) -> None:
        try:
            self.wait(
                lambda: self.session_status(tab_id) == "connected",
                timeout=timeout,
                what=f"tab {tab_id} to be connected",
            )
        except AssertionError as exc:
            sessions = self.projection_region_cache(SESSION_LIFECYCLE_REGION).get("sessions")  # type: ignore[attr-defined]
            tabs = [(t.get("id"), t.get("title"), t.get("sessionId")) for t in self._all_tabs()]  # type: ignore[attr-defined]
            raise AssertionError(f"{exc}; lifecycle sessions={sessions!r}; tabs={tabs!r}") from exc

    def echo_round_trip(self, tab_id: str, marker: str, *, timeout: float = 60.0) -> str:
        """Type ``echo <marker>`` (split, so only the output matches) until it shows."""
        head, tail = marker[: len(marker) // 2], marker[len(marker) // 2 :]

        def seen() -> bool:
            if marker in self.driver.read_terminal(tab_id):
                return True
            try:
                self.driver.terminal_input(f"echo {head}''{tail}", tab_id=tab_id)
            except BridgeError:
                pass  # not attached yet; retry next poll
            return False

        self.wait(seen, timeout=timeout, interval=2.0, what=f"{marker!r} in tab {tab_id}")
        line = next((ln for ln in self.driver.read_terminal(tab_id).splitlines() if ln.strip() == marker), marker)
        return line

    def terminal_tail(self, tab_id: str, lines: int = 4) -> str:
        try:
            text = self.driver.read_terminal(tab_id)
        except BridgeError as exc:
            return f"(unreadable: {exc})"
        return " | ".join(ln.rstrip() for ln in text.strip().splitlines()[-lines:])

    # ── host-key prompt ──────────────────────────────────────────────────────
    def hostkey_prompt_open(self) -> bool:
        return (
            self.driver.exists(HOSTKEY_PROMPT)
            and self.driver.get_attribute(HOSTKEY_PROMPT, "data-state") == "open"
        )

    def _fingerprint_text(self) -> str:
        """The presented fingerprint alone.

        A changed key's fingerprint row also names the key type before the
        value (``ssh-hostkey-type`` inside the row); drop it.
        """
        text = self.driver.get_text(HOSTKEY_FINGERPRINT).strip()
        if self.driver.exists("ssh-hostkey-type"):
            kind = self.driver.get_text("ssh-hostkey-type").strip()
            if kind and text.startswith(kind):
                text = text[len(kind) :].strip()
        return text

    def wait_hostkey_prompt(self, *, timeout: float = 45.0) -> dict[str, str]:
        """Wait for the host-key prompt; return host, type, fingerprint, remember label.

        Also ``mitm`` (the changed-key warning), ``previous`` and
        ``previous_type`` (the previously trusted key), ``connection`` (the
        connection the prompt names, #5862) and ``changes`` (what changed)
        when shown.
        """
        self.wait(self.hostkey_prompt_open, timeout=timeout, what="the SSH host-key prompt")
        shown = {
            "host": self.driver.get_text(HOSTKEY_HOST).strip(),
            "type": self.driver.get_text(HOSTKEY_TYPE).strip(),
            "fingerprint": self._fingerprint_text(),
            "remember": self.driver.get_text(HOSTKEY_ACCEPT_REMEMBER).strip(),
        }
        if self.driver.exists(HOSTKEY_MITM):
            shown["mitm"] = self.driver.get_text(HOSTKEY_MITM).strip()
        if self.driver.exists(HOSTKEY_PREV_FINGERPRINT):
            shown["previous"] = self.driver.get_text(HOSTKEY_PREV_FINGERPRINT).strip()
        if self.driver.exists(HOSTKEY_PREV_TYPE):
            shown["previous_type"] = self.driver.get_text(HOSTKEY_PREV_TYPE).strip()
        for key, test_id in (("connection", HOSTKEY_CONNECTION), ("changes", HOSTKEY_CHANGES)):
            if self.driver.exists(test_id):
                shown[key] = self.driver.get_text(test_id).strip()
        return shown

    def answer_hostkey_prompt(self, button: str) -> None:
        self.driver.click(button)
        self.wait(lambda: not self.hostkey_prompt_open(), what="the host-key prompt to close")

    def hostkey_layout_problems(self) -> list[str]:
        """Layout problems of the open prompt's fingerprint rows (#5662), or ``[]``."""
        problems: list[str] = []
        for test_id in (HOSTKEY_PREV_FINGERPRINT, HOSTKEY_FINGERPRINT):
            if not self.driver.exists(test_id):
                continue
            text = self.driver.measure_element(test_id, "text").get("items", [])
            buttons = self.driver.measure_element(test_id, "buttons").get("items", [])
            problems += [f"{test_id}: {p}" for p in fingerprint_layout_problems(text, buttons)]
        return problems

    def hostkey_emphasis_problems(self, *, changed: bool) -> list[str]:
        """The open prompt's button-emphasis problems (#5751), or ``[]``."""
        classes = {
            verdict: (self.driver.get_attribute(test_id, "class") if self.driver.exists(test_id) else None)
            for verdict, test_id in (
                ("reject", HOSTKEY_REJECT),
                ("accept_once", HOSTKEY_ACCEPT_ONCE),
                ("accept_for_host", HOSTKEY_ACCEPT_REMEMBER),
            )
        }
        grade = changed_emphasis_problems if changed else first_contact_emphasis_problems
        return grade(classes)

    def hostkey_changed_safe_problems(self) -> list[str]:
        """The open changed-key prompt's unsafe verdict layout (#5826), or ``[]``."""
        rects: dict[str, Optional[dict[str, Any]]] = {}
        classes: dict[str, Optional[str]] = {}
        for verdict, test_id in (
            ("reject", HOSTKEY_REJECT),
            ("accept_once", HOSTKEY_ACCEPT_ONCE),
            ("accept_for_host", HOSTKEY_ACCEPT_REMEMBER),
        ):
            if not self.driver.exists(test_id):
                rects[verdict] = classes[verdict] = None
                continue
            rect = self.driver.measure_element(test_id).get("rect")
            rects[verdict] = rect if rect and rect.get("width", 0) > 0 else None
            classes[verdict] = self.driver.get_attribute(test_id, "class")
        return changed_safe_problems(rects, classes)

    def hostkey_compare_problems(self, *, connection: str, changed: bool) -> list[str]:
        """The open prompt's connection-name and comparison-aid problems (#5862), or ``[]``.

        Every prompt must name ``connection``; a changed-key prompt must
        also carry the comparison aid.
        """
        exists = self.driver.exists
        shown = self.driver.get_text(HOSTKEY_CONNECTION) if exists(HOSTKEY_CONNECTION) else None
        problems = connection_problems(shown, connection)
        if not changed:
            return problems

        def glyph(test_id: str) -> Optional[str]:
            return self.driver.get_attribute(test_id, "data-glyph") if exists(test_id) else None

        def groups(test_id: str) -> list[str]:
            if not exists(test_id):
                return []
            return fingerprint_groups(self.driver.measure_element(test_id, "text").get("items", []))

        return problems + changed_compare_problems(
            previous_glyph=glyph(HOSTKEY_PREV_GLYPH),
            new_glyph=glyph(HOSTKEY_GLYPH),
            previous_groups=groups(HOSTKEY_PREV_FINGERPRINT),
            new_groups=groups(HOSTKEY_FINGERPRINT),
            changes=self.driver.get_text(HOSTKEY_CHANGES) if exists(HOSTKEY_CHANGES) else None,
            copy_label=(
                self.driver.get_attribute(HOSTKEY_COPY, "aria-label") if exists(HOSTKEY_COPY) else None
            ),
        )

    def rejected_screen_problems(self) -> list[str]:
        """Whether the rejected-key screen says it once (#5662), or ``[]``."""
        overlay = "terminal-connection-overlay"
        if not self.driver.exists(overlay):
            return ["no connection overlay on the rejected tab"]
        items = self.driver.measure_element(overlay, "text").get("items", [])
        return rejected_screen_problems(items)

    def accept_all_hostkeys(self, *, max_prompts: int = 3, timeout: float = 20.0) -> int:
        """Accept (remember) every host-key prompt that shows within ``timeout`` each."""
        accepted = 0
        while accepted < max_prompts:
            try:
                self.wait(self.hostkey_prompt_open, timeout=timeout, what="a host-key prompt")
            except AssertionError:
                break
            self.answer_hostkey_prompt(HOSTKEY_ACCEPT_REMEMBER)
            accepted += 1
        return accepted


def key_blob(pubkey: Path) -> tuple[str, str]:
    """``(algorithm, base64 key)`` of an OpenSSH public key file."""
    parts = pubkey.read_text(encoding="utf-8").split()
    return parts[0], parts[1]
