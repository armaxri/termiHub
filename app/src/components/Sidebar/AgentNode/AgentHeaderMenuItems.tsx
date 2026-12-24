import { RefreshCw, Terminal, FolderPlus, Power, ShieldCheck } from "lucide-react";
import { MenuItem, MenuSeparator, MoveMenuItems } from "@/components/ui";
import { DeleteMenuItem, EditMenuItem, RenameMenuItem } from "@/components/ui/RowMenuItems";
import { RemoteAgentDefinition } from "@/types/connection";
import { AgentNewSerialSessionItem } from "../AgentNewSerialSessionItem";
import { FolderTreeMenuItems } from "../FolderTreeMenu";
import { t } from "@/i18n/catalog";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { AgentHeaderActions, AgentHeaderView } from "./agentHeaderTypes";
import {
  AGENT_ROW_ACTIONS,
  UPDATE_AGENT_FIRST,
  agentMenuConnectKind,
  type AgentRowActionKind,
} from "./agentRowAction";

/** Every item of the agent header's menu, by its test-hook name. */
export const AGENT_MENU_ITEMS = [
  "replace-unverified",
  "cancel-connect",
  "stop-reconnecting",
  "connect",
  "setup",
  "disconnect",
  "shutdown",
  "refresh",
  "running-sessions",
  "update",
  "new-shell",
  "new-connection",
  "new-folder",
  "move-up",
  "move-down",
  "edit",
  "rename",
  "delete",
] as const;
type AgentMenuItem = (typeof AGENT_MENU_ITEMS)[number];

/** The items whose "…" menu id would repeat the row action's (`agent-connect-<id>`, …). */
const ROW_ACTION_NAMES: ReadonlySet<AgentMenuItem> = new Set<AgentMenuItem>([
  "connect",
  "cancel-connect",
  "stop-reconnecting",
  "setup",
  "new-connection",
]);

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
 * (Abort, Stop reconnecting, Reconnect or Connect and Set up, or a connected
 * agent's actions; each state action named and drawn as the row's, #8257),
 * then Move up / down, Edit, Rename (F2, #8468) and Delete. A connected
 * agent leads with the fix for its mark: Update agent… when it needs an
 * update before it works, and its new sessions and connections wait for it
 * (#8268); Replace with verified agent… for an unverified install (#8468). The two menus keep their
 * own test hooks (`context-agent-*`, `agent-*-<id>`).
 */
export function AgentHeaderMenuItems({ agent, view, actions, menu }: AgentHeaderMenuItemsProps) {
  const {
    isConnected,
    isConnecting,
    isReconnecting,
    setupPhase,
    canUpdateAgent,
    updateRequired,
    canReplaceUnverified,
    canMoveUp,
    canMoveDown,
    hasFolders,
    rowPresentation,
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
    startRename,
    setConfirmingDelete,
    setAllFoldersExpanded,
  } = actions;
  /**
   * The item's test hook in this menu: `context-agent-<name>` in the context
   * menu, `agent-<name>-<id>` in the "…" menu, or `agent-menu-<name>-<id>`
   * where that would repeat the row action's id.
   */
  const tid = (name: AgentMenuItem) => {
    const contextTestId = `context-agent-${name}`;
    if (menu === "context") return contextTestId;
    return ROW_ACTION_NAMES.has(name)
      ? `agent-menu-${name}-${agent.id}`
      : `agent-${name}-${agent.id}`;
  };
  // An Unverified agent can be replaced, connected or not (#7880).
  const replaceItem = (
    <MenuItem
      onSelect={() => openSetupDialog("replace", "github")}
      icon={<ShieldCheck size={ICON_SIZE.sm} />}
      data-testid={tid("replace-unverified")}
    >
      {t("agent.replaceUnverified.label")}
    </MenuItem>
  );
  /** A state action's item: its name and glyph as on the row (#8257). */
  const actionItem = (
    kind: AgentRowActionKind,
    run: () => void | Promise<void>,
    disabled?: boolean,
    description?: string
  ) => {
    const { label, Icon } = AGENT_ROW_ACTIONS[kind];
    const name: AgentMenuItem = kind === "reconnect" ? "connect" : kind;
    return (
      <MenuItem
        key={kind}
        onSelect={() => void run()}
        disabled={disabled}
        icon={<Icon size={ICON_SIZE.sm} />}
        description={description}
        data-testid={tid(name)}
      >
        {label}
      </MenuItem>
    );
  };
  // The agent does not work until it is updated (#8268): what needs it waits, and says why.
  const waitsForUpdate = updateRequired ? UPDATE_AGENT_FIRST : undefined;
  // A setup still installs it: its path is stored when it is done (#5518).
  const connectItem = actionItem(
    agentMenuConnectKind(view),
    handleConnect,
    setupPhase === "installing"
  );
  const setupItem = actionItem("setup", () => openSetupDialog());
  return (
    <>
      {isConnecting || isReconnecting ? (
        // A connecting agent is no dead end: Abort (#1235; one verb, #7125).
        // A reconnecting one refuses Shut down and Running sessions…, and its
        // sessions cannot do anything until the link is back: only Stop
        // reconnecting, besides Edit and Delete below (#7125).
        actionItem(
          isConnecting ? "cancel-connect" : "stop-reconnecting",
          isConnecting ? handleCancelConnect : handleStopReconnecting
        )
      ) : !isConnected ? (
        // The row's action first, named and drawn as on the row (#8257):
        // Reconnect after a failure, Connect, or Set up agent… on a host
        // without one; then the other of Connect and Set up.
        <>
          {rowPresentation.action === "setup" ? [setupItem, connectItem] : [connectItem, setupItem]}
          {canReplaceUnverified && replaceItem}
        </>
      ) : (
        <>
          {(updateRequired || canReplaceUnverified) && (
            // The fix for the row's mark first, then a separator: Update
            // agent… for one that needs it, named and drawn as on the row
            // (#8268); Replace with verified agent… for an unverified
            // install's warning (#8468).
            <>
              {updateRequired && actionItem("update", handleOpenUpdate)}
              {canReplaceUnverified && replaceItem}
              <MenuSeparator />
            </>
          )}
          <MenuItem
            onSelect={handleDisconnectFromMenu}
            icon={<MEANING_ICONS.disconnect size={ICON_SIZE.sm} />}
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
          <MenuItem
            onSelect={handleRefresh}
            icon={<RefreshCw size={ICON_SIZE.sm} />}
            data-testid={tid("refresh")}
          >
            Refresh sessions
          </MenuItem>
          <MenuItem
            onSelect={() => setRunningSessionsOpen(true)}
            icon={<Terminal size={ICON_SIZE.sm} />}
            data-testid={tid("running-sessions")}
          >
            Running sessions…
          </MenuItem>
          {canUpdateAgent && !updateRequired && actionItem("update", handleOpenUpdate)}
          <MenuSeparator />
          <MenuItem
            onSelect={handleNewShellSession}
            disabled={updateRequired}
            icon={<Terminal size={ICON_SIZE.sm} />}
            description={waitsForUpdate}
            data-testid={tid("new-shell")}
          >
            New shell session
          </MenuItem>
          {!updateRequired && (
            <AgentNewSerialSessionItem
              agentId={agent.id}
              snapshot={agent.capabilities?.availableSerialPorts ?? NO_SERIAL_PORTS}
              canRescan={agent.capabilities?.serialPortRescan === true}
              onSelectPort={handleNewSerialSession}
            />
          )}
          <MenuSeparator />
          {actionItem(
            "new-connection",
            () => handleNewConnection(null),
            updateRequired,
            waitsForUpdate
          )}
          <MenuItem
            onSelect={() => {
              newFolderMenu.request();
              // The input renders inside the agent's children, so open it.
              if (!agent.isExpanded) toggleRemoteAgent(agent.id);
            }}
            icon={<FolderPlus size={ICON_SIZE.sm} />}
            data-testid={tid("new-folder")}
          >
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
      {/* F2 renames in place, as on every row (#8468). */}
      <RenameMenuItem onSelect={startRename} testId={tid("rename")} />
      <DeleteMenuItem onSelect={() => setConfirmingDelete(true)} testId={tid("delete")} />
    </>
  );
}
