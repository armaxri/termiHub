"""Focused, composable UI-helper mixins for system-test suites (issue #831).

``SystemTest`` is a thin base (lifecycle + ``wait`` + ``delay4user``). Each suite
opts into exactly the concerns it drives by mixing in the relevant ``*Ui``
classes ahead of ``SystemTest`` in the MRO, e.g.::

    class TestX(ConnectionsUi, TabsUi, SystemTest):
        ...

Mixin → concern:

- :class:`TerminalUi`        — create a terminal, run commands, poll output
- :class:`TabsUi`            — enumerate / find / switch / close tabs
- :class:`LayoutUi`          — split-leaf count + sidebar visibility toggle
- :class:`SidebarUi`         — switch the activity-bar sidebar *view*
- :class:`ConnectionsUi`     — connection editor + connection-list flows
- :class:`FavoritesUi`       — star / unstar a connection, read the Favorites group and the disk
- :class:`BulkEditUi`        — select neighbouring connections, "Edit N connections…", Undo
- :class:`ConfigRecoveryUi`  — corrupt a config file, restart, inspect recovery
- :class:`CredentialStoreUi` — switch/unlock the master-password credential store
- :class:`CrashReportUi`     — seed crash reports, drive the local/agent crash notices
- :class:`PasswordPromptUi`  — the SSH password-prompt modal
- :class:`SshUi`             — the one-call password-SSH connect flow
- :class:`JumpHostUi`        — the editor's Jump Host section (inline ProxyJump hops)
- :class:`MonitoringUi`      — remote system-monitoring status bar
- :class:`SftpUi`            — the SFTP file browser
- :class:`FilesUi`           — the local file browser (path, rows, create, navigate)
- :class:`TransferPaneUi`    — the transfer view's panes (find / filter / refresh rows)
- :class:`EditorUi`          — the Monaco file editor + status-bar controls
- :class:`SettingsUi`        — the Settings editor
- :class:`ManualUi`          — operator prompts for guided-manual tests (#914)
- :class:`NetworkToolsUi`    — the Network Tools sidebar + diagnostic panels
- :class:`PluginsUi`         — seed a frontend plugin on disk + the frontend gate
- :class:`AgentUi`           — remote-agent create / connect / error dialog / setup
- :class:`AutomationSidebarUi` — the Automations sidebar (find / create / run / row menu / sections)
- :class:`WorkflowUi`        — the step-by-step automation editor (author / run)
- :class:`RemoteDesktopUi`   — VNC/RDP tab: create, overlays, resolution, canvas pixels
- :class:`WindowsUi`         — multi-window: open / move a tab into / close a native window
- :class:`OsInputUi`         — real OS keys / clicks / drags aimed at the test instance's PID
- :class:`OsDropUi`          — synthetic Tauri OS file-drop events aimed at an element's box
- :class:`SessionLogUi`      — start / stop session logging, its toasts and the tab mark
- :class:`TerminalLinksUi`   — hover / Cmd+click links printed in a terminal (paths, OSC 8)

The plain name->element store lookups (``find_connection`` / ``find_folder`` /
testid helpers) stay functions so they remain unit-testable without an app.
"""

from __future__ import annotations

from .agent import AgentUi
from .bulk_edit import BulkEditUi
from .config_recovery import ConfigRecoveryUi
from .connections import ConnectionsUi
from .credential_store import CredentialStoreUi
from .diagnostics import CrashReportUi
from .editor import EditorUi
from .embedded_services import EmbeddedServicesUi
from .favorites import FavoritesUi
from .files import FilesUi, file_row_testid
from .jump_host import JumpHostUi
from .layout import LayoutUi
from .manual import ManualUi
from .os_drop import OsDropUi
from .os_input_ui import OsInputUi
from .lookups import (
    active_leaf,
    connection_item_testid,
    connections,
    find_connection,
    find_folder,
    find_leaf,
    folder_toggle_testid,
    folders,
    iter_tabs,
)
from .monitoring import MonitoringUi
from .network_tools import NetworkToolsUi
from .passwordprompt import PasswordPromptUi
from .plugins import PluginsUi
from .remote_desktop import RemoteDesktopUi
from .restart_restore import RestartRestoreUi
from .session_log import SessionLogUi
from .terminal_links import TerminalLinksUi
from .settings import SETTINGS_REGION, SettingsUi
from .shell_fs import ShellFsUi
from .sftp import SftpUi
from .sidebar import SidebarUi
from .ssh import SshUi
from .tabs import TabsUi
from .terminal import TerminalUi
from .transfer_view import TransferPaneUi, transfer_pane_row_testid
from .windows import WindowsUi
from .automation_sidebar import AutomationSidebarUi
from .workflow import WorkflowUi

__all__ = [
    "AgentUi",
    "BulkEditUi",
    "ConfigRecoveryUi",
    "ConnectionsUi",
    "CredentialStoreUi",
    "CrashReportUi",
    "TerminalUi",
    "TabsUi",
    "LayoutUi",
    "SidebarUi",
    "PasswordPromptUi",
    "SshUi",
    "JumpHostUi",
    "MonitoringUi",
    "SftpUi",
    "FavoritesUi",
    "FilesUi",
    "TransferPaneUi",
    "EditorUi",
    "SessionLogUi",
    "TerminalLinksUi",
    "SettingsUi",
    "SETTINGS_REGION",
    "ManualUi",
    "OsDropUi",
    "OsInputUi",
    "NetworkToolsUi",
    "PluginsUi",
    "RemoteDesktopUi",
    "RestartRestoreUi",
    "EmbeddedServicesUi",
    "ShellFsUi",
    "AutomationSidebarUi",
    "WorkflowUi",
    "WindowsUi",
    "connections",
    "find_connection",
    "folders",
    "find_folder",
    "connection_item_testid",
    "folder_toggle_testid",
    "file_row_testid",
    "transfer_pane_row_testid",
    "iter_tabs",
    "find_leaf",
    "active_leaf",
]
