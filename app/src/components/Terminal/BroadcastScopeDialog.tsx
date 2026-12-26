import { useEffect, useMemo, useState } from "react";
import {
  Modal,
  Button,
  Field,
  Select,
  Checkbox,
  EmptyState,
  PickAllHeader,
  toast,
  type PickNoun,
} from "@/components/ui";
import {
  useAppStore,
  filterConnectedTerminalTabIds,
  resolveBroadcastTargetTabIds,
} from "@/store/appStore";
import {
  useActiveTabGroupId,
  useLayoutRenderTree,
  useLayoutTabGroups,
} from "@/store/layoutSelectors";
import { useProjectedBroadcast } from "@/store/useProjectedBroadcast";
import { useProjectedSessionLifecycleMaps } from "@/store/useSessionLifecycle";
import { deleteBroadcastGroup, useBroadcastGroups } from "@/store/broadcastGroups";
import { groupableConnectionIds, resolveBroadcastGroup } from "@/utils/broadcastGroups";
import { BroadcastGroupSaveRow } from "./BroadcastGroupSaveRow";
import { getAllLeaves } from "@/utils/panelTree";
import type { BroadcastScope, TerminalTab } from "@/types/terminal";
import "./BroadcastScopeDialog.css";
import { quoteName } from "@/utils/joinWords";
import { tf } from "@/i18n/catalog";
import {
  broadcastReach,
  broadcastRoleOf,
  broadcastScopeCount,
  broadcastTypeLabel as typeLabel,
  previewBroadcastRoles,
  type BroadcastCue,
} from "@/utils/broadcastRole";
import { BroadcastTargetRow } from "./BroadcastTargetRow";

export interface BroadcastScopeDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Called when the dialog should open/close. */
  onOpenChange: (open: boolean) => void;
  /**
   * The tab that owns broadcast input (the terminal the user types into). The
   * dialog only opens with a valid terminal source; `null` renders nothing.
   */
  sourceTabId: string | null;
}

/** The noun of the custom picker's count line: "2 of 3 terminals selected". */
const TERMINAL_NOUN: PickNoun = { one: "terminal", many: "terminals" };

/** Select-value prefix for a saved named broadcast group. */
const GROUP_PREFIX = "group:";

/**
 * Scope-selection flow shown when the user clicks the broadcast toolbar toggle
 * (#1956). Presents the scopes — **All terminals in this tab group**, **All in
 * this panel**, **Custom selection** — each with one count (#9116): the
 * connected receivers, the source included, the same number the Start button
 * shows, plus "+N not connected" when members would be skipped. Every scope
 * lists who receives input below the select, with the shared
 * `BroadcastTargetRow` (role, type, connection state), the source first;
 * picking "Custom" makes those rows a checkbox picker under the shared
 * `PickAllHeader` (#8596).
 * Non-terminal tabs (editors, SFTP) never appear. On confirm it resolves the
 * chosen scope to a concrete target set, starts broadcast, and persists the
 * scope as `lastBroadcastScope` (via `startBroadcast`).
 *
 * Saved named broadcast groups (#3443) appear as extra scopes: a
 * group resolves to the open terminals of its saved connections and starts a
 * frozen (`custom`) broadcast, listing exactly which terminals receive input and
 * which members are not open. The custom picker can save its selection as a
 * group.
 *
 * Composed from the shared UI primitives (Modal/Select/Checkbox/Button).
 */
export function BroadcastScopeDialog({
  open,
  onOpenChange,
  sourceTabId,
}: BroadcastScopeDialogProps) {
  const rootPanel = useLayoutRenderTree();
  const tabGroups = useLayoutTabGroups();
  const activeTabGroupId = useActiveTabGroupId();
  // Remembered scope sourced from the authoritative broadcast region (#2206).
  const lastBroadcastScope = useProjectedBroadcast().lastScope;
  const startBroadcast = useAppStore((s) => s.startBroadcast);

  // Resolve broadcast membership against the source's own group tree (#1980),
  // not just the active `rootPanel`.
  const resolveState = useMemo(
    () => ({ tabGroups, activeTabGroupId, rootPanel }),
    [tabGroups, activeTabGroupId, rootPanel]
  );

  const groups = useBroadcastGroups();
  // `all` / `panel` / `custom`, or `group:<id>` for a saved named group.
  const [scopeValue, setScopeValue] = useState<string>(lastBroadcastScope);
  const isGroupScope = scopeValue.startsWith(GROUP_PREFIX);
  const selectedGroup = isGroupScope
    ? (groups.find((g) => `${GROUP_PREFIX}${g.id}` === scopeValue) ?? null)
    : null;
  // A named group broadcasts as a frozen custom selection (no auto-joining).
  const scope: BroadcastScope = isGroupScope ? "custom" : (scopeValue as BroadcastScope);
  const [customSelected, setCustomSelected] = useState<Set<string>>(new Set());

  // Terminal tabs in the active group — the only broadcast-eligible tabs and the
  // rows of the custom picker. Non-terminal tabs are excluded here.
  const terminalTabs = useMemo<TerminalTab[]>(
    () =>
      getAllLeaves(rootPanel)
        .flatMap((leaf) => leaf.tabs)
        .filter((tab) => tab.contentType === "terminal"),
    [rootPanel]
  );

  // Every tab of the window's tab groups: a scope resolves in the source's own
  // group (#1980), which need not be the active one.
  const allTabs = useMemo<TerminalTab[]>(
    () =>
      tabGroups
        .map((g) => (g.id === activeTabGroupId ? rootPanel : g.rootPanel))
        .flatMap((tree) => getAllLeaves(tree))
        .flatMap((leaf) => leaf.tabs),
    [tabGroups, activeTabGroupId, rootPanel]
  );

  // The tabs that would receive input now, from the fan-out's own filter
  // (#9116), so the dialog counts exactly what a started broadcast reaches.
  // The lifecycle subscription re-renders when one drops or reconnects.
  useProjectedSessionLifecycleMaps();
  const connectedKey = useAppStore((s) =>
    filterConnectedTerminalTabIds(
      s,
      allTabs.map((tab) => tab.id)
    ).join("\n")
  );
  const connectedTabIds = useMemo(
    () => new Set(connectedKey ? connectedKey.split("\n") : []),
    [connectedKey]
  );

  // Reset to the remembered scope and pre-select every terminal each time the
  // dialog opens, so Custom starts as "everything" and Start is immediately
  // actionable.
  useEffect(() => {
    if (open) {
      setScopeValue(lastBroadcastScope);
      setCustomSelected(new Set(terminalTabs.map((t) => t.id)));
    }
  }, [open, lastBroadcastScope, terminalTabs]);

  // One count for every option and the Start button (#9116): the connected
  // receivers of that scope, the source included.
  const countOf = useMemo(
    () => (members: string[]) =>
      broadcastScopeCount(
        broadcastReach(previewBroadcastRoles(sourceTabId, members, connectedTabIds))
      ),
    [sourceTabId, connectedTabIds]
  );

  const scopeOptions = useMemo(() => {
    const scoped = (s: BroadcastScope) =>
      sourceTabId ? resolveBroadcastTargetTabIds(resolveState, s, sourceTabId) : [];
    return [
      { value: "all", label: tf("broadcast.scope.all", { count: countOf(scoped("all")) }) },
      { value: "panel", label: tf("broadcast.scope.panel", { count: countOf(scoped("panel")) }) },
      { value: "custom", label: "Custom selection…" },
      ...groups.map((g) => ({
        value: `${GROUP_PREFIX}${g.id}`,
        label: tf("broadcast.scope.group", {
          name: quoteName(g.name),
          count: countOf(resolveBroadcastGroup(terminalTabs, g).tabIds),
        }),
      })),
    ];
  }, [countOf, groups, terminalTabs, resolveState, sourceTabId]);

  const groupResolution = useMemo(
    () => (selectedGroup ? resolveBroadcastGroup(terminalTabs, selectedGroup) : null),
    [selectedGroup, terminalTabs]
  );

  // The concrete target set the chosen scope resolves to.
  const resolvedTargets = useMemo<string[]>(() => {
    if (!sourceTabId) return [];
    // A group that vanished (deleted in another window) resolves to nothing —
    // never silently to a broader scope.
    if (isGroupScope) return groupResolution?.tabIds ?? [];
    if (scope === "custom") {
      const terminalIds = new Set(terminalTabs.map((t) => t.id));
      return [...customSelected].filter((id) => terminalIds.has(id));
    }
    return resolveBroadcastTargetTabIds(resolveState, scope, sourceTabId);
  }, [
    scope,
    sourceTabId,
    resolveState,
    customSelected,
    terminalTabs,
    groupResolution,
    isGroupScope,
  ]);

  const groupable = useMemo(
    () => groupableConnectionIds(terminalTabs, customSelected),
    [terminalTabs, customSelected]
  );
  const tabOf = (tabId: string) => allTabs.find((tab) => tab.id === tabId);
  const titleOf = (tabId: string) => tabOf(tabId)?.title ?? tabId;

  // What the chosen scope reaches if started now: each row's role and the count.
  const preview = previewBroadcastRoles(sourceTabId, resolvedTargets, connectedTabIds);
  const reach = broadcastReach(preview);
  const sourceTitle = sourceTabId ? titleOf(sourceTabId) : "";
  const cueOf = (tabId: string): BroadcastCue => ({
    role: broadcastRoleOf(tabId, preview),
    sourceTitle,
    reach,
  });
  // The resolved list: the source first, then every member.
  const memberIds = sourceTabId
    ? [sourceTabId, ...resolvedTargets.filter((id) => id !== sourceTabId)]
    : resolvedTargets;
  const memberRow = (tabId: string) => {
    const tab = tabOf(tabId);
    return (
      <BroadcastTargetRow
        key={tabId}
        tabId={tabId}
        title={tab?.title ?? tabId}
        typeLabel={tab ? typeLabel(tab.connectionType) : undefined}
        cue={cueOf(tabId)}
        connected={connectedTabIds.has(tabId)}
      />
    );
  };

  const canStart = sourceTabId !== null && resolvedTargets.length > 0;

  const toggleCustom = (tabId: string, checked: boolean) => {
    setCustomSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(tabId);
      else next.delete(tabId);
      return next;
    });
  };

  const handleDeleteGroup = async () => {
    if (!selectedGroup) return;
    try {
      await deleteBroadcastGroup(selectedGroup.id);
      setScopeValue("custom");
    } catch (err) {
      toast.failure({ title: `Couldn't delete broadcast group`, reason: err });
    }
  };

  const handleStart = () => {
    if (!sourceTabId || !canStart) return;
    startBroadcast(scope, sourceTabId, resolvedTargets);
    onOpenChange(false);
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Broadcast input"
      description="Choose which terminals receive broadcast input"
      onKeyDown={(e) => {
        // Enter a focused control already consumed (opening the scope Select,
        // saving a group name) must not also start broadcasting.
        if (e.defaultPrevented) return;
        if (e.key === "Enter" && canStart) handleStart();
      }}
      data-testid="broadcast-scope-dialog"
      footer={
        <>
          <Button
            variant="secondary"
            onClick={() => onOpenChange(false)}
            data-testid="broadcast-scope-cancel"
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleStart}
            disabled={!canStart}
            data-testid="broadcast-scope-confirm"
          >
            {tf("broadcast.scope.start", { connected: reach.connected })}
          </Button>
        </>
      }
    >
      <Field label="Broadcast to" htmlFor="broadcast-scope-select">
        <Select
          value={scopeValue}
          onChange={setScopeValue}
          options={scopeOptions}
          aria-label="Broadcast scope"
          data-testid="broadcast-scope-select"
        />
      </Field>

      {(scope === "all" || scope === "panel") && !isGroupScope && (
        <div className="broadcast-scope-dialog__custom" data-testid="broadcast-scope-summary">
          <ul className="broadcast-scope-dialog__list" data-testid="broadcast-scope-members">
            {memberIds.map(memberRow)}
          </ul>
        </div>
      )}

      {selectedGroup && groupResolution && (
        <div className="broadcast-scope-dialog__custom" data-testid="broadcast-group-summary">
          {groupResolution.tabIds.length === 0 ? (
            <EmptyState title="None of this group's connections are open in this tab group." />
          ) : (
            <ul className="broadcast-scope-dialog__list" data-testid="broadcast-group-members">
              {memberIds.map(memberRow)}
            </ul>
          )}
          {groupResolution.missingConnectionIds.length > 0 && (
            <p className="broadcast-scope-dialog__note" role="status">
              {`${groupResolution.missingConnectionIds.length} saved connection${
                groupResolution.missingConnectionIds.length === 1 ? " is" : "s are"
              } not open and will not receive input.`}
            </p>
          )}
          {sourceTabId && !groupResolution.tabIds.includes(sourceTabId) && (
            <p className="broadcast-scope-dialog__note" role="status">
              {`You type in ${quoteName(titleOf(sourceTabId))}, which is not in this group — it receives the input too.`}
            </p>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={handleDeleteGroup}
            data-testid="broadcast-group-delete"
          >
            Delete group
          </Button>
        </div>
      )}

      {scope === "custom" && !isGroupScope && (
        <div className="broadcast-scope-dialog__custom">
          <PickAllHeader
            total={terminalTabs.length}
            ticked={terminalTabs.filter((t) => customSelected.has(t.id)).length}
            onCheckedChange={(checked) =>
              setCustomSelected(checked ? new Set(terminalTabs.map((t) => t.id)) : new Set())
            }
            noun={TERMINAL_NOUN}
            testIdPrefix="broadcast-scope"
          />
          {terminalTabs.length === 0 ? (
            <EmptyState title="No terminal sessions to broadcast to." />
          ) : (
            <ul className="broadcast-scope-dialog__list">
              {terminalTabs.map((tab) => {
                const rowId = `broadcast-target-${tab.id}`;
                return (
                  <BroadcastTargetRow
                    key={tab.id}
                    tabId={tab.id}
                    title={tab.title}
                    typeLabel={typeLabel(tab.connectionType)}
                    cue={cueOf(tab.id)}
                    connected={connectedTabIds.has(tab.id)}
                    controlId={rowId}
                    control={
                      <Checkbox
                        id={rowId}
                        checked={customSelected.has(tab.id)}
                        onCheckedChange={(checked) => toggleCustom(tab.id, checked)}
                        data-testid={`broadcast-target-${tab.id}`}
                      />
                    }
                  />
                );
              })}
            </ul>
          )}
          <BroadcastGroupSaveRow
            connectionIds={groupable.connectionIds}
            unsavedCount={groupable.unsavedCount}
            onSaved={(group) => setScopeValue(`${GROUP_PREFIX}${group.id}`)}
          />
        </div>
      )}
    </Modal>
  );
}
