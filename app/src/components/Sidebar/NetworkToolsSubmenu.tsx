import { MEANING_ICONS } from "@/utils/meaningIcons";
import { MenuItem, MenuSub, MenuSubContent, MenuSubTrigger } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { NETWORK_TOOL_ICON } from "@/components/NetworkTools/networkToolIcon";
import type { NetworkTool } from "@/types/terminal";
import { CONNECTION_NETWORK_TOOLS } from "@/utils/networkToolActions";

interface NetworkToolsSubmenuProps {
  /**
   * The `data-testid` prefix: `<prefix>-network-tools` (the trigger),
   * `<prefix>-network-tools-submenu` and `<prefix>-<tool test id>` per item.
   */
  testIdPrefix: string;
  /** Open `tool` on the connection's host. */
  onTool: (tool: NetworkTool) => void;
}

/**
 * A saved connection's "Network tools ▸" submenu (#6833, #6878), the one
 * implementation the local and the agent connection menus share (#8342): each
 * tool shows the icon its sidebar launcher and its tab show
 * (`NETWORK_TOOL_ICON`), and its label ends in "…" since the tool's tab opens
 * with the host filled in, waiting for Run.
 */
export function NetworkToolsSubmenu({ testIdPrefix, onTool }: NetworkToolsSubmenuProps) {
  return (
    <MenuSub>
      <MenuSubTrigger data-testid={`${testIdPrefix}-network-tools`}>
        <MEANING_ICONS.networkTools size={ICON_SIZE.sm} /> Network tools
      </MenuSubTrigger>
      <MenuSubContent data-testid={`${testIdPrefix}-network-tools-submenu`}>
        {CONNECTION_NETWORK_TOOLS.map(({ tool, label, testId }) => {
          const Icon = NETWORK_TOOL_ICON[tool];
          return (
            <MenuItem
              key={tool}
              icon={<Icon size={ICON_SIZE.sm} aria-hidden="true" />}
              onSelect={() => onTool(tool)}
              data-testid={`${testIdPrefix}-${testId}`}
            >
              {label}
            </MenuItem>
          );
        })}
      </MenuSubContent>
    </MenuSub>
  );
}
