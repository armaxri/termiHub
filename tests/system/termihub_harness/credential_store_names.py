"""The system credential store's names, as the app shows them (#7183).

Mirrors ``credentialStoreName`` in ``app/src/utils/platform.ts``: termiHub's
internal mode is ``os_keychain`` everywhere, but the UI names the store the
way the user's OS does — the macOS Keychain, Windows Credential Manager, or
the Secret Service keyring on Linux. The harness runs on the same machine as
the app, so the running platform picks the names.
"""

from __future__ import annotations

import sys
from dataclasses import dataclass


@dataclass(frozen=True)
class CredentialStoreName:
    """One platform's names for the system credential store."""

    #: The option card's name: ``"macOS Keychain"``.
    label: str
    #: In a sentence, with its article: ``"the macOS Keychain"``.
    place: str
    #: The status-bar chip: ``"Keychain"``.
    short: str


_NAMES = {
    "macos": CredentialStoreName("macOS Keychain", "the macOS Keychain", "Keychain"),
    "windows": CredentialStoreName(
        "Windows Credential Manager", "Windows Credential Manager", "Credential Manager"
    ),
    "linux": CredentialStoreName(
        "Secret Service keyring", "the Secret Service keyring", "Keyring"
    ),
}


def current_platform() -> str:
    """``"macos"``, ``"windows"`` or ``"linux"``, as the app's ``getPlatform``."""
    if sys.platform == "darwin":
        return "macos"
    if sys.platform.startswith("win"):
        return "windows"
    return "linux"


def credential_store_name(platform: str | None = None) -> CredentialStoreName:
    """The store's names on ``platform`` (default: the running one)."""
    return _NAMES[platform or current_platform()]
