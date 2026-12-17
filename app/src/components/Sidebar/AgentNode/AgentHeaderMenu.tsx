import {
  Plus,
  Pencil,
  Trash2,
  RefreshCw,
  Terminal,
  Upload,
  FolderPlus,
  XCircle,
  Unplug,
  Plug,
  Power,
  ArrowUpCircle,
  ArrowUp,
  ArrowDown,
  ShieldCheck,
} from "lucide-react";
import { moveShortcutHint } from "@/utils/connectionKeyboardMove";
import { ContextMenuContent, MenuItem, MenuSeparator } from "@/components/ui";
import { RemoteAgentDefinition } from "@/types/connection";
import { localKeyShortcut } from "@/services/localKeys";
import { AgentNewSerialSessionItem } from "../AgentNewSerialSessionItem";
import { t } from "@/i18n/catalog";
import { connectionVerb } from "@/utils/connectionStateCopy";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { AgentHeaderActions, AgentHeaderView } from "./agentHeaderTypes";

/** Props of {@link AgentHeaderMenu}. */
export interface AgentHeaderMenuProps {
  agent: RemoteAgentDefinition;
  view: AgentHeaderView;
  actions: AgentHeaderActions;
}

const NO_SERIAL_PORTS: string[] = [];

/**
 * The agent header's context menu: what the agent offers in its current state
 * (Abort, Stop reconnecting, Connect / Set up, or a connected agent's
 * actions), then Move up / down, Edit and Delete.
 */
export function AgentHeaderMenu({ agent, view, actions }: AgentHeaderMenuProps) {
  const {
    isConnected,
    isConnecting,
    isReconnecting,
    setupPhase,
    canUpdateAgent,
    canReplaceUnverified,
    canMoveUp,
    canMoveDown,
  } = view;
  const {
    toggleRemoteAgent,
    handleConnect,
    handleCancelConnect,
    handleStopReconnecting,
    openSetupDialog,
    handleNewConnection,
    newFolderMenu,
    handleRefresh,
    setRunningSessionsOpen,
    handleOpenUpdate,
    handleDisconnectFromMenu,
    requestShutdown,
    handleNewShellSession,
    handleNewSerialSession,
    onMoveBy,
    openConnectionEditorTab,
    setConfirmingDelete,
  } = actions;
  // An Unverified agent can be replaced, connected or not (#7880).
  const replaceItem = (
    <MenuItem
      onSelect={() => openSetupDialog("replace", "github")}
      data-testid="context-agent-replace-unverified"
    >
      <ShieldCheck size={ICON_SIZE.sm} />
      {t("agent.replaceUnverified.label")}
    </MenuItem>
  );
  return (
    <ContextMenuContent onCloseAutoFocus={newFolderMenu.onCloseAutoFocus}>
      {isConnecting ? (
        // A connecting agent is no longer a dead-end: offer Abort, which
        // aborts the in-flight handshake (#1235; one verb, #7125).
        <MenuItem
          onSelect={() => void handleCancelConnect()}
          data-testid="context-agent-cancel-connect"
        >
          <XCircle size={ICON_SIZE.sm} />
          {connectionVerb("abort")}
        </MenuItem>
      ) : isReconnecting ? (
        // A reconnecting agent refuses Shut down and Running sessions…, and
        // its sessions cannot do anything until the link is back: offer only
        // Stop reconnecting, besides Edit and Delete below (#7125).
        <MenuItem
          onSelect={() => void handleStopReconnecting()}
          data-testid="context-agent-stop-reconnecting"
        >
          <XCircle size={ICON_SIZE.sm} />
          {connectionVerb("stopReconnecting")}
        </MenuItem>
      ) : !isConnected ? (
        <>
          <MenuItem
            onSelect={handleConnect}
            // A setup still installs it: its path is stored when it is done (#5518).
            disabled={setupPhase === "installing"}
            data-testid="context-agent-connect"
          >
            <Plug size={ICON_SIZE.sm} />
            Connect
          </MenuItem>
          <MenuItem onSelect={() => openSetupDialog()} data-testid="context-agent-setup">
            <Upload size={ICON_SIZE.sm} />
            Set up agent…
          </MenuItem>
          {canReplaceUnverified && replaceItem}
        </>
      ) : (
        <>
          <MenuItem
            onSelect={handleDisconnectFromMenu}
            icon={<Unplug size={ICON_SIZE.sm} />}
            description={t("agent.disconnect.description")}
            data-testid="context-agent-disconnect"
          >
            {t("agent.disconnect.label")}
          </MenuItem>
          <MenuItem
            onSelect={requestShutdown}
            icon={<Power size={ICON_SIZE.sm} />}
            data-testid="context-agent-shutdown"
          >
            {t("agent.shutdown.label")}
          </MenuItem>
          <MenuItem onSelect={handleRefresh} data-testid="context-agent-refresh">
            <RefreshCw size={ICON_SIZE.sm} />
            Refresh sessions
          </MenuItem>
          <MenuItem
            onSelect={() => setRunningSessionsOpen(true)}
            data-testid="context-agent-running-sessions"
          >
            <Terminal size={ICON_SIZE.sm} />
            Running sessions…
          </MenuItem>
          {canUpdateAgent && (
            <MenuItem onSelect={() => void handleOpenUpdate()} data-testid="context-agent-update">
              <ArrowUpCircle size={ICON_SIZE.sm} />
              Update agent…
            </MenuItem>
          )}
          {canReplaceUnverified && replaceItem}
          <MenuSeparator />
          <MenuItem onSelect={handleNewShellSession} data-testid="context-agent-new-shell">
            <Terminal size={ICON_SIZE.sm} />
            New shell session
          </MenuItem>
          <AgentNewSerialSessionItem
            agentId={agent.id}
            snapshot={agent.capabilities?.availableSerialPorts ?? NO_SERIAL_PORTS}
            canRescan={agent.capabilities?.serialPortRescan === true}
            onSelectPort={handleNewSerialSession}
          />
          <MenuSeparator />
          <MenuItem
            onSelect={() => handleNewConnection(null)}
            data-testid="context-agent-new-connection"
          >
            <Plus size={ICON_SIZE.sm} />
            New connection
          </MenuItem>
          <MenuItem
            onSelect={() => {
              newFolderMenu.request();
              // The input renders inside the agent's children, so open it.
              if (!agent.isExpanded) toggleRemoteAgent(agent.id);
            }}
            data-testid="context-agent-new-folder"
          >
            <FolderPlus size={ICON_SIZE.sm} />
            New folder
          </MenuItem>
        </>
      )}
      {onMoveBy && (
        <>
          <MenuSeparator />
          <MenuItem
            disabled={!canMoveUp}
            onSelect={() => onMoveBy(agent.id, -1)}
            data-testid="context-agent-move-up"
          >
            <ArrowUp size={ICON_SIZE.sm} />
            Move up
            <span className="ui-menu__hint">{moveShortcutHint("Up")}</span>
          </MenuItem>
          <MenuItem
            disabled={!canMoveDown}
            onSelect={() => onMoveBy(agent.id, 1)}
            data-testid="context-agent-move-down"
          >
            <ArrowDown size={ICON_SIZE.sm} />
            Move down
            <span className="ui-menu__hint">{moveShortcutHint("Down")}</span>
          </MenuItem>
        </>
      )}
      <MenuSeparator />
      <MenuItem
        onSelect={() => openConnectionEditorTab(agent.id)}
        shortcut={localKeyShortcut("treeRow", "rename")}
        data-testid="context-agent-edit"
      >
        <Pencil size={ICON_SIZE.sm} />
        Edit
      </MenuItem>
      <MenuItem
        danger
        onSelect={() => setConfirmingDelete(true)}
        shortcut={localKeyShortcut("treeRow", "delete")}
        data-testid="context-agent-delete"
      >
        <Trash2 size={ICON_SIZE.sm} />
        Delete
      </MenuItem>
    </ContextMenuContent>
  );
}
