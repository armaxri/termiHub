"""Embedded-services (HTTP/FTP/TFTP) sidebar helpers (issue #947).

Drives the **Services** sidebar — the local HTTP/FTP/TFTP servers (always on since
#5858). Mirrors :class:`NetworkToolsUi`: an idempotent sidebar
opener plus CRUD/lifecycle helpers that prefer the Zustand store
(``embeddedServers`` / ``embeddedServerStates``) over DOM scraping for state, and
the live ``data-testid``s for interactions.
"""

from __future__ import annotations

import atexit
import shutil
import socket
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING, Any, Optional

from .base import HarnessMixin

#: The folders served in this run, removed when it ends.
_SERVED: list[Path] = []


def _remove_served() -> None:
    for folder in _SERVED:
        shutil.rmtree(folder, ignore_errors=True)


atexit.register(_remove_served)


def served_folder(filename: Optional[str] = None, content: str = "") -> Path:
    """A fresh folder to serve, in this platform's temp dir (#6140), optionally with a file.

    Never a fixed POSIX path: ``/tmp`` does not exist on Windows. The path is
    canonicalized (``resolve()``) because the server canonicalizes its root for
    the traversal check, and macOS temp dirs live under ``/var → /private/var``.
    """
    folder = Path(tempfile.mkdtemp(prefix="thub-svc-")).resolve()
    _SERVED.append(folder)
    if filename is not None:
        (folder / filename).write_text(content, encoding="utf-8")
    return folder


class EmbeddedServicesUi(HarnessMixin):
    """Open the Services sidebar (tunnels and file servers) and drive file servers."""

    # Sidebar + editor testids (a tab since #6028; its fields kept the dialog's ids).
    EDITOR = "server-editor"
    ACTIVITY = "activity-bar-services"
    SIDEBAR = "services-sidebar"
    NEW_BTN = "service-new-btn"
    #: Shown while there is neither a tunnel nor a file server.
    EMPTY = "services-empty"
    INDICATOR = "services-indicator"
    DIALOG_NAME = "server-dialog-name"
    DIALOG_ROOT = "server-dialog-root"
    DIALOG_PORT = "server-dialog-port"
    #: Who can open it: ``here``, ``network`` or ``address``.
    BIND_HERE = "server-dialog-bind-here"
    BIND_NETWORK = "server-dialog-bind-network"
    WARNING = "server-dialog-warning"
    DIALOG_SAVE = "server-dialog-save"
    DIALOG_CANCEL = "server-dialog-cancel"
    # Confirm button of the delete-service confirmation dialog. Deleting an
    # embedded server became guarded by a confirm dialog in #1393; it renders
    # through the shared ``ConfirmDialog`` with the default ``testIdBase``, so the
    # confirm button is ``confirm-dialog-confirm``.
    DELETE_CONFIRM = "confirm-dialog-confirm"

    if TYPE_CHECKING:  # supplied by SettingsUi / SidebarUi when the suite combines them

        def _ensure_sidebar(self, view: str, test_id: str) -> None: ...
        def switch_to_connections_sidebar(self) -> None: ...

    # ── Sidebar ──────────────────────────────────────────────────────────────
    def open_services_sidebar(self) -> None:
        """Show the Services sidebar (idempotent; no experimental toggle, #5858)."""
        self._ensure_sidebar("services", self.ACTIVITY)
        self.wait(lambda: self.driver.exists(self.SIDEBAR), what="the Services sidebar")

    def choose_new_service(self, entry: str) -> None:
        """Pick ``entry`` ("tunnel-local", "server-ftp", …) in the New service menu."""
        item = f"service-new-{entry}"
        # The New service button lives in the Services sidebar only: a caller
        # that was just in Connections would otherwise click nothing.
        self.open_services_sidebar()
        self.driver.click(self.NEW_BTN)
        self.wait(lambda: self.driver.exists(item), what=f"the {entry} entry of New service")
        self.driver.click(item)

    # ── Store reads ──────────────────────────────────────────────────────────
    def servers(self) -> list[dict[str, Any]]:
        """All configured embedded servers from the store (empty if none)."""
        return self.driver.get_state("embeddedServers") or []

    def find_server(self, name: str) -> Optional[dict[str, Any]]:
        """The server config with the given name, or ``None``."""
        return next((s for s in self.servers() if s.get("name") == name), None)

    def require_server(self, name: str) -> dict[str, Any]:
        """Poll until a server named ``name`` exists; return its config."""
        return self.wait(lambda: self.find_server(name), what=f"the server {name!r}")

    def server_status(self, server_id: str) -> Optional[str]:
        """The runtime status of a server (``running`` / ``stopped`` / …)."""
        states = self.driver.get_state("embeddedServerStates") or {}
        entry = states.get(server_id)
        return entry.get("status") if entry else None

    def server_running(self, server_id: str) -> bool:
        return self.server_status(server_id) == "running"

    def _server_state(self, server_id: str) -> dict[str, Any]:
        states = self.driver.get_state("embeddedServerStates") or {}
        return states.get(server_id) or {}

    def _started(self, server_id: str, *, was_error: bool) -> bool:
        """``running`` → True. A start that ends in ``error`` fails at once with
        the app's reason instead of timing out with none (#6353); an ``error``
        left over from an earlier start (``was_error``) is waited past."""
        entry = self._server_state(server_id)
        assert was_error or entry.get("status") != "error", (
            f"server {server_id} failed to start: {entry.get('error')}"
        )
        return entry.get("status") == "running"

    # ── Dialog / CRUD ────────────────────────────────────────────────────────
    def open_new_editor(self, proto: str = "http") -> None:
        """Open the editor tab of a new file server and wait for its name field."""
        self.open_services_sidebar()
        self.choose_new_service(f"server-{proto}")
        self.wait(lambda: self.driver.exists(self.DIALOG_NAME), what="the file server editor")

    def fill_editor(
        self,
        name: str,
        *,
        root: Optional[str] = None,
        port: Optional[int] = None,
        description: Optional[str] = None,
    ) -> None:
        """Fill the (already-open) file server editor. Does not submit.

        ``root`` defaults to a fresh served folder (:func:`served_folder`).
        """
        root = root if root is not None else str(served_folder())
        self.driver.type(self.DIALOG_NAME, name)
        if description is not None:
            self.driver.type("server-dialog-description", description)
        if self.driver.get_attribute(self.BIND_HERE, "aria-checked") != "true":
            # A server for devices starts with nobody chosen (#6076).
            self.driver.click(self.BIND_HERE)
        self.driver.type(self.DIALOG_ROOT, root)
        if port is not None:
            self.driver.type(self.DIALOG_PORT, str(port))

    def create_server(
        self,
        name: str,
        *,
        proto: str = "http",
        root: Optional[str] = None,
        port: Optional[int] = None,
        description: Optional[str] = None,
    ) -> dict[str, Any]:
        """Create a server through its editor and return its persisted config."""
        self.open_new_editor(proto)
        self.fill_editor(name, root=root, port=port, description=description)
        self.driver.click(self.DIALOG_SAVE)
        return self.require_server(name)

    def start_server(self, server_id: str) -> None:
        """Click Start and wait for the server to report ``running``."""
        was_error = self._server_state(server_id).get("status") == "error"
        self.driver.click(f"server-start-{server_id}")
        self.wait(
            lambda: self._started(server_id, was_error=was_error), what="the server to start"
        )

    #: The stop/restart confirmation, asked while someone is connected (#6068).
    LIFECYCLE_DIALOG = "confirm-service-lifecycle-dialog"
    LIFECYCLE_CONFIRM = "confirm-service-lifecycle-confirm"

    def _stopped(self, server_id: str) -> bool:
        """Whether the server left ``running``, answering the stop confirmation.

        A stop asks first while someone is connected (#6068), as a TFTP server
        reports right after a download. Left unanswered, the dialog stays open
        over the sidebar and every later test fails on its overlay (#6424).
        """
        if self.driver.exists(self.LIFECYCLE_CONFIRM):
            self.driver.click(self.LIFECYCLE_CONFIRM)
        return not self.server_running(server_id)

    def stop_server(self, server_id: str) -> None:
        """Click Stop and wait for the server to leave ``running``."""
        self.driver.click(f"server-stop-{server_id}")
        self.wait(lambda: self._stopped(server_id), what="the server to stop")

    def _confirm_delete(self) -> None:
        """Answer the delete-service confirmation dialog (#1393).

        Both the row's "…" menu item ``server-delete-*`` and the context-menu
        ``ctx-delete-*`` item now only *arm* a confirm dialog; without clicking
        its confirm button the delete never reaches the backend, which surfaced as
        a silent timeout on the now-live nightly lane (#2670).
        """
        self.wait(
            lambda: self.driver.exists(self.DELETE_CONFIRM),
            what="the delete-service confirm dialog",
        )
        self.driver.click(self.DELETE_CONFIRM)

    def delete_server(self, server_id: str, name: str) -> None:
        """Delete a server and wait for it to vanish from the store."""
        self.open_server_menu(server_id)
        self.driver.click(f"ctx-delete-{server_id}")
        self._confirm_delete()
        self.wait(lambda: self.find_server(name) is None, what="the server to be deleted")

    # ── Per-server right-click context menu ──────────────────────────────────
    def open_server_menu(self, server_id: str) -> None:
        """Right-click a server row and wait for its context menu (issue #965).

        ``ServiceListItem`` wraps each row in a Radix context menu that mirrors
        the inline action buttons under ``ctx-*-${id}`` testids. We wait for the
        Edit item — present in every state — so the menu is confirmed open before
        any action is selected.
        """
        self.driver.context_menu(f"server-item-{server_id}")
        self.wait(
            lambda: self.driver.exists(f"ctx-edit-{server_id}"),
            what="the server context menu",
        )

    def ctx_start_server(self, server_id: str) -> None:
        """Start a server via its context menu; wait for it to report ``running``."""
        self.open_server_menu(server_id)
        self.driver.click(f"ctx-start-{server_id}")
        self.wait(lambda: self.server_running(server_id), what="the server to start")

    def ctx_stop_server(self, server_id: str) -> None:
        """Stop a server via its context menu; wait for it to leave ``running``."""
        self.open_server_menu(server_id)
        self.driver.click(f"ctx-stop-{server_id}")
        self.wait(lambda: self._stopped(server_id), what="the server to stop")

    def ctx_delete_server(self, server_id: str, name: str) -> None:
        """Delete a server via its context menu; wait for it to vanish from store."""
        self.open_server_menu(server_id)
        self.driver.click(f"ctx-delete-{server_id}")
        self._confirm_delete()
        self.wait(lambda: self.find_server(name) is None, what="the server to be deleted")

    # ── Activity (#6028, slice 9) ────────────────────────────────────────────
    #: The Activity of a service, the second sub-tab of its editor.
    ACTIVITY_VIEW = "service-activity"
    ACTIVITY_STATE = "service-activity-state"

    def open_server_activity(self, server_id: str) -> None:
        """Open a server's Activity from its context menu and wait for it."""
        self.open_server_menu(server_id)
        self.driver.click(f"ctx-activity-{server_id}")
        self.wait(lambda: self.driver.exists(self.ACTIVITY_VIEW), what="the server's Activity")

    def activity_events(self) -> list[str]:
        """The lines of what happened, the newest first (empty when none yet)."""
        lines: list[str] = []
        while self.driver.exists(f"service-activity-event-{len(lines)}"):
            lines.append(self.driver.get_text(f"service-activity-event-{len(lines)}").strip())
        return lines

    # ── Cleanup ──────────────────────────────────────────────────────────────
    def cleanup_all_servers(self) -> None:
        """Stop and delete every embedded server (between-test hygiene)."""
        for server in self.servers():
            server_id, name = server["id"], server["name"]
            if self.server_running(server_id):
                try:
                    self.stop_server(server_id)
                except Exception:  # noqa: BLE001 — best-effort teardown
                    pass
            try:
                self.delete_server(server_id, name)
            except Exception:  # noqa: BLE001 — best-effort teardown
                pass

    # ── Helpers ──────────────────────────────────────────────────────────────
    @staticmethod
    def free_port(proto: str = "http") -> int:
        """Pick a currently-free localhost port for a ``proto`` server to bind.

        TFTP listens on UDP, so its port is picked with a UDP socket. Windows
        keeps separate excluded port ranges per protocol, and a port that is free
        for TCP can be reserved for UDP: the server then fails with os error
        10013 (nightly 47284460730, #6353).
        """
        kind = socket.SOCK_DGRAM if proto == "tftp" else socket.SOCK_STREAM
        with socket.socket(socket.AF_INET, kind) as sock:
            sock.bind(("127.0.0.1", 0))
            return sock.getsockname()[1]
