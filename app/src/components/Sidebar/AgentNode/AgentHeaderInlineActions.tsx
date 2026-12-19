import { Plus, RefreshCw, Upload, Plug } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button, Tooltip } from "@/components/ui";
import { RemoteAgentDefinition } from "@/types/connection";
import { AgentMoreMenu } from "../AgentMoreMenu";
import { connectionVerb } from "@/utils/connectionStateCopy";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import type { AgentHeaderActions, AgentHeaderView } from "./agentHeaderTypes";

/** Props of {@link AgentHeaderInlineActions}. */
export interface AgentHeaderInlineActionsProps {
  agent: RemoteAgentDefinition;
  view: AgentHeaderView;
  actions: AgentHeaderActions;
}

/**
 * The agent's actions as icons at its header row's end: Abort, Stop
 * reconnecting, Reconnect, Connect, Set up agent or the "Installing…" marker,
 * and "+" and "…" once connected (#5702 #5851).
 */
export function AgentHeaderInlineActions({ agent, view, actions }: AgentHeaderInlineActionsProps) {
  const {
    isConnected,
    isConnecting,
    isReconnecting,
    isDisconnected,
    rowPresentation,
    setupElapsed,
    reasonOffersSetup,
    canUpdateAgent,
    canReplaceUnverified,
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
    setAllFoldersExpanded,
  } = actions;
  return (
    <>
      {isConnecting && (
        // Inline Abort so a stuck connect is abortable without opening the
        // context menu (#1235).
        <div className="connection-list__group-actions connection-list__group-actions--inline">
          <Tooltip content={connectionVerb("abort")} side="top">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<MEANING_ICONS.stop size={ICON_SIZE.md} />}
              onClick={() => void handleCancelConnect()}
              aria-label={connectionVerb("abort")}
              data-testid={`agent-cancel-connect-${agent.id}`}
            />
          </Tooltip>
        </div>
      )}
      {isReconnecting && (
        // Inline Stop reconnecting (#7125): the verb the map gives a
        // running reconnect, as terminal and remote-desktop tabs offer.
        <div className="connection-list__group-actions connection-list__group-actions--inline">
          <Tooltip content={connectionVerb("stopReconnecting")} side="top">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<MEANING_ICONS.stop size={ICON_SIZE.md} />}
              onClick={() => void handleStopReconnecting()}
              aria-label={connectionVerb("stopReconnecting")}
              data-testid={`agent-stop-reconnecting-${agent.id}`}
            />
          </Tooltip>
        </div>
      )}
      {isDisconnected && rowPresentation.action === "reconnect" && (
        // First-class Reconnect after a failure, a drop or auto-reconnect
        // exhaustion (#1236). Its tooltip carries the stored last
        // error so the user learns *why* the agent went down; clicking re-runs the
        // normal connect path (disconnected → connecting). The async Button
        // gives pending/success feedback and a toast on failure. An icon,
        // so the agent's name keeps the row's width (#5851).
        // The tooltip shows on keyboard focus as on hover (#6526).
        <div className="connection-list__group-actions connection-list__group-actions--inline">
          <Tooltip
            content={agent.lastError ? `Reconnect — ${agent.lastError}` : "Reconnect"}
            side="top"
          >
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<RefreshCw size={ICON_SIZE.sm} />}
              onClick={handleConnect}
              aria-label="Reconnect"
              data-testid={`agent-reconnect-${agent.id}`}
            />
          </Tooltip>
        </div>
      )}
      {isDisconnected && rowPresentation.action === "connect" && (
        // Nothing has failed yet (never connected, or the user ended the
        // last connection): a plain Connect, not a Reconnect (#5621). An
        // icon with a tooltip, so it never cuts the name short (#5851).
        // A plug, as Connect is elsewhere: a triangle reads as Run.
        <div className="connection-list__group-actions connection-list__group-actions--inline">
          <Tooltip content="Connect" side="top">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<Plug size={ICON_SIZE.sm} />}
              onClick={handleConnect}
              aria-label="Connect"
              data-testid={`agent-connect-${agent.id}`}
            />
          </Tooltip>
        </div>
      )}
      {isDisconnected && rowPresentation.action === "installing" && (
        // A setup is installing the agent (#5906): say so in words, not
        // only with the busy dot, and offer no action meanwhile.
        <span className="connection-list__group-status">
          <span data-testid={`agent-installing-${agent.id}`}>Installing…</span>
          {setupElapsed && (
            <span
              className="connection-list__group-status-elapsed"
              data-testid={`agent-installing-elapsed-${agent.id}`}
            >
              {` ${setupElapsed.elapsed}`}
            </span>
          )}
        </span>
      )}
      {isDisconnected && rowPresentation.action === "setup" && !reasonOffersSetup && (
        // The host has no agent yet (#5851): the next step, not a retry.
        // Only without a reason line saying the same (#6721).
        <div className="connection-list__group-actions connection-list__group-actions--inline">
          <Tooltip content={`Set up the agent on ${agent.config.host}`} side="top">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<Upload size={ICON_SIZE.sm} />}
              onClick={() => openSetupDialog()}
              aria-label="Set up agent"
              data-testid={`agent-setup-${agent.id}`}
            />
          </Tooltip>
        </div>
      )}
      {isConnected && (
        // A connected agent's actions: "+" and one "…" menu, on the
        // name row, so four bare icons no longer take a row of their
        // own (#5851). The "…" is muted at rest, not hidden until a
        // hover, so the agent's menu is there to find (#7548); the "+"
        // shows on hover and focus through the shared row-action reveal,
        // like every other row's inline action, and a narrow row gives
        // its room to the name at rest (#8042). Both are the shared
        // row-action size, as the connection tree's rows' (#8050).
        <div className="connection-list__group-actions connection-list__group-actions--inline connection-list__group-actions--muted">
          <span className={`${rowActionsClassName()} connection-list__group-new`}>
            <Tooltip content="New connection" side="top">
              <Button
                variant="ghost"
                size={ROW_ACTION_BUTTON_SIZE}
                iconOnly
                icon={<Plus size={ROW_ACTION_ICON_SIZE} />}
                onClick={() => handleNewConnection(null)}
                aria-label="New connection"
                data-testid={`agent-new-connection-${agent.id}`}
              />
            </Tooltip>
          </span>
          <AgentMoreMenu
            agentId={agent.id}
            agentName={agent.name}
            canUpdate={canUpdateAgent}
            canReplaceUnverified={canReplaceUnverified}
            onReplaceUnverified={() => openSetupDialog("replace", "github")}
            onNewFolder={() => {
              newFolderMenu.request();
              if (!agent.isExpanded) toggleRemoteAgent(agent.id);
            }}
            onRefresh={handleRefresh}
            onRunningSessions={() => setRunningSessionsOpen(true)}
            onUpdate={() => void handleOpenUpdate()}
            onDisconnect={handleDisconnectFromMenu}
            onShutdown={requestShutdown}
            onCloseAutoFocus={newFolderMenu.onCloseAutoFocus}
            hasFolders={hasFolders}
            onSetAllFoldersExpanded={setAllFoldersExpanded}
          />
        </div>
      )}
    </>
  );
}
