import { useRef } from "react";
import { Check, ChevronDown } from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { TerminalTab } from "@/types/terminal";
import type { TabStatus } from "@/utils/tabStatus";
import { STATUS_ICON, STATUS_LABELS, nonTerminalTabIcon } from "./Tab";
import { TabConnectionIcon } from "./TabConnectionIcon";
import { CutName } from "@/components/ui/TruncatedText";

/** Props for {@link TabListMenu}. */
export interface TabListMenuProps {
  /** Every tab of the panel, in strip order. */
  tabs: TerminalTab[];
  /** The panel's active tab, marked in the list. */
  activeTabId: string | null;
  /** How many tabs are not fully visible in the strip. */
  hiddenCount: number;
  /** The title the strip shows for a tab. */
  titleOf: (tab: TerminalTab) => string;
  /** A terminal tab's connection status, if any. */
  statusOf: (tab: TerminalTab) => TabStatus | undefined;
  /** Switch to the picked tab. */
  onSelect: (tab: TerminalTab) => void;
  /** Called as the list opens: the strip brings the ticked (active) tab into view. */
  onOpen?: () => void;
}

/** One row's leading icon: the tab's kind, or a terminal's connection icon. */
function TabKindIcon({ tab }: { tab: TerminalTab }) {
  const Icon = nonTerminalTabIcon(tab.contentType);
  return Icon ? (
    <Icon size={ICON_SIZE.sm} className="tab-list-menu__icon" aria-hidden />
  ) : (
    <TabConnectionIcon tab={tab} size={ICON_SIZE.sm} className="tab-list-menu__icon" />
  );
}

/** A terminal row's connection state: its status glyph, named in the hint. */
function StatusHint({ status }: { status: TabStatus }) {
  const Icon = STATUS_ICON[status];
  return (
    <span className="tab-list-menu__state">
      <span className={`tab__state-dot tab__state-dot--${status}`}>
        <Icon size={ICON_SIZE.xs} aria-hidden />
      </span>
      {STATUS_LABELS[status]}
    </span>
  );
}

/**
 * The "⌄ N more" button at the end of an overflowing tab strip (#6393). It
 * opens a list of every tab in the panel (icon, full title, connection state),
 * the current one ticked; picking one switches to it, and the strip scrolls it
 * into view.
 */
export function TabListMenu({
  tabs,
  activeTabId,
  hiddenCount,
  titleOf,
  statusOf,
  onSelect,
  onOpen,
}: TabListMenuProps) {
  // A pick hands focus to the picked tab's content, so the menu must not pull
  // it back to the button as it closes.
  const pickedRef = useRef(false);

  const handleValueChange = (tabId: string) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (!tab) return;
    pickedRef.current = true;
    onSelect(tab);
  };

  return (
    <DropdownMenuRoot onOpenChange={(open) => open && onOpen?.()}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          className="tab-bar__more"
          icon={<ChevronDown size={ICON_SIZE.sm} />}
          aria-label={`Show all ${tabs.length} tabs, ${hiddenCount} not in view`}
          title="Show all tabs"
          data-testid="tab-bar-more"
        >
          {`${hiddenCount} more`}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        width="wide"
        className="tab-list-menu"
        aria-label="Open tabs"
        data-testid="tab-bar-more-menu"
        onCloseAutoFocus={(e) => {
          if (pickedRef.current) e.preventDefault();
          pickedRef.current = false;
        }}
      >
        <MenuRadioGroup value={activeTabId ?? ""} onValueChange={handleValueChange}>
          {tabs.map((tab) => {
            const title = titleOf(tab);
            const status = statusOf(tab);
            return (
              <MenuRadioItem
                key={tab.id}
                value={tab.id}
                data-testid={`tab-bar-more-item-${tab.id}`}
                icon={
                  <span className="tab-list-menu__tick">
                    <MenuItemIndicator>
                      <Check size={ICON_SIZE.sm} />
                    </MenuItemIndicator>
                  </span>
                }
                hint={status ? <StatusHint status={status} /> : undefined}
              >
                <TabKindIcon tab={tab} />
                <span className="tab-list-menu__title" title={title}>
                  <CutName text={title} />
                </span>
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
