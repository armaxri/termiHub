import type React from "react";
import { Button, Tooltip } from "@/components/ui";
import { RemoteAgentDefinition } from "@/types/connection";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import type { AgentHeaderActions, AgentHeaderView } from "./agentHeaderTypes";
import {
  AGENT_ROW_ACTIONS,
  UPDATE_REQUIRED_REASON,
  agentRowActionKind,
  type AgentRowActionKind,
} from "./agentRowAction";

/** What the agent header's one hover action is: its words, glyph, hook and deed. */
interface AgentAction {
  /** Its name, from {@link AGENT_ROW_ACTIONS}: the menu item says the same. */
  name: string;
  /** Its tooltip: the name, and why after a failure. */
  tooltip: string;
  icon: React.ReactNode;
  testId: string;
  run: () => void | Promise<void>;
}

/** What each action does. */
function actionDeed(
  kind: AgentRowActionKind,
  actions: AgentHeaderActions
): () => void | Promise<void> {
  switch (kind) {
    case "cancel-connect":
      return actions.handleCancelConnect;
    case "stop-reconnecting":
      return actions.handleStopReconnecting;
    case "new-connection":
      return () => actions.handleNewConnection(null);
    case "update":
      return actions.handleOpenUpdate;
    case "reconnect":
    case "connect":
      return actions.handleConnect;
    case "setup":
      return () => actions.openSetupDialog();
  }
}

/**
 * The agent's one hover action for its state (#8251), as every row has one:
 * Abort while it connects (#1235), Stop reconnecting (#7125), Reconnect after
 * a failure (#1236), Connect (#5621), Set up agent on a host without one
 * (#5851), Update agent… on a connected agent that needs an update before it
 * works (#8268), or New connection once connected. A running setup offers none.
 * Its name and glyph come from {@link AGENT_ROW_ACTIONS}, as the menu's (#8257).
 */
function agentAction(
  agent: RemoteAgentDefinition,
  view: AgentHeaderView,
  actions: AgentHeaderActions
): AgentAction | null {
  const kind = agentRowActionKind(view);
  if (kind === null) return null;
  // Only without a reason line offering the same (#6721).
  if (kind === "setup" && view.reasonOffersSetup) return null;
  const { label, Icon, testId } = AGENT_ROW_ACTIONS[kind];
  // A failure's tooltip carries the stored last error, so the user learns why.
  // A required update's tooltip says why the update is the next step (#8268).
  const tooltip =
    kind === "reconnect" && agent.lastError
      ? `${label} — ${agent.lastError}`
      : kind === "update"
        ? `${label} — ${UPDATE_REQUIRED_REASON}`
        : label;
  return {
    name: label,
    tooltip,
    icon: <Icon size={ROW_ACTION_ICON_SIZE} />,
    testId: testId(agent.id),
    run: actionDeed(kind, actions),
  };
}

/** Props of {@link AgentHeaderAction}. */
export interface AgentHeaderActionProps {
  agent: RemoteAgentDefinition;
  view: AgentHeaderView;
  actions: AgentHeaderActions;
}

/**
 * The agent header's hover action button, the shared row action (#8251):
 * revealed with the "…" on hover, focus and selection, pointer-only as a
 * connection's Connect is; the menu and the row's keys reach the same deed.
 */
export function AgentHeaderAction({ agent, view, actions }: AgentHeaderActionProps) {
  const action = agentAction(agent, view, actions);
  if (!action) return null;
  return (
    <Tooltip content={action.tooltip} side="top">
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        className={`connection-tree__connect ${rowActionsClassName()}`}
        aria-label={action.name}
        aria-hidden="true"
        tabIndex={-1}
        data-testid={action.testId}
        icon={action.icon}
        onClick={(e) => {
          e.stopPropagation();
          return action.run();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      />
    </Tooltip>
  );
}
