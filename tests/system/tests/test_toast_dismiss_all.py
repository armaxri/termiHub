"""Dismiss all notifications in the real app (#9499, #9512).

A network blip leaves several persistent failures behind "+N more", and each
used to need its own close button. "Dismiss all" takes every toast down but the
loading ones, from the stack's own row (``toast-dismiss-all``) and from the
command palette ("Dismiss all notifications"). Every dismissed toast stays in
Recent notifications, with the buttons it still offers.

The toasts come from real failures, raised the way a user meets them; the
bridge has no way to push a toast, and this suite adds none:

* **Retry failure.** The suite app starts with one installed plugin (the
  harness's sandbox fixture, seeded on disk) and a custom plugin index URL on a
  closed loopback port. Plugins ▸ Check for updates then fails to reach the
  index: "Couldn't check …", with **Retry**.
* **Plain failures.** Settings ▸ Plugins ▸ Install from URL, given an https URL
  that embeds credentials, is refused by the backend at once: "Couldn't
  download the plugin". Each URL carries its own tag, so the reasons differ and
  the stack does not fold them into one "×N" toast (#9228).
* **Loading toast.** Install from URL against a :class:`SilentListener`: TCP
  connects, the TLS handshake waits for a server that never speaks, and the
  "Downloading and verifying plugin…" toast stays until the client's connect
  timeout (10 s). It is raised last, right before Dismiss all.

With four failures and the loading toast the stack shows three and "+N more",
so the row holds "Dismiss all". After it only the loading toast is left.

No servers, no Docker; the nightly integration lane runs it on every OS. The
``test_grade_*`` functions grade fixed captures without an app and run in the
normal lane.
"""

from __future__ import annotations

import socket
import sys
import uuid
from typing import Any, ClassVar, Iterable

import pytest

from termihub_harness import PluginsUi, SettingsUi, SidebarUi, SystemTest
from termihub_harness.blackhole import SilentListener

TOAST_REGION = "toast-region"
DISMISS_ALL = "toast-dismiss-all"

#: The Plugins sidebar and its Check for updates action (``PluginManagerView.tsx``).
PLUGINS_VIEW = "activity-bar-plugins"
CHECK_UPDATES = "plugin-check-updates"
PLUGIN_TOOLBAR_OVERFLOW = "plugin-toolbar-overflow"

#: Settings ▸ Plugins ▸ Install from URL (``PluginUrlInstall.tsx``).
URL_FIELD = "plugin-url-install-url"
SHA_FIELD = "plugin-url-install-sha"
DOWNLOAD = "plugin-url-install-download"
#: Any well-formed checksum: no download gets far enough to compare it.
SHA256 = "0" * 64

#: The command palette (``PaletteSearchField.tsx``, ``paletteCommandEntries.ts``).
PALETTE_INPUT = "command-palette-input"
PALETTE_DISMISS_ALL = "command-palette-item-command:dismiss-all-notifications"
#: A control that is not a terminal, to press the palette chord on.
SHORTCUT_FOCUS_TARGET = "activity-bar-settings"

#: Recent notifications (``NotificationHistory.tsx``), opened from the status bar.
BELL = "notification-bell"
HISTORY = "notification-history"
HISTORY_ACTION = "notification-history-action"

#: Toast titles (``PluginManagerView.tsx``, ``PluginUrlInstall.tsx``).
CHECK_FAILED = "Couldn't check"
DOWNLOAD_FAILED = "Couldn't download the plugin"
LOADING = "Downloading and verifying plugin…"
#: Every failure title this suite raises.
FAILURE_TITLES = (CHECK_FAILED, DOWNLOAD_FAILED)
#: The frontend log line of each failed Install from URL.
URL_FAILED_LOG = "Install from URL failed"

#: Install from URL failures raised per path; with the Retry failure the stack
#: holds more than its three visible toasts, so "+N more" shows.
URL_FAILURES = 3
#: Toasts each path raises that Dismiss all must take down.
DISMISSABLE = URL_FAILURES + 1
#: A failed check reaches a closed port and a refused URL fails in the backend
#: at once; generous for a loaded runner all the same.
FAILURE_TIMEOUT = 30.0
#: Longer than the plugin fetch's 10 s connect timeout (``plugin_fetch.rs``).
LOADING_RESOLVES_WITHIN = 40.0


# ── grading ───────────────────────────────────────────────────────────────
def dismiss_all_problems(stack_text: str, *, dismiss_all_shown: bool) -> list[str]:
    """What is wrong with the stack right after Dismiss all.

    ``stack_text`` is the toast region's text; ``dismiss_all_shown`` whether
    its "Dismiss all" button is still there. Only the loading toast may stay,
    and with nothing left to dismiss the button goes.
    """
    problems = [
        f"the {title!r} toast is still on the stack after Dismiss all"
        for title in FAILURE_TITLES
        if title in stack_text
    ]
    if LOADING not in stack_text:
        problems.append(f"the loading toast {LOADING!r} went too; loading toasts stay")
    if dismiss_all_shown:
        problems.append("Dismiss all still shows with only a loading toast left")
    return problems


def history_problems(
    history_text: str, buttons: Iterable[dict[str, Any]], url_tags: Iterable[str]
) -> list[str]:
    """What Recent notifications is missing of the toasts Dismiss all took down.

    ``history_text`` is the panel's text, ``buttons`` its button boxes
    (``measure_element(..., "buttons")`` items) and ``url_tags`` the tag in
    each refused URL. Every failure must be listed, and the Retry failure must
    keep its Retry button.
    """
    problems = [
        f"Recent notifications does not list the Install from URL failure {tag!r}"
        for tag in url_tags
        if tag not in history_text
    ]
    if CHECK_FAILED not in history_text:
        problems.append(
            f"Recent notifications does not list the {CHECK_FAILED!r} failure"
        )
    retry = [
        b
        for b in buttons
        if b.get("testId") == HISTORY_ACTION
        and str(b.get("label", "")).startswith(f"Retry: {CHECK_FAILED}")
    ]
    if not retry:
        problems.append(
            f"the {CHECK_FAILED!r} entry lost its Retry button in Recent notifications"
        )
    return problems


# ── app-free grade tests ──────────────────────────────────────────────────
RETRY_BUTTON = {
    "testId": HISTORY_ACTION,
    "label": "Retry: Couldn't check the plugin index",
}


def test_grade_only_the_loading_toast_left_passes():
    assert dismiss_all_problems(LOADING, dismiss_all_shown=False) == []


def test_grade_a_failure_left_on_the_stack_is_flagged():
    text = f"{LOADING}{DOWNLOAD_FAILED}URL `https://a@b/c` must not embed credentials"
    assert dismiss_all_problems(text, dismiss_all_shown=True) == [
        f"the {DOWNLOAD_FAILED!r} toast is still on the stack after Dismiss all",
        "Dismiss all still shows with only a loading toast left",
    ]


def test_grade_a_dismissed_loading_toast_is_flagged():
    assert dismiss_all_problems("", dismiss_all_shown=False) == [
        f"the loading toast {LOADING!r} went too; loading toasts stay"
    ]


def test_grade_history_with_every_failure_and_retry_passes():
    text = f"{CHECK_FAILED} the plugin index … tag-a … tag-b"
    assert history_problems(text, [RETRY_BUTTON], ["tag-a", "tag-b"]) == []


def test_grade_history_missing_a_failure_or_its_retry_is_flagged():
    text = f"{CHECK_FAILED} the plugin index … tag-a"
    close = {"testId": "notification-history-clear", "label": "Clear"}
    assert history_problems(text, [close], ["tag-a", "tag-b"]) == [
        "Recent notifications does not list the Install from URL failure 'tag-b'",
        f"the {CHECK_FAILED!r} entry lost its Retry button in Recent notifications",
    ]


# ── live test ─────────────────────────────────────────────────────────────
def _closed_loopback_port() -> int:
    """A loopback port nothing listens on: bound, then released."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.mark.integration
class TestDismissAllNotifications(PluginsUi, SettingsUi, SidebarUi, SystemTest):
    """Dismiss all from the stack's row, then from the command palette."""

    #: Holds the loading toast's download (started in ``extra_app_env``).
    listener: ClassVar[SilentListener]
    #: Install from URL attempts so far; each ends in one log line.
    url_attempts: ClassVar[int] = 0

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        listener = SilentListener()
        listener.start()
        request.addfinalizer(listener.close)
        cls.listener = listener
        cls.url_attempts = 0
        return {}

    def reset_before_rerun(self) -> None:
        if self.driver.exists(PALETTE_INPUT):
            self.driver.press_key("Escape", PALETTE_INPUT)
        if self.driver.exists(HISTORY):
            self.driver.press_key("Escape", HISTORY)

    # ── setup ─────────────────────────────────────────────────────────────
    def _ensure_plugin_and_index(self) -> None:
        """Restart once with the sandbox plugin and an unreachable plugin index."""
        index = self.persisted_settings().get("pluginIndexUrl", "")
        if self.sandbox_plugin_state() is not None and index.startswith(
            "https://127.0.0.1:"
        ):
            return
        url = f"https://127.0.0.1:{_closed_loopback_port()}/plugin-index.json"

        def seed() -> None:
            self.write_sandbox_plugin()
            self.write_settings_file(pluginIndexUrl=url)

        self.restart_app(between=seed)
        self.wait(
            lambda: self.sandbox_plugin_state() is not None,
            what="the seeded sandbox plugin",
        )

    # ── reading the stack ─────────────────────────────────────────────────
    def _stack_text(self) -> str:
        return (
            self.driver.get_text(TOAST_REGION)
            if self.driver.exists(TOAST_REGION)
            else ""
        )

    def _url_failures_logged(self) -> int:
        return len(self.driver.read_frontend_log(contains=URL_FAILED_LOG))

    # ── raising the toasts ────────────────────────────────────────────────
    def _raise_retry_failure(self) -> None:
        """Plugins ▸ Check for updates against the closed index port."""
        self._ensure_sidebar("plugins", PLUGINS_VIEW)
        self.invoke_toolbar_action(CHECK_UPDATES, overflow=PLUGIN_TOOLBAR_OVERFLOW)
        self.wait(
            lambda: CHECK_FAILED in self._stack_text(),
            timeout=FAILURE_TIMEOUT,
            what=f"the {CHECK_FAILED!r} toast",
        )

    def _install_from_url(self, url: str) -> None:
        self.wait(
            lambda: self.driver.get_attribute(DOWNLOAD, "aria-busy") != "true",
            what="Install from URL to finish its last download",
        )
        self.driver.type(URL_FIELD, url)
        self.driver.type(SHA_FIELD, SHA256)
        self.driver.click(DOWNLOAD)
        type(self).url_attempts += 1

    def _raise_url_failures(self) -> list[str]:
        """Install from URL refuses each credential-bearing URL; returns their tags."""
        self.open_settings_category("plugins")
        self.open_plugin_url_install()
        tags = []
        for _ in range(URL_FAILURES):
            tag = f"dismiss-{uuid.uuid4().hex[:8]}"
            self._install_from_url(
                f"https://{tag}@example.invalid/{tag}.termihub-plugin"
            )
            self.wait(
                lambda tag=tag: self.driver.read_frontend_log(contains=tag),
                timeout=FAILURE_TIMEOUT,
                what=f"Install from URL to refuse {tag}",
            )
            tags.append(tag)
        return tags

    def _raise_loading(self) -> None:
        """Install from URL against the silent listener: the download hangs."""
        port = self.listener.port
        self._install_from_url(f"https://127.0.0.1:{port}/dismiss-all.termihub-plugin")
        self.wait(lambda: LOADING in self._stack_text(), what="the loading toast")

    def _raise_stack(self) -> list[str]:
        """Raise the four failures and the loading toast; return the URL tags."""
        self._ensure_plugin_and_index()
        # The previous path's loading toast resolves into a failure of its own at
        # its connect timeout; let it land first, so nothing changes after Dismiss all.
        self.wait(
            lambda: self._url_failures_logged() >= self.url_attempts,
            timeout=LOADING_RESOLVES_WITHIN,
            what="the previous path's download to end",
        )
        self._raise_retry_failure()
        tags = self._raise_url_failures()
        self._raise_loading()
        dismissable = self.wait(
            lambda: (
                self.driver.get_attribute(DISMISS_ALL, "data-dismissable")
                if self.driver.exists(DISMISS_ALL)
                else None
            ),
            what="the stack's Dismiss all button",
        )
        print(
            f"stack before Dismiss all ({dismissable} to dismiss): {self._stack_text()!r}"
        )
        assert int(dismissable) >= DISMISSABLE, (
            f"Dismiss all offers {dismissable} toasts; this path raised {DISMISSABLE} "
            "that it must take down (a toast went before it was pressed)"
        )
        return tags

    # ── checking the result ───────────────────────────────────────────────
    def _check_only_loading_left(self) -> None:
        def settled() -> list[str]:
            return dismiss_all_problems(
                self._stack_text(), dismiss_all_shown=self.driver.exists(DISMISS_ALL)
            )

        try:
            self.wait(
                lambda: not settled(),
                timeout=5.0,
                what="only the loading toast to stay",
            )
        except AssertionError:
            pass  # graded below, with what is still wrong
        problems = settled()
        print(f"stack after Dismiss all: {self._stack_text()!r}")
        assert not problems, problems

    def _check_history(self, tags: list[str]) -> None:
        self.driver.click(BELL)
        history = self.wait(
            lambda: (
                self.driver.get_text(HISTORY) if self.driver.exists(HISTORY) else None
            ),
            what="Recent notifications",
        )
        buttons = self.driver.measure_element(HISTORY, "buttons")["items"]
        print(f"Recent notifications: {history!r}")
        problems = history_problems(history, buttons, tags)
        self.driver.press_key("Escape", HISTORY)
        self.wait(
            lambda: not self.driver.exists(HISTORY),
            what="Recent notifications to close",
        )
        assert not problems, problems

    # ── the two paths ─────────────────────────────────────────────────────
    def test_10_dismiss_all_from_the_stack(self):
        tags = self._raise_stack()
        assert "more" in self._stack_text(), (
            f"five toasts but no '+N more' row on the stack: {self._stack_text()!r}"
        )
        self.driver.click(DISMISS_ALL)
        self._check_only_loading_left()
        self._check_history(tags)

    def test_20_dismiss_all_from_the_command_palette(self):
        tags = self._raise_stack()
        mac = sys.platform == "darwin"
        self.driver.press_key(
            "p", SHORTCUT_FOCUS_TARGET, meta=mac, ctrl=not mac, shift=not mac
        )
        self.wait(lambda: self.driver.exists(PALETTE_INPUT), what="the command palette")
        self.driver.type(PALETTE_INPUT, "Dismiss all notifications")
        self.wait(
            lambda: self.driver.exists(PALETTE_DISMISS_ALL),
            what="the palette's Dismiss all notifications command",
        )
        self.driver.click(PALETTE_DISMISS_ALL)
        self.wait(
            lambda: not self.driver.exists(PALETTE_INPUT), what="the palette to close"
        )
        self._check_only_loading_left()
        self._check_history(tags)
