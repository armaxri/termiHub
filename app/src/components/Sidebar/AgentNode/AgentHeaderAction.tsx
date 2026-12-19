import type React from "react";
import { Plus, RefreshCw, Upload, Plug } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button, Tooltip } from "@/components/ui";
import { RemoteAgentDefinition } from "@/types/connection";
import { connectionVerb } from "@/utils/connectionStateCopy";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import type { AgentHeaderActions, AgentHeaderView } from "./agentHeaderTypes";

/** What the agent header's one hover action is: its words, glyph, hook and deed. */
interface AgentAction {
  label: string;
  icon: React.ReactNode;
  testId: string;
  run: () => void | Promise<void>;
}

/**
 * The agent's one hover action for its state (#8251), as every row has one:
 * Abort while it connects (#1235), Stop reconnecting (#7125), Reconnect after
 * a failure (#1236), Connect (#5621), Set up agent on a host without one
 * (#5851), or New connection once connected. A running setup offers none.
 */
function agentAction(
  agent: RemoteAgentDefinition,
  view: AgentHeaderView,
  actions: AgentHeaderActions
): AgentAction | null {
  const { isConnected, isConnecting, isReconnecting, isDisconnected, rowPresentation } = view;
  const id = agent.id;
  if (isConnecting) {
    return {
      label: connectionVerb("abort"),
      icon: <MEANING_ICONS.stop size={ROW_ACTION_ICON_SIZE} />,
      testId: `agent-cancel-connect-${id}`,
      run: actions.handleCancelConnect,
    };
  }
  if (isReconnecting) {
    return {
      label: connectionVerb("stopReconnecting"),
      icon: <MEANING_ICONS.stop size={ROW_ACTION_ICON_SIZE} />,
      testId: `agent-stop-reconnecting-${id}`,
      run: actions.handleStopReconnecting,
    };
  }
  if (isConnected) {
    return {
      label: "New connection",
      icon: <Plus size={ROW_ACTION_ICON_SIZE} />,
      testId: `agent-new-connection-${id}`,
      run: () => actions.handleNewConnection(null),
    };
  }
  if (!isDisconnected) return null;
  switch (rowPresentation.action) {
    case "reconnect":
      // Its tooltip carries the stored last error, so the user learns why.
      return {
        label: agent.lastError ? `Reconnect — ${agent.lastError}` : "Reconnect",
        icon: <RefreshCw size={ROW_ACTION_ICON_SIZE} />,
        testId: `agent-reconnect-${id}`,
        run: actions.handleConnect,
      };
    case "connect":
      // A plug, as Connect is elsewhere: a triangle reads as Run.
      return {
        label: "Connect",
        icon: <Plug size={ROW_ACTION_ICON_SIZE} />,
        testId: `agent-connect-${id}`,
        run: actions.handleConnect,
      };
    case "setup":
      // Only without a reason line offering the same (#6721).
      if (view.reasonOffersSetup) return null;
      return {
        label: `Set up the agent on ${agent.config.host}`,
        icon: <Upload size={ROW_ACTION_ICON_SIZE} />,
        testId: `agent-setup-${id}`,
        run: () => actions.openSetupDialog(),
      };
    default:
      return null;
  }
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
  const name = action.label.split(" — ")[0];
  return (
    <Tooltip content={action.label} side="top">
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        className={`connection-tree__connect ${rowActionsClassName()}`}
        aria-label={name}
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
