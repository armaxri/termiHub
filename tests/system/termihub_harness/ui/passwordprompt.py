"""SSH password-prompt modal helpers (issue #831).

``PasswordPromptUi`` drives the modal that Save and connect (or an auto-connecting
SFTP browser) raises for password auth. It is a shared dependency of
:class:`~termihub_harness.ui.SshUi` and :class:`~termihub_harness.ui.SftpUi`, and
password-auth suites drive it directly.
"""

from __future__ import annotations

import time

from .. import deadlines, timing
from ..bridge import BridgeError
from ..fixtures import SSH_PASSWORD
from .base import HarnessMixin


class PasswordPromptUi(HarnessMixin):
    """Answer, cancel, or query the SSH password prompt."""

    def password_prompt_open(self) -> bool:
        """Whether the SSH password prompt modal is currently open."""
        return bool(self.driver.get_state("passwordPromptOpen"))

    def password_prompt_title(self) -> str:
        """The open prompt's title, e.g. ``"Telnet password"`` (#5617).

        The title follows the connection's transport and is sentence case; the
        connection name is on its own line (``password-prompt-connection``).
        """
        return self.driver.get_text("password-prompt-title").strip()

    def password_prompt_description(self) -> str:
        """The open prompt's description line (names the key file, #5617)."""
        return self.driver.get_text("password-prompt-description").strip()

    def _host_key_prompt_open(self) -> bool:
        """Whether the host-key prompt is open — not merely still in the DOM.

        An answered prompt stays mounted as ``data-state="closed"`` while its exit
        animation runs. A jump-host connect asks twice (bastion, then target), and
        a second :meth:`accept_host_key_prompt` that saw the closing bastion prompt
        "accepted" it (a no-op click) and returned — leaving the target's real
        prompt unanswered and the connect hung on it (#5413). A prompt that
        follows straight on keeps the modal open, so it still counts.
        """
        prompt = "ssh-hostkey-prompt"
        return (
            self.driver.exists(prompt)
            and self.driver.get_attribute(prompt, "data-state") == "open"
        )

    def accept_host_key_prompt(self, *, remember: bool = True, timeout: float = 20.0) -> bool:
        """Accept the interactive SSH host-key trust prompt (#1959) if one appears.

        Since #1959 the SSH handshake blocks on an ``ssh-host-key-prompt`` the
        first time a connection sees an untrusted host key — which every fresh
        test app instance is, connecting to a throwaway config dir with no
        remembered keys. The prompt (``ssh-hostkey-prompt``) is a global modal the
        user must answer; nothing else does, so an un-answered prompt leaves the
        connection hung mid-handshake: no server-side session is ever created and
        an auto-connecting SFTP browser never reaches ``connected``. That is what
        stalled the live transfer-queue and server-disconnect suites (#2398 /
        #2447) — the terminal's xterm still mounts (so ``has_terminal`` passes),
        masking that the connection never actually completed.

        Prompt ordering on a password connect is: password prompt (to gather the
        secret) → TCP connect → **host-key** prompt during the handshake. So this
        is answered *after* :meth:`handle_password_prompt`, not before.

        ``remember`` clicks "Accept for host" (persist to this instance's trust
        store) so the terminal, its SFTP session, and any reconnect within the
        same app instance are not re-prompted; ``remember=False`` clicks "Accept
        once". Tolerant by design: a host already trusted this run raises no
        prompt, so this returns ``False`` instead of failing — and it short-circuits
        as soon as the active terminal has printed real output (the connection
        completed without a prompt). Returns ``True`` when it accepted one.
        """
        button = "ssh-hostkey-accept-remember" if remember else "ssh-hostkey-accept-once"
        # Its own UI poll loop (not SystemTest.wait), so it records its own timing
        # sample under a named op and takes that op's deadline (#4216). Both
        # outcomes (prompt accepted / connection already through) count as done.
        op = deadlines.HOST_KEY_PROMPT_OP
        budget = deadlines.ui_budget(timeout, op)
        started = time.monotonic()
        deadline = started + budget
        while time.monotonic() < deadline:
            try:
                if self._host_key_prompt_open():
                    self.driver.click(button)
                    timing.record(op, time.monotonic() - started, budget)
                    return True
                # No prompt and the terminal already shows a shell prompt => the
                # host was trusted, the handshake completed, nothing to accept.
                if self.driver.read_terminal().strip():
                    timing.record(op, time.monotonic() - started, budget)
                    return False
            except BridgeError:
                # No active terminal yet / modal mounting — treat as "not ready".
                pass
            time.sleep(0.25)
        timing.record(op, time.monotonic() - started, budget, timed_out=True)
        return False

    def handle_password_prompt(self, password: str = SSH_PASSWORD) -> None:
        """Wait for the SSH password prompt, enter ``password``, and click Connect.

        Tolerant of the prompt resolving on its own: an auto-connecting SFTP
        browser can authenticate from a credential cached by an earlier connect
        and unmount the modal between our checks, leaving nothing to click
        (#1593). The answer is therefore driven from ``passwordPromptOpen`` — the
        store's authoritative liveness signal — inside a single poll:

        * while the prompt has not opened yet, keep waiting (callers connect first
          and answer immediately, before the modal has mounted);
        * once it is open, type the password and click Connect;
        * a modal that closes on its own after we have seen it open — before or
          during the answer gesture — counts as answered, not failed.

        Only a prompt that is still open when the click errors is a real failure.
        The caller then waits on the real connected signal, so a self-resolved
        prompt lands in the same success state as one we answered.
        """
        seen_open = False

        def answered() -> bool:
            nonlocal seen_open
            if not self.password_prompt_open():
                # Not open: either not raised yet (keep waiting) or, once we have
                # seen it, resolved on its own (#1593) — which is success.
                return seen_open
            seen_open = True
            if not self.driver.exists("password-prompt-connect"):
                return False  # modal still mounting; answer once its button is live
            try:
                self.driver.type("password-prompt-input", password)
                self.driver.click("password-prompt-connect")
            except BridgeError:
                # The modal unmounted mid-answer as the session authenticated from
                # a cached credential — success. A prompt that is still open when
                # the gesture errors is a genuine failure, so re-raise.
                if self.password_prompt_open():
                    raise
                return True
            return True

        self.wait(answered, what="the SSH password prompt")

    def cancel_password_prompt(self) -> None:
        """Dismiss the password prompt without connecting."""
        self.driver.click("password-prompt-cancel")

    # ── SSH keyboard-interactive (OTP / 2FA) dialog (#3371, #4005) ──────────────
    #: The global "SSH authentication" dialog's controls
    #: (``SshKeyboardInteractivePrompt``). One ``kbd-interactive-input-<i>`` per
    #: server prompt, with its visible label ``kbd-interactive-label-<i>``: the
    #: prompt text. A masked field is labelled by that ``<label>`` (the shared
    #: secret field, #8081), not by ``aria-label``, so the label is read there.
    KBD_INTERACTIVE_TARGET = "kbd-interactive-target"
    KBD_INTERACTIVE_VIA = "kbd-interactive-via"
    KBD_INTERACTIVE_SUBMIT = "kbd-interactive-submit"
    KBD_INTERACTIVE_CANCEL = "kbd-interactive-cancel"
    KBD_INTERACTIVE_INPUT_PREFIX = "kbd-interactive-input-"
    KBD_INTERACTIVE_LABEL_PREFIX = "kbd-interactive-label-"

    def kbd_interactive_prompt_open(self) -> bool:
        """Whether the keyboard-interactive dialog is showing a prompt."""
        return self.driver.exists(f"{self.KBD_INTERACTIVE_INPUT_PREFIX}0")

    def wait_kbd_interactive_prompt(
        self, *, accept_host_keys: bool = True, timeout: float = 30.0
    ) -> dict:
        """Wait for the keyboard-interactive dialog; return what it shows.

        Every SSH connect path (terminal, Test Connection, a jump-host hop, a
        remote-agent transport) can raise it mid-handshake. A fresh test app also
        raises the host-key trust prompt (#1959) *before* auth on a host it has
        not seen, so with ``accept_host_keys`` any such prompt met while waiting is
        accepted ("Accept for host") — the KI round only starts after it.

        Returns ``{"target": <user@host:port line>, "labels": [<prompt labels>]}``.
        """

        def shown():
            if accept_host_keys and self.driver.exists("ssh-hostkey-prompt"):
                self.driver.click("ssh-hostkey-accept-remember")
                return None
            if not self.kbd_interactive_prompt_open():
                return None
            labels = []
            index = 0
            while self.driver.exists(f"{self.KBD_INTERACTIVE_INPUT_PREFIX}{index}"):
                labels.append(
                    self.driver.get_text(f"{self.KBD_INTERACTIVE_LABEL_PREFIX}{index}")
                )
                index += 1
            return {"target": self.driver.get_text(self.KBD_INTERACTIVE_TARGET), "labels": labels}

        return self.wait(shown, timeout=timeout, what="the SSH keyboard-interactive dialog")

    def answer_kbd_interactive_prompt(self, *answers: str) -> None:
        """Type one answer per prompt field and click Continue.

        Waits for the dialog to close — or to move on to the next queued round,
        whose fields start empty — so a caller never re-answers the same round.
        """
        for index, answer in enumerate(answers):
            self.driver.type(f"{self.KBD_INTERACTIVE_INPUT_PREFIX}{index}", answer)
        self.driver.click(self.KBD_INTERACTIVE_SUBMIT)
        self.wait(
            lambda: not self.driver.exists(self.KBD_INTERACTIVE_SUBMIT)
            or not self.driver.get_value(f"{self.KBD_INTERACTIVE_INPUT_PREFIX}0"),
            what="the keyboard-interactive answer to be accepted",
        )

    def cancel_kbd_interactive_prompt(self) -> None:
        """Dismiss the keyboard-interactive dialog (answers the round with null)."""
        self.driver.click(self.KBD_INTERACTIVE_CANCEL)
