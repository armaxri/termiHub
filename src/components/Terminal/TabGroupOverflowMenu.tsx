import { useMemo } from "react";
import { Check, ChevronDown } from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItemIndicator,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
import type { TabGroup } from "@/types/terminal";

/** Props for {@link TabGroupOverflowMenu}. */
export interface TabGroupOverflowMenuProps {
  /** Every tab group, in strip order. */
  groups: readonly TabGroup[];
  /** The active group, ticked in the list. */
  activeGroupId: string | null;
  /** The groups whose chips are not in the strip: listed first, under "N more". */
  hiddenIds: readonly string[];
  /** Switch to the picked group: its chip comes back into the strip. */
  onSelect: (groupId: string) => void;
}

/**
 * The "⌄ N more" button after the tab-group chips that do not fit even at
 * their narrowest (#6491). Like the tab strip's list (`TabListMenu`), it
 * opens a list of every group, the current one ticked, the N groups out of
 * view first under "N more" and the groups in view after them; picking one
 * switches to it. Each name shows whole, cut only in its middle; a cut name
 * shows in full in the shared tooltip on hover and on keyboard focus.
 */
export function TabGroupOverflowMenu({
  groups,
  activeGroupId,
  hiddenIds,
  onSelect,
}: TabGroupOverflowMenuProps) {
  const { hidden, inView } = useMemo(() => {
    const ids = new Set(hiddenIds);
    return {
      hidden: groups.filter((g) => ids.has(g.id)),
      inView: groups.filter((g) => !ids.has(g.id)),
    };
  }, [groups, hiddenIds]);
  const names = useMemo(() => groups.map((g) => g.name), [groups]);

  const row = (group: TabGroup) => (
    <MenuRadioItem
      key={group.id}
      value={group.id}
      data-testid={`tab-group-more-item-${group.id}`}
      icon={
        <span className="tab-list-menu__tick">
          <MenuItemIndicator>
            <Check size={ICON_SIZE.sm} />
          </MenuItemIndicator>
        </span>
      }
    >
      {group.color && (
        <span
          className="tab-group-chip__dot"
          style={{ backgroundColor: group.color }}
          aria-hidden
        />
      )}
      <span className="tab-list-menu__title">
        <CutName text={group.name} siblings={names} tooltip />
      </span>
    </MenuRadioItem>
  );

  return (
    <DropdownMenuRoot>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          className="tab-group-chips__more"
          icon={<ChevronDown size={ICON_SIZE.sm} />}
          aria-label={`Show all ${groups.length} tab groups, ${hidden.length} not in view`}
          title="Show all tab groups"
          data-testid="tab-group-more"
        >
          {`${hidden.length} more`}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        width="wide"
        className="tab-list-menu"
        aria-label="Tab groups"
        data-testid="tab-group-more-menu"
      >
        <MenuRadioGroup value={activeGroupId ?? ""} onValueChange={onSelect}>
          {hidden.length > 0 && (
            <MenuLabel data-testid="tab-group-more-hidden-label">{`${hidden.length} more`}</MenuLabel>
          )}
          {hidden.map(row)}
          {hidden.length > 0 && inView.length > 0 && <MenuSeparator />}
          {inView.length > 0 && (
            <MenuLabel data-testid="tab-group-more-in-view-label">In view</MenuLabel>
          )}
          {inView.map(row)}
        </MenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
