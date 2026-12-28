import { MoreHorizontal } from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuCheckboxItem,
  Tooltip,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { formatComboForDisplay } from "@/services/keybindings";
import { findOptionCombo, type FindOption } from "@/utils/findKey";
import { isMac } from "@/utils/platform";

/** The trigger's accessible name and tooltip. */
const OPTIONS_LABEL = "Find options";

/** Props for {@link TerminalSearchOptionsMenu}. */
export interface TerminalSearchOptionsMenuProps {
  /** The option toggles, in display order. */
  options: { option: FindOption; label: string }[];
  /** Which options are on. */
  on: Record<FindOption, boolean>;
  /** Flip one option. */
  onToggle: (option: FindOption) => void;
}

/**
 * The find bar's option toggles folded into one "…" menu (#9860), for a
 * terminal slot too narrow for the three inline toggles. The bar's container
 * query shows it instead of them; it is the shared overflow look (an icon-only
 * ghost "…" over a drop-down) with one on/off row per option, each naming its
 * editor-find key. The trigger turns `secondary`, like a pressed toggle, while
 * any option is on, so a set option is visible with the menu closed.
 */
export function TerminalSearchOptionsMenu({
  options,
  on,
  onToggle,
}: TerminalSearchOptionsMenuProps) {
  const mac = isMac();
  const anyOn = options.some(({ option }) => on[option]);
  return (
    <DropdownMenuRoot>
      <Tooltip content={OPTIONS_LABEL} side="bottom">
        <DropdownMenuTrigger asChild>
          <Button
            variant={anyOn ? "secondary" : "ghost"}
            size="sm"
            iconOnly
            icon={<MoreHorizontal size={ICON_SIZE.sm} />}
            aria-label={OPTIONS_LABEL}
            className="terminal-search-bar__options"
          />
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" sideOffset={4}>
        {options.map(({ option, label }) => (
          <MenuCheckboxItem
            key={option}
            checked={on[option]}
            shortcut={formatComboForDisplay(findOptionCombo(option, mac), mac)}
            onSelect={() => onToggle(option)}
          >
            {label}
          </MenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
