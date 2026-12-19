import { useAppStore } from "@/store/appStore";
import type { NetworkTool } from "@/types/terminal";
import { rowClassName } from "@/components/ui/rowState";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { NETWORK_TOOL_ICON } from "./networkToolIcon";

interface QuickActionProps {
  label: string;
  tool: NetworkTool;
}

/**
 * A launcher row (a quick action, "View open ports"): the shared tree row's
 * look, density and indent (#8145), so it lines up with the monitor rows. A
 * plain button, not a tree item: it opens a tool and joins no selection.
 */
export function QuickAction({ label, tool }: QuickActionProps) {
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  // The tool's own icon, the same one its tab shows (#6479).
  const Icon = NETWORK_TOOL_ICON[tool];
  return (
    <button
      type="button"
      className={`${rowClassName({ density: "tree" })} connection-tree__item network-sidebar__launch-row`}
      style={{ paddingLeft: treeRowPaddingLeft(0) }}
      onClick={() => openNetworkDiagnosticTab(tool)}
      data-testid={`network-quick-action-${tool}`}
    >
      <Icon size={ICON_SIZE.md} aria-hidden="true" />
      {/* The tree row's label class, uncut by the middle cut: a short tool
          name whose accessible name must stay whole. */}
      <span className="connection-tree__label">{label}</span>
    </button>
  );
}
