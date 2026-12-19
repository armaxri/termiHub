import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hostChoice } from "@/utils/hostChoice";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import "@/components/ServiceListItem/ServiceListItem.css";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import "./NetworkTools.css";
import { HeartPulse, Plus, RefreshCw } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  networkHttpMonitorList,
  networkHttpMonitorStop,
  networkHttpMonitorPause,
  networkHttpMonitorResume,
  networkHttpMonitorUpdate,
  onHttpMonitorChanged,
  onHttpMonitorCheck,
} from "@/services/networkApi";
import type { NetworkTool } from "@/types/terminal";
import type { HttpMonitorState } from "@/types/network";
import { frontendLog } from "@/utils/frontendLog";
import { SidebarEmptyState, SidebarSearch, toast } from "@/components/ui";
import { rowClassName } from "@/components/ui/rowState";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useListFilter, type ListFilterFields } from "@/hooks/useListFilter";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useListMoves } from "@/hooks/useListReorder";
import { ReorderList } from "@/components/ui/ReorderList";
import { useJustSavedRowOf } from "@/hooks/useJustSavedRow";
import { NETWORK_TOOL_ICON } from "./networkToolIcon";
import { MONITOR_REORDER_TYPE, MonitorRow } from "./MonitorListRow";
import { useMonitorEditRequest } from "./monitorEditRequest";
import { openMonitor, openNewMonitor } from "./monitorShowRequest";
import { useMonitorDelete, useShownMonitors } from "./monitorDelete";
import { rescueMonitorFocus } from "./monitorDeleteFocus";
import { monitorRowName, type MonitorNextStep } from "./monitorRow";
import { errorMessage } from "@/utils/errorMessage";
import { clock } from "@/utils/clock";

import { SidebarSectionHeader } from "@/components/Sidebar/SidebarSectionHeader";
import {
  sectionOpen,
  useSidebarSection,
  useSidebarSections,
} from "@/components/Sidebar/sidebarSections";
import { SidebarToolbar } from "@/components/Sidebar/SidebarToolbar";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { NETWORK_TOOL_QUICK_ACTIONS } from "@/utils/networkToolActions";
/**
 * How often the sidebar re-evaluates monitor ages/staleness. The backend poller
 * only emits on each check, so without this tick a long-interval monitor's
 * "checked N ago" tooltip line would freeze and it would never flip to overdue between
 * polls.
 */
const STALENESS_TICK_MS = 5_000;

/** A monitor as the shared reorder sees it: by its config's id. */
interface MonitorItem {
  id: string;
  monitor: HttpMonitorState;
}

/** The monitors as reorder items. */
function monitorItems(monitors: readonly HttpMonitorState[]): MonitorItem[] {
  return monitors.map((monitor) => ({ id: monitor.config.id, monitor }));
}

/** A monitor item's name, for the drag preview and the announcement. */
const monitorItemName = (item: MonitorItem) => monitorRowName(item.monitor);

/**
 * Searchable text of a monitor (#8161): the name its row shows and its web
 * address. Module-level so the shared list search's memo stays stable.
 */
const monitorSearchFields: ListFilterFields<HttpMonitorState> = (monitor) => [
  monitorRowName(monitor),
  monitor.config.url,
];

interface QuickActionProps {
  label: string;
  tool: NetworkTool;
}

/**
 * A launcher row (a quick action, "View open ports"): the shared tree row's
 * look, density and indent (#8145), so it lines up with the monitor rows. A
 * plain button, not a tree item: it opens a tool and joins no selection.
 */
function QuickAction({ label, tool }: QuickActionProps) {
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

/** The Network tools sections' ids in the one sections store (#8162). */
const NETWORK_SECTIONS = {
  quick: "networkTools.quickActions",
  monitors: "networkTools.monitors",
  local: "networkTools.thisComputer",
} as const;

/** Ids of the sections' content, named by their headers' `aria-controls`. */
const QUICK_CONTENT_ID = "network-quick-actions-content";
const MONITORS_CONTENT_ID = "network-monitors-content";
const LOCAL_CONTENT_ID = "network-this-computer-content";

/**
 * Sidebar panel for the Network Tools activity bar entry.
 *
 * Shows quick-action launchers, running HTTP monitors, and local utilities.
 * The one sidebar search (#8161) finds monitors by name and web address; the
 * launchers are tools, not list items, and stay shown.
 */
export function NetworkToolsSidebar() {
  // A deleted monitor is gone from the list at once; Undo brings it back (#6831).
  const httpMonitors = useShownMonitors(useAppStore((s) => s.httpMonitors));
  // The one sidebar search (#8161), over the monitors in the user's order.
  const {
    query,
    setQuery: setFilterQuery,
    filtered: shownMonitors,
  } = useListFilter(httpMonitors, monitorSearchFields);
  // The search hid every monitor (#8175): Monitors, filtered to zero, hides.
  const nothingMatches = httpMonitors.length > 0 && shownMonitors.length === 0;
  // The three sections fold like every view's and keep their state in the one
  // sections store (#8162).
  const quickSection = useSidebarSection(NETWORK_SECTIONS.quick);
  const monitorsSection = useSidebarSection(NETWORK_SECTIONS.monitors);
  const localSection = useSidebarSection(NETWORK_SECTIONS.local);
  const openMonitors = monitorsSection.setOpen;
  // A search shows its matches: it opens a closed Monitors, as Automations does.
  const setQuery = useCallback(
    (value: string) => {
      setFilterQuery(value);
      const { choices } = useSidebarSections.getState();
      if (value.trim() !== "" && !sectionOpen(choices, NETWORK_SECTIONS.monitors, true))
        openMonitors(true);
    },
    [setFilterQuery, openMonitors]
  );
  // The monitor just saved on the monitor page shows the shared mark (#8029).
  const justSaved = useJustSavedRowOf("monitors", (id) =>
    httpMonitors.some((m) => m.config.id === id)
  );
  // The names the list shows side by side: each is cut against them (#6461).
  const monitorNames = useSiblingNames(shownMonitors.map(monitorRowName));
  const setHttpMonitors = useAppStore((s) => s.setHttpMonitors);
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  const { remoteAgents } = useProjectedAgents();
  const connectAgent = useConnectAgent();
  /** The machine a monitor checks from, by name; none for this computer (#6039). */
  const runsOnOf = (monitor: HttpMonitorState): string | undefined => {
    const host = hostChoice(monitor.config.host);
    if (host.kind !== "agent") return undefined;
    return remoteAgents.find((a) => a.id === host.agentId)?.name ?? host.agentId;
  };

  // A ticking "now" so relative ages and the overdue flag refresh on their own
  // between check events — otherwise a long-interval monitor's dot would stay a
  // stale "up" until the next poll.
  const [now, setNow] = useState(() => clock.now());

  // Load monitors on mount.
  const refreshMonitors = useCallback(async () => {
    try {
      const monitors = await networkHttpMonitorList();
      setHttpMonitors(monitors);
    } catch (err) {
      frontendLog("network_sidebar", `Failed to load monitors: ${errorMessage(err)}`);
    }
  }, [setHttpMonitors]);

  useEffect(() => {
    void refreshMonitors();
  }, [refreshMonitors]);

  // Stay live: a monitor started while the sidebar is already mounted emits
  // `network-http-monitor-check` events (the first fires immediately on start).
  // Refetch on every check so a newly started monitor appears, and so running
  // monitors' status/latency stay current — without this the list only updated
  // on mount, manual Refresh, or stop (#986).
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    let unlistenChanged: (() => void) | null = null;
    const keep = (fn: () => void, into: (fn: () => void) => void) => (disposed ? fn() : into(fn));
    const failed = (err: unknown) =>
      frontendLog("network_sidebar", `Failed to subscribe to checks: ${errorMessage(err)}`);
    onHttpMonitorCheck(() => {
      void refreshMonitors();
    })
      .then((fn) => keep(fn, (f) => (unlisten = f)))
      .catch(failed);
    // Its agent went or came back (#6052): the row says so without a check.
    onHttpMonitorChanged(() => {
      void refreshMonitors();
    })
      .then((fn) => keep(fn, (f) => (unlistenChanged = f)))
      .catch(failed);

    return () => {
      disposed = true;
      unlisten?.();
      unlistenChanged?.();
    };
  }, [refreshMonitors]);

  // Advance "now" on a fixed cadence so ages age and overdue monitors surface
  // without needing a check event to arrive.
  useEffect(() => {
    const id = clock.setInterval(() => setNow(clock.now()), STALENESS_TICK_MS);
    return () => clock.clearInterval(id);
  }, []);

  const handleStopMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorStop(id);
        await refreshMonitors();
      } catch (err) {
        frontendLog("network_sidebar", `Failed to stop monitor: ${errorMessage(err)}`);
        toast.failure({
          title: "Couldn't stop monitor",
          reason: err,
          retry: () => void handleStopMonitor(id),
        });
      }
    },
    [refreshMonitors]
  );

  const handlePauseMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorPause(id);
        await refreshMonitors();
      } catch (err) {
        frontendLog("network_sidebar", `Failed to pause monitor: ${errorMessage(err)}`);
        toast.failure({
          title: "Couldn't pause monitor",
          reason: err,
          retry: () => void handlePauseMonitor(id),
        });
      }
    },
    [refreshMonitors]
  );

  const handleResumeMonitor = useCallback(
    async (id: string) => {
      try {
        await networkHttpMonitorResume(id);
        await refreshMonitors();
      } catch (err) {
        frontendLog("network_sidebar", `Failed to resume monitor: ${errorMessage(err)}`);
        toast.failure({
          title: "Couldn't resume monitor",
          reason: err,
          retry: () => void handleResumeMonitor(id),
        });
      }
    },
    [refreshMonitors]
  );

  const monitorsRef = useRef<HTMLDivElement>(null);
  /**
   * The one delete flow (#7909): confirm, then Undo (#6831); its checks go
   * only once the Undo window ends. Focus moves to the next row, the previous
   * one or the heading (#6850).
   */
  const monitorDelete = useMonitorDelete((monitor) => {
    if (monitorsRef.current) rescueMonitorFocus(monitorsRef.current, monitor.config.id);
  });
  const requestMonitorDelete = monitorDelete.request;
  const handleRemoveMonitor = useCallback(
    (id: string) => {
      const monitor = httpMonitors.find((m) => m.config.id === id);
      if (monitor) requestMonitorDelete(monitor);
    },
    [httpMonitors, requestMonitorDelete]
  );

  /** Whether the agent `monitor` runs on is connected. */
  const agentConnected = (monitor: HttpMonitorState): boolean => {
    const host = hostChoice(monitor.config.host);
    return (
      host.kind === "agent" &&
      remoteAgents.find((a) => a.id === host.agentId)?.connectionState === "connected"
    );
  };

  /**
   * A reason's next step: connect its agent, or open the monitor page with it
   * in the form to set it up again (#7955: the page lists it no second time).
   */
  const handleNextStep = (step: MonitorNextStep["id"], id: string) => {
    const monitor = httpMonitors.find((m) => m.config.id === id);
    const host = monitor ? hostChoice(monitor.config.host) : undefined;
    if (step === "connectAgent" && host?.kind === "agent") {
      void connectAgent(host.agentId);
      return;
    }
    useMonitorEditRequest.getState().request(id, "repair");
    openNetworkDiagnosticTab("http-monitor");
  };

  /** Open the monitor page showing `id`'s checks (#6830). */
  const handleOpenMonitor = useCallback((id: string) => openMonitor(id), []);

  /** Open the monitor page with `id` in its form (#6343). */
  const handleEditMonitor = useCallback(
    (id: string) => {
      useMonitorEditRequest.getState().request(id);
      openNetworkDiagnosticTab("http-monitor");
    },
    [openNetworkDiagnosticTab]
  );

  // F2 and the row menu's Rename rename a monitor in place (#7908): the same
  // update its form makes, with only the name changed.
  const monitorRename = useInlineRename({
    rename: async (id, name) => {
      const c = httpMonitors.find((m) => m.config.id === id)?.config;
      if (!c) return;
      try {
        await networkHttpMonitorUpdate(
          id,
          c.url,
          c.intervalMs,
          c.method,
          c.expectedStatus,
          c.timeoutMs,
          c.host,
          c.allowPrivateNetwork,
          name,
          c.description
        );
        await refreshMonitors();
      } catch (err) {
        toast.failure({ title: "Couldn't rename monitor", reason: err });
      }
    },
    focusRow: (id) => monitorNav.focusRow(shownMonitors.findIndex((m) => m.config.id === id)),
  });
  // The user's order (#7977): drag, the move keys and the menu's Move up /
  // down, the same as in Connections (#7906).
  const allMonitors = useAppStore((s) => s.httpMonitors);
  const reorderHttpMonitors = useAppStore((s) => s.reorderHttpMonitors);
  const shownItems = useMemo(() => monitorItems(shownMonitors), [shownMonitors]);
  const allItems = useMemo(() => monitorItems(allMonitors), [allMonitors]);
  const moves = useListMoves({
    visible: shownItems,
    all: allItems,
    reorder: reorderHttpMonitors,
    nameOf: monitorItemName,
  });
  // Roving keys over the monitors (#7908): Enter opens, F2 renames, Delete deletes.
  const monitorNav = useFlatRovingNav<HttpMonitorState, HTMLElement>(
    shownMonitors,
    monitorRowName,
    (m) => handleOpenMonitor(m.config.id),
    {
      onRename: (m) => monitorRename.start(m.config.id),
      onDelete: (m) => handleRemoveMonitor(m.config.id),
      onMove: (m, delta) => moves.moveBy(m.config.id, delta),
    }
  );

  return (
    <div className="network-sidebar" data-testid="network-tools-sidebar">
      {/* The shared header order (#8145): the toolbar, New monitor first. */}
      <SidebarToolbar
        aria-label="Network tools actions"
        actions={[
          {
            id: "new-monitor",
            label: "New monitor",
            icon: <Plus size={ICON_SIZE.sm} />,
            primary: true,
            onClick: openNewMonitor,
            testId: "network-new-monitor",
          },
        ]}
        data-testid="network-tools-toolbar"
      />
      {/* The one search, under the toolbar and above the sections (#8161). */}
      <SidebarSearch
        things="monitors"
        hasItems={httpMonitors.length > 0}
        value={query}
        onValueChange={setQuery}
        nothingMatches={nothingMatches}
        noResultsTestId="network-monitors-no-results"
        noResultsClearTestId="network-monitors-clear-search"
        data-testid="network-monitor-search"
      />
      {/* Quick Actions */}
      <div className="network-sidebar__section" data-testid="network-quick-actions-section">
        <SidebarSectionHeader
          title="Quick actions"
          collapse={{
            expanded: quickSection.open,
            onToggle: quickSection.toggle,
            controls: QUICK_CONTENT_ID,
            testId: "network-quick-actions-toggle",
          }}
          data-testid="network-quick-actions-header"
        />
        {quickSection.open && (
          <div id={QUICK_CONTENT_ID}>
            {/* The palette offers the same list (#7089). */}
            {NETWORK_TOOL_QUICK_ACTIONS.map(({ tool, label }) => (
              <QuickAction key={tool} label={label} tool={tool} />
            ))}
          </div>
        )}
      </div>

      {/* HTTP Monitors. Hidden while the search hides every monitor: the
          search's no-results block says so, as in every view (#8175). */}
      <div
        ref={monitorsRef}
        className="network-sidebar__section"
        data-testid="network-monitors-section"
        hidden={nothingMatches}
      >
        {/* The h3 holds the title only (#6626), so the heading's name is
            "Monitors" and the Refresh button stays outside it. Focusable by
            script only: focus lands there once the last monitor is deleted
            (#6850). Refresh is a shared responsive section action (#8145). */}
        <SidebarSectionHeader
          title="Monitors"
          // Closed, the header says how many there are, as All automations does.
          count={
            monitorsSection.open || httpMonitors.length === 0 ? undefined : httpMonitors.length
          }
          collapse={{
            expanded: monitorsSection.open,
            onToggle: monitorsSection.toggle,
            controls: MONITORS_CONTENT_ID,
            testId: "network-monitors-toggle",
          }}
          headingTabIndex={-1}
          headingTestId="network-monitors-heading"
          actionsLabel="Monitor actions"
          actions={[
            {
              // Labelled, not icon-only (#6503); the name says what it refreshes.
              id: "refresh",
              label: "Refresh monitors",
              shortLabel: "Refresh",
              icon: <RefreshCw size={ICON_SIZE.xs} />,
              onClick: refreshMonitors,
              testId: "network-refresh-monitors",
            },
          ]}
          data-testid="network-monitors-header"
        />
        {monitorsSection.open && (
          <div id={MONITORS_CONTENT_ID}>
            {httpMonitors.length === 0 && (
              // The shared sub-section empty (#6579): one primary button for the
              // first step, as every empty area has.
              <SidebarEmptyState
                compact
                icon={HeartPulse}
                title="No monitors yet"
                purpose="A monitor checks a web address at set times and tells you when it stops answering."
                primaryAction={{
                  label: "New monitor",
                  icon: <Plus size={ICON_SIZE.sm} />,
                  onClick: openNewMonitor,
                  testId: "network-monitors-empty-new",
                }}
                data-testid="network-monitors-empty"
              />
            )}
            {shownMonitors.length > 0 && (
              // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys
              <div
                role="tree"
                aria-label="Monitors"
                className="network-sidebar__monitors"
                data-testid="network-monitors-list"
                onKeyDown={monitorNav.onKeyDown}
              >
                <ReorderList
                  type={MONITOR_REORDER_TYPE}
                  items={allItems}
                  onReorder={moves.onReorder}
                  nameOf={(id) => {
                    const item = allItems.find((i) => i.id === id);
                    return item ? monitorItemName(item) : id;
                  }}
                >
                  {shownMonitors.map((m, index) => {
                    return (
                      <MonitorRow
                        onMove={(delta) => moves.moveBy(m.config.id, delta)}
                        canMove={(delta) => moves.canMoveBy(m.config.id, delta)}
                        key={m.config.id}
                        rowProps={monitorNav.getRowProps(index)}
                        rename={monitorRename.fieldFor(m.config.id, monitorRowName(m))}
                        onRename={monitorRename.start}
                        monitor={m}
                        justSaved={m.config.id === justSaved?.id}
                        host={hostChoice(m.config.host)}
                        agentConnected={agentConnected(m)}
                        onNextStep={handleNextStep}
                        now={now}
                        onStop={handleStopMonitor}
                        onPause={handlePauseMonitor}
                        onResume={handleResumeMonitor}
                        onRemove={handleRemoveMonitor}
                        onOpen={handleOpenMonitor}
                        onEdit={handleEditMonitor}
                        runsOn={runsOnOf(m)}
                        siblingNames={monitorNames}
                      />
                    );
                  })}
                </ReorderList>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Local Utilities */}
      <div className="network-sidebar__section" data-testid="network-this-computer-section">
        <SidebarSectionHeader
          title="This computer"
          collapse={{
            expanded: localSection.open,
            onToggle: localSection.toggle,
            controls: LOCAL_CONTENT_ID,
            testId: "network-this-computer-toggle",
          }}
          data-testid="network-this-computer-header"
        />
        {localSection.open && (
          <div id={LOCAL_CONTENT_ID}>
            <QuickAction label="View open ports" tool="open-ports" />
          </div>
        )}
      </div>
      {monitorDelete.dialog}
    </div>
  );
}
