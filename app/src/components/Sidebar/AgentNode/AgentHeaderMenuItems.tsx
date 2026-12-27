import { FolderPlus, ShieldCheck } from "lucide-react";
import { MenuItem, MenuSeparator, MoveMenuItems } from "@/components/ui";
import { DeleteMenuItem, EditMenuItem, RenameMenuItem } from "@/components/ui/RowMenuItems";
import { RemoteAgentDefinition } from "@/types/connection";
import { AgentNewSerialSessionItem } from "../AgentNewSerialSessionItem";
import { FolderTreeMenuItems } from "../FolderTreeMenu";
import { t } from "@/i18n/catalog";
import { openAgentCrashReports } from "@/components/Diagnostics/diagnosticsDialogStore";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { RowReasonMenuItems } from "../RowReasonLine";
import type { AgentHeaderActions, AgentHeaderView } from "./agentHeaderTypes";
import {
  AGENT_CONNECTED_ITEMS,
  AGENT_ROW_ACTIONS,
  UPDATE_AGENT_FIRST,
  agentMenuConnectKind,
  type AgentMenuItemSpec,
  type AgentRowActionKind,
} from "./agentRowAction";

/** Every item of the agent header's menu, by its test-hook name. */
export const AGENT_MENU_ITEMS = [
  "replace-unverified",
  "cancel-connect",
  "stop-reconnecting",
  "connect",
  "setup",
  "new-shell",
  "new-connection",
  "new-folder",
  "running-sessions",
  "refresh",
  "crash-reports",
  "update",
  "disconnect",
  "shutdown",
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

/** Why Connect is off while a setup still installs the agent (#5518). */
export const AGENT_SETUP_INSTALLING = "Wait for the setup to finish installing the agent";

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
 * (#8268); Replace with verified agent… for an unverified install (#8468).
 * Then the work, the safe and frequent items (#8522): New shell session, New
 * serial session, New connection, New folder and the folder tools; then
 * Running sessions…, Refresh sessions, Crash reports… (#9170) and Update
 * agent…; then its lifecycle,
 * Disconnect and the destructive Shut down agent…, in a group of their own.
 * The two menus keep their own test hooks (`context-agent-*`, `agent-*-<id>`).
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
    reasonSteps,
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
    takeReasonStep,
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
    disabledReason?: string | null,
    description?: string
  ) => {
    const { label, Icon } = AGENT_ROW_ACTIONS[kind];
    const name: AgentMenuItem = kind === "reconnect" ? "connect" : kind;
    return (
      <MenuItem
        key={kind}
        onSelect={() => void run()}
        disabledReason={disabledReason}
        icon={<Icon size={ICON_SIZE.sm} />}
        description={description}
        data-testid={tid(name)}
      >
        {label}
      </MenuItem>
    );
  };
  /** A connected agent's own item: its words and glyph from {@link AGENT_CONNECTED_ITEMS}. */
  const connectedItem = (
    key: keyof typeof AGENT_CONNECTED_ITEMS,
    name: AgentMenuItem,
    run: () => void,
    opts: { disabledReason?: string | null; description?: string } = {}
  ) => {
    const spec: AgentMenuItemSpec = AGENT_CONNECTED_ITEMS[key];
    return (
      <MenuItem
        onSelect={run}
        disabledReason={opts.disabledReason}
        icon={<spec.Icon size={ICON_SIZE.sm} />}
        description={opts.description ?? spec.description}
        data-testid={tid(name)}
      >
        {spec.label}
      </MenuItem>
    );
  };
  // The agent does not work until it is updated (#8268): what needs it waits, and says why.
  const waitsForUpdate = updateRequired ? UPDATE_AGENT_FIRST : undefined;
  // A setup still installs it: its path is stored when it is done (#5518).
  const connectItem = actionItem(
    agentMenuConnectKind(view),
    handleConnect,
    setupPhase === "installing" ? AGENT_SETUP_INSTALLING : null
  );
  const setupItem = actionItem("setup", () => openSetupDialog());
  // The steps of the lines and strips under the row, after the state action
  // (#9338, #9377): Show error, Ping host, the update strip's, … Their own
  // buttons are pointer-only in the tree.
  const reasonItems = reasonSteps && reasonSteps.length > 0 && takeReasonStep && (
    <RowReasonMenuItems
      steps={reasonSteps}
      onStep={takeReasonStep}
      testIdOf={(step) =>
        menu === "context" ? `context-agent-step-${step}` : `agent-step-${step}-${agent.id}`
      }
    />
  );
  return (
    <>
      {isConnecting || isReconnecting ? (
        // A connecting agent is no dead end: Abort (#1235; one verb, #7125).
        // A reconnecting one refuses Shut down and Running sessions…, and its
        // sessions cannot do anything until the link is back: only Stop
        // reconnecting, besides Edit and Delete below (#7125).
        <>
          {actionItem(
            isConnecting ? "cancel-connect" : "stop-reconnecting",
            isConnecting ? handleCancelConnect : handleStopReconnecting
          )}
          {reasonItems}
        </>
      ) : !isConnected ? (
        // The row's action first, named and drawn as on the row (#8257):
        // Reconnect after a failure, Connect, or Set up agent… on a host
        // without one; then the other of Connect and Set up.
        <>
          {rowPresentation.action === "setup" ? [setupItem, connectItem] : [connectItem, setupItem]}
          {reasonItems}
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
          {reasonItems && (
            // The steps of the strips under the row (#9377): the update
            // strip's and the root-service strip's, whose buttons are
            // pointer-only in the tree.
            <>
              {reasonItems}
              <MenuSeparator />
            </>
          )}
          {/* The work first (#8522): new sessions, then new connections and
              folders. */}
          {connectedItem("newShell", "new-shell", handleNewShellSession, {
            disabledReason: waitsForUpdate,
            description: waitsForUpdate,
          })}
          {!updateRequired && (
            <AgentNewSerialSessionItem
              agentId={agent.id}
              agentName={agent.name}
              snapshot={agent.capabilities?.availableSerialPorts ?? NO_SERIAL_PORTS}
              canRescan={agent.capabilities?.serialPortRescan === true}
              onSelectPort={handleNewSerialSession}
            />
          )}
          <MenuSeparator />
          {actionItem(
            "new-connection",
            () => handleNewConnection(null),
            waitsForUpdate,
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
          <MenuSeparator />
          {/* What runs on the agent, and its update (#8522). */}
          {connectedItem("runningSessions", "running-sessions", () => setRunningSessionsOpen(true))}
          {connectedItem("refresh", "refresh", handleRefresh)}
          {connectedItem("crashReports", "crash-reports", () => openAgentCrashReports(agent.id))}
          {canUpdateAgent && !updateRequired && actionItem("update", handleOpenUpdate)}
          <MenuSeparator />
          {/* Its lifecycle last, before the shared tail (#8522): Disconnect,
              then the destructive Shut down agent…. */}
          {connectedItem("disconnect", "disconnect", handleDisconnectFromMenu)}
          {connectedItem("shutdown", "shutdown", requestShutdown)}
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
