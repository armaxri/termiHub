import { CircleMinus, CirclePlus } from "lucide-react";
import { t } from "@/i18n/catalog";
import { useAppStore, resolveBroadcastTargetTabIds } from "@/store/appStore";
import { withComposedLayout } from "@/store/layoutHelpers";
import { useBroadcastRoles } from "@/store/useBroadcastRoles";
import type { BroadcastRole } from "@/utils/broadcastRole";
import { requestBroadcastScope } from "@/utils/broadcastScopeRequest";
import { broadcastRow } from "./sessionActionRows";
import { TabMenuItemRow } from "./TabMenuItemRow";
import type { TabMenuItemEntry } from "./terminalTabMenuItems";

/** What a terminal's Broadcast rows are built from. */
export interface TerminalBroadcastMenuState {
  /** A broadcast runs in this window. */
  active: boolean;
  /** The terminal's broadcast role. */
  role: BroadcastRole;
  /** The terminal is in the source's tab group, so it can join. */
  inRange: boolean;
}

/** The store actions the Broadcast rows run. */
export interface TerminalBroadcastMenuActions {
  /** Open the scope dialog with this terminal as the source. */
  onStart: () => void;
  onStop: () => void;
  onAdd: () => void;
  onRemove: () => void;
}

/**
 * The Broadcast rows of a terminal's menus (#9116), in the shared terminal
 * item list: "Start broadcasting input…" while none runs; while one runs, "Add
 * to broadcast" on a terminal in range that is not a member, "Remove from
 * broadcast" on a target (never on the source), then "Stop broadcasting
 * input". Start and Stop are the toolbar "…" menu's rows, words and key
 * (`broadcastRow`, #9750).
 */
export function terminalBroadcastMenuEntries(
  state: TerminalBroadcastMenuState,
  actions: TerminalBroadcastMenuActions
): TabMenuItemEntry[] {
  if (!state.active) {
    return [
      {
        kind: "item",
        testId: "tab-context-broadcast",
        ...broadcastRow(false),
        onSelect: actions.onStart,
      },
    ];
  }
  const entries: TabMenuItemEntry[] = [];
  if (state.role === "none" && state.inRange) {
    entries.push({
      kind: "item",
      testId: "tab-context-broadcast-add",
      label: t("broadcast.menu.add"),
      icon: CirclePlus,
      onSelect: actions.onAdd,
    });
  }
  if (state.role === "target" || state.role === "target-offline") {
    entries.push({
      kind: "item",
      testId: "tab-context-broadcast-remove",
      label: t("broadcast.menu.remove"),
      icon: CircleMinus,
      onSelect: actions.onRemove,
    });
  }
  entries.push({
    kind: "item",
    testId: "tab-context-broadcast-stop",
    ...broadcastRow(true),
    onSelect: actions.onStop,
  });
  return entries;
}

/** Props for {@link TerminalBroadcastMenuItems}. */
export interface TerminalBroadcastMenuItemsProps {
  /** The terminal tab the menu is for. */
  tabId: string;
}

/**
 * The Broadcast rows of one terminal (#9116), rendered inside its open tab or
 * in-terminal menu; Add / Remove run the store's `addBroadcastTargetByHand` /
 * `removeBroadcastTargetByHand`, which switch a derived scope to Custom so the
 * change sticks (#9165). Range is read when the menu opens; the menu is short-lived.
 */
export function TerminalBroadcastMenuItems({ tabId }: TerminalBroadcastMenuItemsProps) {
  const roles = useBroadcastRoles();
  const stopBroadcast = useAppStore((s) => s.stopBroadcast);
  const addBroadcastTarget = useAppStore((s) => s.addBroadcastTargetByHand);
  const removeBroadcastTarget = useAppStore((s) => s.removeBroadcastTargetByHand);
  const source = roles.active ? roles.sourceTabId : null;
  const inRange =
    source !== null &&
    resolveBroadcastTargetTabIds(
      withComposedLayout(useAppStore.getState()),
      "all",
      source
    ).includes(tabId);
  const entries = terminalBroadcastMenuEntries(
    { active: roles.active, role: roles.roleOf(tabId), inRange },
    {
      onStart: () => requestBroadcastScope(tabId),
      onStop: stopBroadcast,
      onAdd: () => addBroadcastTarget(tabId),
      onRemove: () => removeBroadcastTarget(tabId),
    }
  );
  return (
    <>
      {entries.map((entry) => (
        <TabMenuItemRow key={entry.testId} entry={entry} />
      ))}
    </>
  );
}
