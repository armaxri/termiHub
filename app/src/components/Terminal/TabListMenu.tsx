import { useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  EmptyState,
  MenuItemIndicator,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  SearchInput,
  Tooltip,
} from "@/components/ui";
import { itemMatchesQuery } from "@/hooks/useListFilter";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { TerminalTab } from "@/types/terminal";
import type { TabStatus } from "@/utils/tabStatus";
import type { SessionEndKind } from "./dropCopy";
import { STATUS_LABELS } from "./Tab";
import { TabKindGlyph } from "./TabKindGlyph";
import { TabStatusMark } from "./TabStatusMark";
import {
  hiddenActivitySummary,
  overflowEndKind,
  overflowStatusSummary,
  worstOverflowStatus,
} from "./tabOverflowStatus";
import { TabActivityMark } from "./TabActivityMark";
import type { TabActivity } from "./tabActivity";
import { CutName } from "@/components/ui/TruncatedText";
import { isPinned } from "@/utils/pinnedTabs";
import { noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";

/** Props for {@link TabListMenu}. */
export interface TabListMenuProps {
  /** Every tab of the panel, in strip order. */
  tabs: TerminalTab[];
  /** The panel's active tab, marked in the list. */
  activeTabId: string | null;
  /** How many tabs are not fully visible in the strip. */
  hiddenCount: number;
  /**
   * The ids of the tabs not fully visible in the strip (#6410): the list
   * shows them first, under "N more", the tabs in view after them.
   */
  hiddenIds?: readonly string[];
  /** The title the strip shows for a tab. */
  titleOf: (tab: TerminalTab) => string;
  /** A terminal tab's connection status, or a service tab's state (#6784), if any. */
  statusOf: (tab: TerminalTab) => TabStatus | undefined;
  /** How an ended tab's session ended, for its mark's icon (#8279). */
  endKindOf?: (tab: TerminalTab) => SessionEndKind | undefined;
  /**
   * The words for a tab's state when they are not the terminal's, e.g. a
   * tunnel's "Error" (#6784). `undefined` falls back to the terminal label.
   */
  statusLabelOf?: (tab: TerminalTab) => string | undefined;
  /** Output or a bell a tab got while not shown (#8360), if any. */
  activityOf?: (tabId: string) => TabActivity | undefined;
  /** Switch to the picked tab. */
  onSelect: (tab: TerminalTab) => void;
  /** Called as the list opens: the strip brings the ticked (active) tab into view. */
  onOpen?: () => void;
}

/** One row's leading icon: the tab's kind, or a terminal's connection icon. */
function TabKindIcon({ tab }: { tab: TerminalTab }) {
  return <TabKindGlyph tab={tab} size={ICON_SIZE.sm} className="tab-list-menu__icon" />;
}

/** From this many tabs on, the list has a filter field (#6410). */
export const TAB_LIST_FILTER_MIN_TABS = 15;

/**
 * A terminal row's connection state (#6410): the status glyph alone while
 * connected — the dot is enough, and "Connected" on every row is noise — and
 * named in text for every other state, the one a user is looking for.
 */
function StatusHint({
  status,
  endKind,
  label,
}: {
  status: TabStatus;
  endKind?: SessionEndKind;
  label?: string;
}) {
  const connected = status === "connected";
  const text = label ?? STATUS_LABELS[status];
  return (
    <span className="tab-list-menu__state">
      {/* The strip's own mark (#7935); the words beside it name the state. */}
      <TabStatusMark status={status} endKind={endKind} label={text} decorative />
      {connected ? <span className="sr-only">{text}</span> : text}
    </span>
  );
}

function tabFilterFields(title: string): ReadonlyArray<string> {
  return [title];
}

/**
 * The "⌄ N more" button at the end of an overflowing tab strip (#6393). It
 * opens a list of every tab in the panel (icon, full title, connection state),
 * the current one ticked; picking one switches to it, and the strip scrolls it
 * into view. The N tabs not in view come first, under "N more", so the list
 * matches the button (#6410); the tabs in view follow. Pinned tabs lead, under
 * "Pinned", which counts those an over-full pinned group scrolls away (#7092). A long list (from
 * {@link TAB_LIST_FILTER_MIN_TABS} tabs) has a filter field.
 */
export function TabListMenu({
  tabs,
  activeTabId,
  hiddenCount,
  hiddenIds,
  titleOf,
  statusOf,
  endKindOf,
  statusLabelOf,
  activityOf,
  onSelect,
  onOpen,
}: TabListMenuProps) {
  // A pick hands focus to the picked tab's content, so the menu must not pull
  // it back to the button as it closes.
  const pickedRef = useRef(false);
  const [query, setQuery] = useState("");
  const filterable = tabs.length >= TAB_LIST_FILTER_MIN_TABS;

  const handleValueChange = (tabId: string) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (!tab) return;
    pickedRef.current = true;
    onSelect(tab);
  };

  const groups = useMemo(() => {
    const q = filterable ? query.trim() : "";
    const shown = q ? tabs.filter((t) => itemMatchesQuery(titleOf(t), tabFilterFields, q)) : tabs;
    // Without ids (older callers) every tab is one group, as before.
    if (!hiddenIds) return { pinned: [], pinnedHidden: 0, hidden: [], inView: shown };
    const hidden = new Set(hiddenIds);
    // Pinned tabs (#7060) lead the list, as they lead the strip, all under
    // "Pinned"; the heading counts those an over-full pinned group scrolls
    // away (#7092). The rest is grouped by what is out of view.
    const pinned = shown.filter(isPinned);
    const rest = shown.filter((t) => !isPinned(t));
    return {
      pinned,
      pinnedHidden: pinned.filter((t) => hidden.has(t.id)).length,
      hidden: rest.filter((t) => hidden.has(t.id)),
      inView: rest.filter((t) => !hidden.has(t.id)),
    };
  }, [tabs, hiddenIds, query, filterable, titleOf]);

  const row = (tab: TerminalTab) => {
    const title = titleOf(tab);
    const status = statusOf(tab);
    // The shown tab's output is in view (#8360).
    const activity = tab.id === activeTabId ? undefined : activityOf?.(tab.id);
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
        hint={
          status || activity ? (
            <>
              {activity && (
                <TabActivityMark
                  activity={activity}
                  testId={`tab-bar-more-activity-${tab.id}`}
                  className="tab-list-menu__activity"
                />
              )}
              {status && (
                <StatusHint
                  status={status}
                  endKind={endKindOf?.(tab)}
                  label={statusLabelOf?.(tab)}
                />
              )}
            </>
          ) : undefined
        }
      >
        <TabKindIcon tab={tab} />
        <span className="tab-list-menu__title">
          <CutName text={title} tooltip />
        </span>
      </MenuRadioItem>
    );
  };

  // The button carries the worst state of the tabs it hides (#7935), so a
  // failed or ended tab out of view shows on the strip without opening the
  // list; its name counts them ("4 more tabs, 1 failed, 2 ended").
  const hiddenTabs = useMemo(() => {
    if (!hiddenIds) return [];
    const hidden = new Set(hiddenIds);
    return tabs.filter((t) => hidden.has(t.id));
  }, [tabs, hiddenIds]);
  const hiddenStatuses = useMemo(() => hiddenTabs.map(statusOf), [hiddenTabs, statusOf]);
  const worstHidden = worstOverflowStatus(hiddenStatuses);
  // The ended mark's icon follows a cause (#8279): a warning one wins.
  const worstHiddenEnd = worstHidden
    ? overflowEndKind(
        hiddenTabs.filter((t) => statusOf(t) === worstHidden).map((t) => endKindOf?.(t))
      )
    : undefined;
  // Output or a bell in a hidden tab shows on the button too (#8360).
  const hiddenActivity = useMemo(
    () => hiddenActivitySummary(hiddenTabs.map((t) => activityOf?.(t.id))),
    [hiddenTabs, activityOf]
  );
  const moreLabel = [overflowStatusSummary(hiddenCount, hiddenStatuses), hiddenActivity.words]
    .filter(Boolean)
    .join(", ");

  const grouped = hiddenIds !== undefined;
  // While filtering, the heading counts the matches not in view (#6443).
  const filtering = filterable && query.trim() !== "";

  return (
    <DropdownMenuRoot
      onOpenChange={(open) => {
        if (open) onOpen?.();
        else setQuery("");
      }}
    >
      {/* Its words in the shared tooltip (#9751), never a native title; also
          left on the button as `data-tooltip` for the system harness. */}
      <Tooltip content={moreLabel} side="bottom">
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            className="tab-bar__more"
            icon={<ChevronDown size={ICON_SIZE.sm} />}
            // The same words whether the strip shows "8 more" or "+8" (#6443).
            aria-label={moreLabel}
            data-tooltip={moreLabel}
            data-testid="tab-bar-more"
            data-state={worstHidden}
          >
            {worstHidden && (
              <TabStatusMark
                status={worstHidden}
                endKind={worstHiddenEnd}
                label={moreLabel}
                decorative
                className="tab-bar__more-state"
                testId="tab-bar-more-state"
              />
            )}
            {hiddenActivity.mark && (
              <TabActivityMark
                activity={hiddenActivity.mark}
                decorative
                className="tab-bar__more-activity"
                testId="tab-bar-more-activity"
              />
            )}
            {/* A narrow strip shows "+N" (#6443): its tabs keep the room. */}
            <span className="tab-bar__more-count">{hiddenCount}</span>
            <span className="tab-bar__more-word"> more</span>
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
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
        {filterable && (
          <div className="tab-list-menu__filter">
            <SearchInput
              size="sm"
              placeholder={searchPlaceholder("tabs")}
              aria-label={searchPlaceholder("tabs")}
              value={query}
              onValueChange={setQuery}
              // Typing goes to the field, not the menu's type-ahead; Down
              // moves on to the first listed tab.
              onKeyDown={(e) => {
                if (e.key === "Escape") return;
                e.stopPropagation();
                if (e.key !== "ArrowDown") return;
                e.preventDefault();
                e.currentTarget
                  .closest<HTMLElement>("[role=menu]")
                  ?.querySelector<HTMLElement>("[role=menuitemradio]")
                  ?.focus();
              }}
              autoFocus
              data-testid="tab-bar-more-filter"
              clearLabel="Clear tab filter"
            />
          </div>
        )}
        <MenuRadioGroup value={activeTabId ?? ""} onValueChange={handleValueChange}>
          {groups.pinned.length > 0 && (
            <MenuLabel data-testid="tab-bar-more-pinned-label">
              {groups.pinnedHidden > 0 ? `Pinned (${groups.pinnedHidden} not in view)` : "Pinned"}
            </MenuLabel>
          )}
          {groups.pinned.map(row)}
          {groups.pinned.length > 0 && groups.hidden.length + groups.inView.length > 0 && (
            <MenuSeparator />
          )}
          {grouped && groups.hidden.length > 0 && (
            <MenuLabel data-testid="tab-bar-more-hidden-label">
              {filtering
                ? `Matches not in view (${groups.hidden.length})`
                : // The pinned ones out of view are counted under "Pinned" (#7092).
                  `${hiddenCount - groups.pinnedHidden} more`}
            </MenuLabel>
          )}
          {groups.hidden.map(row)}
          {grouped && groups.hidden.length > 0 && groups.inView.length > 0 && <MenuSeparator />}
          {grouped && groups.inView.length > 0 && (
            <MenuLabel data-testid="tab-bar-more-in-view-label">In view</MenuLabel>
          )}
          {groups.inView.map(row)}
        </MenuRadioGroup>
        {groups.pinned.length + groups.hidden.length + groups.inView.length === 0 && (
          <EmptyState announce title={noResultsLabel("tabs", query)} />
        )}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
