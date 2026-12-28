import { useAppStore } from "@/store/appStore";
import type { NetworkTool } from "@/types/terminal";
import { rowClassName } from "@/components/ui/rowState";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { TreeMatchLabel, searchHitLabelProps } from "@/components/Sidebar/TreeMatchLabel";
import { NO_SEARCH_HIT, type SearchHit } from "@/utils/searchHighlight";
import { NETWORK_TOOL_ICON } from "./networkToolIcon";
import { ActionKeyTooltip } from "@/components/ui/ActionKeyTooltip";

interface QuickActionProps {
  label: string;
  tool: NetworkTool;
  /** Why it matched the sidebar search (#8570), e.g. its other name "dns". */
  searchHit?: SearchHit;
}

/**
 * A launcher row (a quick action, "View open ports"): the shared tree row's
 * look, density and indent (#8145), so it lines up with the monitor rows. A
 * plain button, not a tree item: it opens a tool and joins no selection.
 */
export function QuickAction({ label, tool, searchHit = NO_SEARCH_HIT }: QuickActionProps) {
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  // The tool's own icon, the same one its tab shows (#6479).
  const Icon = NETWORK_TOOL_ICON[tool];
  return (
    // The key bound to the tool's palette command (#9777).
    <ActionKeyTooltip action={`network-tool-${tool}`} side="right">
      <button
        type="button"
        className={[
          rowClassName({ density: "tree" }),
          "connection-tree__item",
          searchHit.line ? "connection-tree__item--described" : "",
          "network-sidebar__launch-row",
        ]
          .filter(Boolean)
          .join(" ")}
        style={{ paddingLeft: treeRowPaddingLeft(0) }}
        onClick={() => openNetworkDiagnosticTab(tool)}
        data-testid={`network-quick-action-${tool}`}
        // The search's ArrowDown lands here: a launcher is a result (#8576).
        data-sidebar-result
      >
        <Icon size={ICON_SIZE.md} aria-hidden="true" />
        {/* Uncut by the middle cut: a short tool name whose accessible name
          must stay whole. */}
        <TreeMatchLabel
          name={label}
          uncut
          {...searchHitLabelProps(searchHit)}
          lineTestId={`search-hit-network-quick-action-${tool}`}
        />
      </button>
    </ActionKeyTooltip>
  );
}
