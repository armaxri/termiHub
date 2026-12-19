import {
  Plus,
  RefreshCw,
  Terminal,
  Upload,
  FolderPlus,
  Unplug,
  Plug,
  Power,
  ArrowUpCircle,
  ShieldCheck,
} from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { MenuItem, MenuSeparator, MoveMenuItems } from "@/components/ui";
import { DeleteMenuItem, EditMenuItem } from "@/components/ui/RowMenuItems";
import { RemoteAgentDefinition } from "@/types/connection";
import { AgentNewSerialSessionItem } from "../AgentNewSerialSessionItem";
import { FolderTreeMenuItems } from "../FolderTreeMenu";
import { t } from "@/i18n/catalog";
import { connectionVerb } from "@/utils/connectionStateCopy";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { AgentHeaderActions, AgentHeaderView } from "./agentHeaderTypes";

/** Props of {@link AgentHeaderMenuItems}. */
export interface AgentHeaderMenuItemsProps {
  agent: RemoteAgentDefinition;
  view: AgentHeaderView;
  actions: AgentHeaderActions;
  /** Which of the row's two menus shows the items: only their test hooks differ. */
  menu: "context" | "dropdown";
}

const NO_SERIAL_PORTS: string[] = [];

/**
 * The agent header's one item list (#8251): right-click, its "…" and
 * Shift+F10 show the same items. What the agent offers in its current state
 * (Abort, Stop reconnecting, Connect / Set up, or a connected agent's
 * actions), then Move up / down, Edit and Delete. The two menus keep their
 * own test hooks (`context-agent-*`, `agent-*-<id>`).
 */
export function AgentHeaderMenuItems({ agent, view, actions, menu }: AgentHeaderMenuItemsProps) {
  const {
    isConnected,
    isConnecting,
    isReconnecting,
    setupPhase,
    canUpdateAgent,
    canReplaceUnverified,
    canMoveUp,
    canMoveDown,
    hasFolders,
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
    setAllFoldersExpanded,
  } = actions;
  /** The item's test hook in this menu: `context-agent-<name>` or `agent-<name>-<id>`. */
  const tid = (name: string) =>
    menu === "context" ? `context-agent-${name}` : `agent-${name}-${agent.id}`;
  // An Unverified agent can be replaced, connected or not (#7880).
  const replaceItem = (
    <MenuItem
      onSelect={() => openSetupDialog("replace", "github")}
      data-testid={tid("replace-unverified")}
    >
      <ShieldCheck size={ICON_SIZE.sm} />
      {t("agent.replaceUnverified.label")}
    </MenuItem>
  );
  return (
    <>
      {isConnecting ? (
        // A connecting agent is no longer a dead-end: offer Abort, which
        // aborts the in-flight handshake (#1235; one verb, #7125).
        <MenuItem onSelect={() => void handleCancelConnect()} data-testid={tid("cancel-connect")}>
          <MEANING_ICONS.stop size={ICON_SIZE.sm} />
          {connectionVerb("abort")}
        </MenuItem>
      ) : isReconnecting ? (
        // A reconnecting agent refuses Shut down and Running sessions…, and
        // its sessions cannot do anything until the link is back: offer only
        // Stop reconnecting, besides Edit and Delete below (#7125).
        <MenuItem
          onSelect={() => void handleStopReconnecting()}
          data-testid={tid("stop-reconnecting")}
        >
          <MEANING_ICONS.stop size={ICON_SIZE.sm} />
          {connectionVerb("stopReconnecting")}
        </MenuItem>
      ) : !isConnected ? (
        <>
          <MenuItem
            onSelect={handleConnect}
            // A setup still installs it: its path is stored when it is done (#5518).
            disabled={setupPhase === "installing"}
            data-testid={tid("connect")}
          >
            <Plug size={ICON_SIZE.sm} />
            Connect
          </MenuItem>
          <MenuItem onSelect={() => openSetupDialog()} data-testid={tid("setup")}>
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
            data-testid={tid("disconnect")}
          >
            {t("agent.disconnect.label")}
          </MenuItem>
          <MenuItem
            onSelect={requestShutdown}
            icon={<Power size={ICON_SIZE.sm} />}
            data-testid={tid("shutdown")}
          >
            {t("agent.shutdown.label")}
          </MenuItem>
          <MenuItem onSelect={handleRefresh} data-testid={tid("refresh")}>
            <RefreshCw size={ICON_SIZE.sm} />
            Refresh sessions
          </MenuItem>
          <MenuItem onSelect={() => setRunningSessionsOpen(true)} data-testid={tid("running-sessions")}>
            <Terminal size={ICON_SIZE.sm} />
            Running sessions…
          </MenuItem>
          {canUpdateAgent && (
            <MenuItem onSelect={() => void handleOpenUpdate()} data-testid={tid("update")}>
              <ArrowUpCircle size={ICON_SIZE.sm} />
              Update agent…
            </MenuItem>
          )}
          {canReplaceUnverified && replaceItem}
          <MenuSeparator />
          <MenuItem onSelect={handleNewShellSession} data-testid={tid("new-shell")}>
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
          <MenuItem onSelect={() => handleNewConnection(null)} data-testid={tid("new-connection")}>
            <Plus size={ICON_SIZE.sm} />
            New connection
          </MenuItem>
          <MenuItem
            onSelect={() => {
              newFolderMenu.request();
              // The input renders inside the agent's children, so open it.
              if (!agent.isExpanded) toggleRemoteAgent(agent.id);
            }}
            data-testid={tid("new-folder")}
          >
            <FolderPlus size={ICON_SIZE.sm} />
            New folder
          </MenuItem>
          {/* The folder tree's tools, as in every foldered list (#7907, #7986). The
              agent keeps its folders in name order (#7496): no Sort by name. */}
          <FolderTreeMenuItems
            testIdPrefix={menu === "context" ? "context-agent" : `agent-${agent.id}`}
            hasFolders={hasFolders}
            onCollapseAll={() => setAllFoldersExpanded(false)}
            onExpandAll={() => setAllFoldersExpanded(true)}
          />
        </>
      )}
      {onMoveBy && (
        <>
          <MenuSeparator />
          <MoveMenuItems
            onMove={(delta) => onMoveBy(agent.id, delta)}
            canMoveUp={canMoveUp}
            canMoveDown={canMoveDown}
            testIdOf={(d) => tid(`move-${d}`)}
          />
        </>
      )}
      <MenuSeparator />
      <EditMenuItem onSelect={() => openConnectionEditorTab(agent.id)} testId={tid("edit")} />
      <DeleteMenuItem onSelect={() => setConfirmingDelete(true)} testId={tid("delete")} />
    </>
  );
}
