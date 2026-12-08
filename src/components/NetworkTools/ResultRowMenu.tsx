import { useCallback } from "react";
import { Activity, Plus, Radar, Route } from "lucide-react";

import { ContextMenuContent, MenuItem } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import type { ResultRowAction } from "@/utils/networkToolActions";

/** Props for {@link ResultRowMenu}. */
export interface ResultRowMenuProps {
  /** The actions of the row the menu was opened on; empty renders nothing. */
  actions: ResultRowAction[];
  /**
   * The table's row prefix: the menu is `row-menu-${prefix}`, an item
   * `row-action-${prefix}-${action.id}`.
   */
  testIdPrefix: string;
}

/** The icon of a row action, by the tool it opens. */
function actionIcon(action: ResultRowAction) {
  if (action.kind === "new-connection") return <Plus size={ICON_SIZE.sm} />;
  switch (action.tool) {
    case "traceroute":
      return <Route size={ICON_SIZE.sm} />;
    case "port-scanner":
      return <Radar size={ICON_SIZE.sm} />;
    default:
      return <Activity size={ICON_SIZE.sm} />;
  }
}

/**
 * Run a result row's action (#6833): open the tool prefilled with the row's
 * host, under the tool tabs' reuse rules (#6832), or a new connection's editor
 * prefilled with the host and port.
 */
export function useRunResultRowAction(): (action: ResultRowAction) => void {
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  return useCallback(
    (action: ResultRowAction) => {
      if (action.kind === "tool") {
        openNetworkDiagnosticTab(action.tool, action.host, undefined, action.ports);
      } else {
        openConnectionEditorTab("new", null, undefined, action.prefill);
      }
    },
    [openNetworkDiagnosticTab, openConnectionEditorTab]
  );
}

/** The context menu of one network tool result row (#6833). */
export function ResultRowMenu({ actions, testIdPrefix }: ResultRowMenuProps) {
  const run = useRunResultRowAction();
  if (actions.length === 0) return null;
  return (
    <ContextMenuContent data-testid={`row-menu-${testIdPrefix}`}>
      {actions.map((action) => (
        <MenuItem
          key={action.id}
          icon={actionIcon(action)}
          onSelect={() => run(action)}
          data-testid={`row-action-${testIdPrefix}-${action.id}`}
        >
          {action.label}
        </MenuItem>
      ))}
    </ContextMenuContent>
  );
}
