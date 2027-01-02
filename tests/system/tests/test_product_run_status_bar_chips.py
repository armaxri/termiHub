"""Product run: the status bar's lock button and security chips (#5839).

The live grade is hand-triggered only (``scripts/internal/product-run.sh``;
deselected without ``--product-run``). The UI review of run
``20261123T215628Z`` saw a low-contrast "Locked"/"Unlocked" text as the only
lock indicator, host-key trust and the auth method reachable
only by hovering the SSH chip, no positive "encrypted" cue,
and an empty status bar on a local shell.

Now the lock is an outlined chip with the key glyph that says what is locked
("Passwords unlocked") and opens a menu (#10128) with Lock now (or Unlock…),
the auto-lock timeout and Password settings…; the SSH chip is a button with a
trust shield whose name says "encrypted" and the host key's trust, opening a
popover with the host, encryption, sign-in method, host key and a link to
manage trusted keys; and a local shell shows a chip with the shell's name.
Opening the popover also names the negotiated cipher, the MAC (for a non-AEAD
cipher), the key exchange and the host-key algorithm in plain words (#5896),
never on the chip itself.

The ``test_grade_*`` functions grade fixed readings without an app and run in
the normal lane.
"""

from __future__ import annotations

import sys
from typing import Any, Optional

import pytest

from termihub_harness import (
    SSH_HOST,
    ConnectionsUi,
    CredentialStoreUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.round2_polish import ssh_popover_problems
from termihub_harness.product_run.ssh_steps import SshPhaseUi

LOCK = "credential-store-indicator"
SSH_CHIP = "status-bar-ssh"
SSH_DETAILS = "status-bar-ssh-details"
SSH_MANAGE = "status-bar-ssh-manage-trust"
SSH_DETAILS_TITLE = "status-bar-ssh-details-title"
LOCAL_CHIP = "status-bar-local-shell"
DETAIL_ROWS = ("endpoint", "encryption", "auth", "hostKey")
#: Rows the popover adds once the negotiated algorithms are known (#5896).
ALGORITHM_ROWS = ("integrity", "keyExchange", "hostKeyAlgorithm")
#: The encryption row while the algorithms are unknown.
ENCRYPTED_FALLBACK = "Encrypted (SSH)"
TRUST_LEVELS = ("trusted", "once", "pending")
#: A test constant for the run's own store, not a real secret.
MASTER_PASSWORD = "pr-status-bar-master-pw"

Reading = dict[str, Any]


# ── grading ───────────────────────────────────────────────────────────────
def _label_in_name(text: str, name: str) -> bool:
    """WCAG 2.5.3: the visible text is part of the accessible name."""
    return bool(text) and text.strip().lower() in name.lower()


def lock_button_problems(lock: Reading) -> list[str]:
    """Problems with the status-bar lock chip reading (#5839, #10128).

    ``lock`` holds ``type``, ``text``, ``aria_label``, ``haspopup``, ``state``
    and ``class``.
    """
    problems = []
    if lock.get("type") != "button":
        problems.append(f"the lock is not a button (type {lock.get('type')!r})")
    if lock.get("haspopup") != "menu":
        problems.append("the lock does not open a menu")
    state = lock.get("state")
    want = {"locked": "Passwords locked", "unlocked": "Passwords unlocked"}.get(state or "")
    if want is None:
        problems.append(f"the lock has no locked/unlocked state ({state!r})")
    elif lock.get("text", "").strip() != want:
        problems.append(f"the {state} lock reads {lock.get('text')!r}, not {want!r}")
    name = lock.get("aria_label") or ""
    if not _label_in_name(lock.get("text", ""), name):
        problems.append(f"the lock's name {name!r} does not contain its text")
    if "saved password options" not in name.lower():
        problems.append(f"the lock's name {name!r} does not say a click shows its options")
    if "credential-indicator--button" not in (lock.get("class") or ""):
        problems.append("the lock is not the outlined normal-contrast button")
    return problems


def ssh_chip_problems(chip: Reading) -> list[str]:
    """Problems with the SSH chip reading (#5839).

    ``chip`` holds ``type``, ``text``, ``aria_label``, ``haspopup``, ``trust``
    and ``shield`` (whether the trust icon is rendered).
    """
    problems = []
    if chip.get("type") != "button" or not chip.get("haspopup"):
        problems.append("the SSH chip is not a button that opens a popover")
    name = chip.get("aria_label") or ""
    if not _label_in_name(chip.get("text", ""), name):
        problems.append(f"the SSH chip's name {name!r} does not contain its text")
    if "encrypted" not in name.lower():
        problems.append(f"the SSH chip's name {name!r} gives no encrypted cue")
    if "host key" not in name.lower():
        problems.append(f"the SSH chip's name {name!r} does not say the host key's trust")
    if chip.get("trust") not in TRUST_LEVELS:
        problems.append(f"the SSH chip has no trust level ({chip.get('trust')!r})")
    if not chip.get("shield"):
        problems.append("the SSH chip shows no trust shield")
    return problems


def ssh_details_problems(
    rows: dict[str, str], manage: bool, *, fingerprint: Optional[str] = None
) -> list[str]:
    """Problems with the SSH details popover (rows by id, the manage link)."""
    problems = [f"the popover has no {r!r} row" for r in DETAIL_ROWS if not rows.get(r)]
    encryption = rows.get("encryption", "")
    if encryption and encryption != ENCRYPTED_FALLBACK and not _plain_algorithm(encryption):
        problems.append(f"the encryption row reads {encryption!r}")
    host_key = rows.get("hostKey", "")
    if fingerprint and fingerprint not in host_key:
        problems.append(f"the host key row {host_key!r} lacks the fingerprint {fingerprint!r}")
    elif host_key and not fingerprint and "SHA256:" not in host_key:
        problems.append(f"the host key row {host_key!r} shows no fingerprint")
    if not manage:
        problems.append("the popover has no link to manage trusted host keys")
    return problems


def _plain_algorithm(name: str) -> bool:
    """An SSH algorithm in plain words: one token, no vendor ``@…`` suffix."""
    name = name.strip()
    return bool(name) and name != "none" and "@" not in name and " " not in name


def _is_aead(cipher: str) -> bool:
    return "poly1305" in cipher.lower() or "-gcm" in cipher.lower()


def ssh_algorithm_problems(rows: dict[str, str], chip_text: str) -> list[str]:
    """Problems with the negotiated-algorithm rows of a live session (#5896).

    A live direct SSH session names its cipher, key exchange and host-key
    algorithm in plain words, the MAC only for a cipher that needs one, and
    the chip itself names none of them.
    """
    cipher = rows.get("encryption", "").strip()
    if cipher == ENCRYPTED_FALLBACK or not cipher:
        return [f"the encryption row reads {cipher!r}, not the negotiated cipher"]
    problems = []
    for row, value in (("encryption", cipher), ("keyExchange", rows.get("keyExchange", "")),
                       ("hostKeyAlgorithm", rows.get("hostKeyAlgorithm", ""))):
        if not _plain_algorithm(value):
            problems.append(f"the {row!r} row reads {value!r}, not a plain algorithm name")
    mac = rows.get("integrity", "").strip()
    if _is_aead(cipher) and mac:
        problems.append(f"the AEAD cipher {cipher!r} shows an unused MAC {mac!r}")
    elif not _is_aead(cipher) and not _plain_algorithm(mac):
        problems.append(f"the cipher {cipher!r} needs a MAC, the integrity row reads {mac!r}")
    if cipher.lower() in chip_text.lower():
        problems.append(f"the chip {chip_text!r} names the cipher; only the popover may")
    return problems


def local_chip_problems(chip: Reading) -> list[str]:
    """Problems with the local-shell chip (``text``, ``title``) (#5839)."""
    problems = []
    text = (chip.get("text") or "").strip()
    if not text:
        problems.append("a local shell shows no shell chip in the status bar")
    title = chip.get("title") or ""
    if not title.startswith(f"Local shell: {text}"):
        problems.append(f"the local chip's tooltip reads {title!r}")
    return problems


# ── app-free grade tests ──────────────────────────────────────────────────
GOOD_LOCK = {
    "type": "button",
    "text": "Passwords unlocked",
    "aria_label": "Passwords unlocked. Show saved password options",
    "haspopup": "menu",
    "state": "unlocked",
    "class": "status-bar__item credential-indicator credential-indicator--button",
}
GOOD_CHIP = {
    "type": "button",
    "text": "SSH: arne@127.0.0.1:22400",
    "aria_label": "SSH: arne@127.0.0.1:22400, encrypted, host key trusted. "
    "Show connection security",
    "haspopup": "menu",
    "trust": "trusted",
    "shield": True,
}
GOOD_ROWS = {
    "endpoint": "arne@127.0.0.1:22400",
    "encryption": "Encrypted (SSH)",
    "auth": "key pr_ed25519",
    "hostKey": "trusted · ssh-ed25519 SHA256:abc",
}


def test_grade_lock_button_passes():
    assert lock_button_problems(GOOD_LOCK) == []
    locked = {**GOOD_LOCK, "text": "Passwords locked", "state": "locked",
              "aria_label": "Passwords locked. Show saved password options"}
    assert lock_button_problems(locked) == []


def test_grade_old_muted_lock_text_fails():
    old = {"type": "button", "text": "Unlocked", "aria_label": "", "state": None,
           "class": "status-bar__item credential-indicator"}
    problems = lock_button_problems(old)
    assert any("state" in p for p in problems)
    assert any("outlined" in p for p in problems)
    assert any("does not contain its text" in p for p in problems)


def test_grade_lock_name_must_say_the_menu():
    wrong = {**GOOD_LOCK, "aria_label": "Passwords unlocked"}
    assert lock_button_problems(wrong) == [
        "the lock's name 'Passwords unlocked' does not say a click shows its options"
    ]


def test_grade_bare_unlocked_lock_fails():
    # #10128: a bare "Unlocked" that locks on a click, with no menu.
    old = {**GOOD_LOCK, "text": "Unlocked", "haspopup": None,
           "aria_label": "Unlocked, lock saved passwords now"}
    problems = lock_button_problems(old)
    assert "the lock does not open a menu" in problems
    assert any("reads 'Unlocked'" in p for p in problems)


def test_grade_ssh_chip_passes():
    assert ssh_chip_problems(GOOD_CHIP) == []


def test_grade_hover_only_ssh_chip_fails():
    old = {"type": None, "text": "SSH: arne@127.0.0.1:22400", "aria_label": "",
           "haspopup": None, "trust": None, "shield": False}
    problems = ssh_chip_problems(old)
    assert "the SSH chip is not a button that opens a popover" in problems
    assert any("encrypted cue" in p for p in problems)
    assert "the SSH chip shows no trust shield" in problems


def test_grade_ssh_details_pass_and_fail():
    assert ssh_details_problems(GOOD_ROWS, True, fingerprint="SHA256:abc") == []
    assert ssh_details_problems(GOOD_ROWS, True) == []
    problems = ssh_details_problems({**GOOD_ROWS, "hostKey": ""}, False)
    assert "the popover has no 'hostKey' row" in problems
    assert "the popover has no link to manage trusted host keys" in problems
    wrong_fp = ssh_details_problems(GOOD_ROWS, True, fingerprint="SHA256:other")
    assert wrong_fp and "lacks the fingerprint" in wrong_fp[0]


GOOD_ALGORITHM_ROWS = {
    **GOOD_ROWS,
    "encryption": "chacha20-poly1305",
    "keyExchange": "curve25519-sha256",
    "hostKeyAlgorithm": "ssh-ed25519",
}


def test_grade_ssh_algorithms_pass():
    assert ssh_details_problems(GOOD_ALGORITHM_ROWS, True) == []
    assert ssh_algorithm_problems(GOOD_ALGORITHM_ROWS, GOOD_CHIP["text"]) == []
    with_mac = {**GOOD_ALGORITHM_ROWS, "encryption": "aes256-ctr",
                "integrity": "hmac-sha2-256-etm"}
    assert ssh_algorithm_problems(with_mac, GOOD_CHIP["text"]) == []


def test_grade_ssh_algorithms_fail():
    # The fallback is fine for the details grade but not for a live session.
    assert ssh_algorithm_problems(GOOD_ROWS, GOOD_CHIP["text"]) == [
        "the encryption row reads 'Encrypted (SSH)', not the negotiated cipher"
    ]
    wire = {**GOOD_ALGORITHM_ROWS, "encryption": "chacha20-poly1305@openssh.com"}
    assert any("not a plain algorithm name" in p
               for p in ssh_algorithm_problems(wire, GOOD_CHIP["text"]))
    assert ssh_details_problems(wire, True) == [
        "the encryption row reads 'chacha20-poly1305@openssh.com'"
    ]
    no_kex = {**GOOD_ALGORITHM_ROWS, "keyExchange": ""}
    assert any("'keyExchange'" in p for p in ssh_algorithm_problems(no_kex, GOOD_CHIP["text"]))
    unused_mac = {**GOOD_ALGORITHM_ROWS, "integrity": "hmac-sha2-256"}
    assert any("unused MAC" in p for p in ssh_algorithm_problems(unused_mac, GOOD_CHIP["text"]))
    missing_mac = {**GOOD_ALGORITHM_ROWS, "encryption": "aes256-ctr"}
    assert any("needs a MAC" in p for p in ssh_algorithm_problems(missing_mac, GOOD_CHIP["text"]))
    on_chip = ssh_algorithm_problems(GOOD_ALGORITHM_ROWS, "SSH: arne@h:22 chacha20-poly1305")
    assert any("names the cipher" in p for p in on_chip)


def test_grade_local_chip():
    assert local_chip_problems({"text": "Zsh", "title": "Local shell: Zsh"}) == []
    assert local_chip_problems({"text": "", "title": ""})[0].startswith(
        "a local shell shows no shell chip"
    )


# ── live grade ────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
@pytest.mark.skipif(sys.platform.startswith("win"), reason="the run's sshd is POSIX-only")
class TestProductRunStatusBarChips(
    ProductRunUi,
    SshPhaseUi,
    CredentialStoreUi,
    SettingsUi,
    TerminalUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    SystemTest,
):
    phase = "Status bar chips"
    request_timeout = 90.0

    def _attr(self, testid: str, name: str) -> Optional[str]:
        return self.driver.get_attribute(testid, name) if self.driver.exists(testid) else None

    def _text(self, testid: str) -> str:
        return self.driver.get_text(testid).strip() if self.driver.exists(testid) else ""

    def _lock_reading(self) -> Reading:
        return {
            "type": self._attr(LOCK, "type"),
            "text": self._text(LOCK),
            "aria_label": self._attr(LOCK, "aria-label"),
            "haspopup": self._attr(LOCK, "aria-haspopup"),
            "state": self._attr(LOCK, "data-state"),
            "class": self._attr(LOCK, "class"),
        }

    def test_10_lock_button(self):
        with self.step(
            "status-bar.lock.button",
            "The credential lock is an outlined chip that says what is locked and opens a "
            "menu with Lock now (#5839, #10128)",
            expect="#5839/#10128 complaint: at the right end of the status bar, an outlined "
            "'Passwords unlocked' chip with a key at normal contrast; after Lock now in its "
            "menu it reads 'Passwords locked' with an accent outline",
        ):
            self.setup_master_password_store(MASTER_PASSWORD)
            self.switch_to_connections_sidebar()
            unlocked = self._lock_reading()
            self.evidence(f"unlocked: {unlocked}")
            problems = lock_button_problems(unlocked)
            self.lock_credential_store()
            self.wait(lambda: self._attr(LOCK, "data-state") == "locked",
                      what="the lock to show locked")
            self.shot(label="locked")
            locked = self._lock_reading()
            self.evidence(f"locked: {locked}")
            problems += lock_button_problems(locked)
            self.unlock_credential_store(MASTER_PASSWORD)
            assert not problems, problems

    def test_20_ssh_chip(self):
        name = unique_name("pr-sb-ssh")
        with self.step(
            "status-bar.ssh.chip",
            "The SSH chip shows a trust shield and opens a popover with encryption, sign-in "
            "and the host key (#5839)",
            expect="#5839 complaint: the 'SSH: user@127.0.0.1:<port>' chip with a green "
            "shield; above it a 'Connection security' popover listing Host, Encryption "
            "the negotiated cipher (e.g. 'chacha20-poly1305'), Key exchange (e.g. "
            "'curve25519-sha256'), Signed in with 'key …', Host key '… SHA256:…', Host key "
            "algorithm and 'Manage trusted host keys' (#5896)",
        ):
            native = self.need_native()
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                name, host=SSH_HOST, port=native.target.port, username=native.target.username,
                auth_method="key", key_path=str(native.client_key), connect=True,
            )
            self.evidence(f"host-key prompts accepted: {self.accept_all_hostkeys()}")
            tab = self.tab_id_of(name)
            self.wait_connected(tab)
            self.switch_to_tab(tab)
            self.wait(lambda: self._attr(SSH_CHIP, "data-trust") not in (None, "pending"),
                      timeout=15.0, what="the SSH chip's host-key trust")
            chip = {
                "type": self._attr(SSH_CHIP, "type"),
                "text": self._text(SSH_CHIP),
                "aria_label": self._attr(SSH_CHIP, "aria-label"),
                "haspopup": self._attr(SSH_CHIP, "aria-haspopup"),
                "trust": self._attr(SSH_CHIP, "data-trust"),
                "shield": self.driver.exists("status-bar-ssh-trust"),
            }
            self.evidence(f"SSH chip: {chip}")
            problems = ssh_chip_problems(chip)
            self.driver.click(SSH_CHIP)
            self.wait(lambda: self.driver.exists(SSH_DETAILS), timeout=5.0,
                      what="the SSH details popover")
            # The popover asks for the negotiated algorithms when it opens (#5896).
            self.wait(lambda: self.driver.exists("status-bar-ssh-details-keyExchange"),
                      timeout=10.0, what="the negotiated key-exchange row")
            rows = {r: self._text(f"status-bar-ssh-details-{r}")
                    for r in DETAIL_ROWS + ALGORITHM_ROWS}
            self.shot(label="details")
            self.evidence(f"details: {rows}")
            problems += ssh_details_problems(rows, self.driver.exists(SSH_MANAGE))
            problems += ssh_algorithm_problems(rows, chip["text"])
            # Sentence-case title, key file name with the full path on hover (#5956).
            title_text = self._text(SSH_DETAILS_TITLE)
            transform = self.driver.get_computed_style("text-transform", SSH_DETAILS_TITLE)
            auth_title = self._attr("status-bar-ssh-details-auth", "data-tooltip") or ""
            self.evidence(f"title {title_text!r} ({transform}); key tooltip {auth_title!r}")
            problems += ssh_popover_problems(
                title_text, transform, rows.get("auth", ""), auth_title, str(native.client_key)
            )
            self.driver.press_key("Escape")
            assert not problems, problems
        self.close_all_tabs()

    def test_30_local_shell_chip(self):
        with self.step(
            "status-bar.local.chip",
            "A local shell shows a chip with the shell's name (#5839)",
            expect="#5839 complaint: on a local terminal the status bar's left side shows "
            "a terminal icon and the shell name (e.g. 'Zsh'), not an empty bar",
        ):
            self.ensure_terminal()
            self.wait(lambda: self.driver.exists(LOCAL_CHIP), timeout=10.0,
                      what="the local-shell chip")
            chip = {"text": self._text(LOCAL_CHIP), "title": self._attr(LOCAL_CHIP, "data-tooltip")}
            self.shot(label="local")
            self.evidence(f"local chip: {chip}")
            problems = local_chip_problems(chip)
            assert not problems, problems
        self.close_all_tabs()
