import { useCallback } from "react";
import { Copy, Plus } from "lucide-react";
import { networkToolIcon } from "./networkToolIcon";

import { ContextMenuContent, MenuItem, MenuSeparator } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import type { ResultRowAction } from "@/utils/networkToolActions";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { copyNetworkText, type RowCopy } from "./copyResults";

/** Props for {@link ResultRowMenu}. */
export interface ResultRowMenuProps {
  /** The actions of the row the menu was opened on; empty renders nothing. */
  actions: ResultRowAction[];
  /**
   * The row's copy entries (#7087), shown before its actions; an item is
   * `row-copy-${prefix}-${copy.id}`.
   */
  copies?: RowCopy[];
  /**
   * The table's row prefix: the menu is `row-menu-${prefix}`, an item
   * `row-action-${prefix}-${action.id}`.
   */
  testIdPrefix: string;
}

/** The icon of a row action, by the tool it opens. */
function actionIcon(action: ResultRowAction) {
  if (action.kind === "new-connection") return <Plus size={ICON_SIZE.sm} />;
  // The tool's own glyph, as on its tab and its quick action (#8177).
  const Icon = networkToolIcon(action.tool);
  return <Icon size={ICON_SIZE.sm} />;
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
        if (action.runLocation) {
          // Run where the row was found, e.g. the agent that listed a port (#9808).
          openNetworkDiagnosticTab(
            action.tool,
            action.host,
            undefined,
            action.ports,
            action.runLocation
          );
        } else {
          openNetworkDiagnosticTab(action.tool, action.host, undefined, action.ports);
        }
      } else {
        openConnectionEditorTab("new", null, undefined, action.prefill);
      }
    },
    [openNetworkDiagnosticTab, openConnectionEditorTab]
  );
}

/**
 * The context menu of one network tool result row (#6833): its copy entries
 * (#7087), then the tools it opens.
 */
export function ResultRowMenu({ actions, copies = [], testIdPrefix }: ResultRowMenuProps) {
  const run = useRunResultRowAction();
  if (actions.length === 0 && copies.length === 0) return null;
  return (
    <ContextMenuContent data-testid={`row-menu-${testIdPrefix}`}>
      {copies.map((copy) => (
        <MenuItem
          key={copy.id}
          icon={<Copy size={ICON_SIZE.sm} />}
          onSelect={() =>
            // A failed copy already shows its failure toast; log it as well.
            void copyNetworkText(copy.text, copy.done).catch((err: unknown) =>
              frontendLog("network_copy", `copy ${copy.id} failed: ${errorMessage(err)}`)
            )
          }
          data-testid={`row-copy-${testIdPrefix}-${copy.id}`}
        >
          {copy.label}
        </MenuItem>
      ))}
      {copies.length > 0 && actions.length > 0 && <MenuSeparator />}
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
