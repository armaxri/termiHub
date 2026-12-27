import { useCallback, useMemo, useState, type Ref } from "react";
import { HeartPulse, Plus } from "lucide-react";
import { hostChoice } from "@/utils/hostChoice";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useAppStore } from "@/store/appStore";
import {
  networkHttpMonitorReorder,
  networkHttpMonitorStart,
  networkHttpMonitorUpdate,
} from "@/services/networkApi";
import { quoteName } from "@/utils/joinWords";
import type { HttpMonitorState } from "@/types/network";
import type { SearchHit } from "@/utils/searchHighlight";
import { ShowOnlyChips, ShowOnlyShown, SidebarEmptyState, toast } from "@/components/ui";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useListMoves } from "@/hooks/useListReorder";
import { ReorderList } from "@/components/ui/ReorderList";
import { useJustSavedRowOf } from "@/hooks/useJustSavedRow";
import { SidebarSectionHeader } from "@/components/Sidebar/SidebarSectionHeader";
import { GROUP_LINE_CLASS, GroupCounts } from "@/components/Sidebar/GroupCounts";
import type { SidebarSection } from "@/components/Sidebar/sidebarSections";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MONITOR_REORDER_TYPE, MonitorRow } from "./MonitorListRow";
import { useMonitorEditRequest } from "./monitorEditRequest";
import { openMonitor, openNewMonitor } from "./monitorShowRequest";
import {
  monitorOnlyLabel,
  monitorProblems,
  monitorRowName,
  monitorRunControl,
  monitorShownBy,
  type MonitorNextStep,
  type MonitorProblem,
} from "./monitorRow";
import { MONITORS_CONTENT_ID } from "./networkSidebarSections";
import { useSidebarMonitors } from "./useSidebarMonitors";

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

interface MonitorsSectionProps {
  /** Every monitor in the user's order, a deleted one already gone (#6831). */
  httpMonitors: HttpMonitorState[];
  /** The monitors the sidebar search shows (#8161). */
  shownMonitors: HttpMonitorState[];
  /** The search hid every monitor (#8175): the section hides. */
  nothingMatches: boolean;
  /** A search runs: its matches show, not the counts (as in Services). */
  searching: boolean;
  /** The section's fold state in the one sections store (#8162). */
  section: SidebarSection;
  /** The section's element, where focus is rescued after a delete (#6850). */
  sectionRef: Ref<HTMLDivElement>;
  /** Start the one delete flow for a monitor (#7909). */
  requestDelete: (monitor: HttpMonitorState) => void;
  /** Why a monitor matched the sidebar search (#8570). */
  hitOf: (monitor: HttpMonitorState) => SearchHit;
}

/** How many problems the header names; the rest is in its tooltip, as on a Services group's line. */
const NAMED_PROBLEMS = 2;

/**
 * The Network tools sidebar's Monitors section: its folding header, the
 * first-use empty and the live, reorderable monitor tree with its roving keys,
 * in-place rename and row actions.
 */
export function MonitorsSection({
  httpMonitors,
  shownMonitors: searchedMonitors,
  nothingMatches,
  searching,
  section: monitorsSection,
  sectionRef,
  requestDelete: requestMonitorDelete,
  hitOf,
}: MonitorsSectionProps) {
  // The monitor just saved on the monitor page shows the shared mark (#8029).
  const justSaved = useJustSavedRowOf("monitors", (id) =>
    httpMonitors.some((m) => m.config.id === id)
  );
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  const { remoteAgents } = useProjectedAgents();
  const connectAgent = useConnectAgent();
  /** The machine a monitor checks from, by name; none for this computer (#6039). */
  const runsOnOf = (monitor: HttpMonitorState): string | undefined => {
    const host = hostChoice(monitor.config.host);
    if (host.kind !== "agent") return undefined;
    return remoteAgents.find((a) => a.id === host.agentId)?.name ?? host.agentId;
  };

  const { now, refreshMonitors, handleStopMonitor, handlePauseMonitor, handleResumeMonitor } =
    useSidebarMonitors();

  // What needs a look, as Services counts it (#9344): the same state word each
  // row shows, so a chip always matches the rows behind it. Pressing one shows
  // only those rows; pressing it again, or Show all, shows all of them.
  const problems = monitorProblems(httpMonitors, now);
  const [only, setOnly] = useState<MonitorProblem | null>(null);
  // A count that is gone (its monitors recovered) shows all rows again.
  const filter = only !== null && problems.some((p) => p.id === only) ? only : null;
  const showCounts = !searching && problems.length > 0;
  const shownMonitors = useMemo(
    () => searchedMonitors.filter((m) => monitorShownBy(m, filter, now)),
    [searchedMonitors, filter, now]
  );
  // The names the list shows side by side: each is cut against them (#6461).
  const monitorNames = useSiblingNames(shownMonitors.map(monitorRowName));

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

  /**
   * Duplicate (#9686): a new monitor with the same settings, named "Copy of
   * …" as every list names a copy, right after its original. Like any new
   * monitor it starts checking; its row is the confirmation (#5859).
   */
  const handleDuplicateMonitor = useCallback(
    async (id: string) => {
      const original = httpMonitors.find((m) => m.config.id === id);
      if (!original) return;
      const c = original.config;
      const label = monitorRowName(original);
      const name = `Copy of ${label}`;
      try {
        const copyId = await networkHttpMonitorStart(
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
        const ids = useAppStore
          .getState()
          .httpMonitors.map((m) => m.config.id)
          .filter((other) => other !== copyId);
        const at = ids.indexOf(id);
        ids.splice(at < 0 ? ids.length : at + 1, 0, copyId);
        await networkHttpMonitorReorder(ids);
      } catch (err) {
        toast.failure({ title: `Couldn't duplicate ${quoteName(label)}`, reason: err });
      }
      await refreshMonitors();
    },
    [httpMonitors, refreshMonitors]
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
  // The row's run control, its hover action: Space does it too (#9580).
  const runHandlers = {
    resume: handleResumeMonitor,
    pause: handlePauseMonitor,
    stop: handleStopMonitor,
  } as const;
  // Roving keys over the monitors (#7908): Enter opens, F2 renames, Delete
  // deletes, Space resumes, pauses or stops it, as its hover action (#9580).
  const monitorNav = useFlatRovingNav<HttpMonitorState, HTMLElement>(
    shownMonitors,
    monitorRowName,
    (m) => handleOpenMonitor(m.config.id),
    {
      onRename: (m) => monitorRename.start(m.config.id),
      onDelete: (m) => handleRemoveMonitor(m.config.id),
      onMove: (m, delta) => moves.moveBy(m.config.id, delta),
      onRun: (m) => {
        const control = monitorRunControl(m, hostChoice(m.config.host));
        if (control) void runHandlers[control](m.config.id);
      },
      canRun: (m) => monitorRunControl(m, hostChoice(m.config.host)) !== null,
    }
  );

  return (
    <>
      {/* HTTP Monitors. Hidden while the search hides every monitor: the
          search's no-results block says so, as in every view (#8175). */}
      <div
        ref={sectionRef}
        className="network-sidebar__section"
        data-testid="network-monitors-section"
        hidden={nothingMatches}
      >
        {/* The h3 holds the title only (#6626), so the heading's name is
            "Monitors". Focusable by script only: focus lands there once the
            last monitor is deleted (#6850). No Refresh (#8180): the list is
            live, refetched on every check and on agent changes (#986, #6052). */}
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
          // What needs a look, in the group-line style of Services' groups
          // (#9344): its tooltip names every count, the line the first two,
          // open or closed; not while the chips under it say the same.
          hint={problems.length > 0 ? problems.map((p) => p.label).join(" · ") : undefined}
          className={GROUP_LINE_CLASS}
          actions={
            problems.length > 0 && !(monitorsSection.open && showCounts) ? (
              <GroupCounts
                parts={problems.slice(0, NAMED_PROBLEMS)}
                problem
                data-testid="network-monitors-problems"
              />
            ) : undefined
          }
          headingTabIndex={-1}
          headingTestId="network-monitors-heading"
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
            {showCounts && (
              <ShowOnlyChips<MonitorProblem>
                chips={problems}
                only={filter}
                onOnly={setOnly}
                chipTestId={(id) => `monitor-count-${id}`}
                data-testid="network-monitors-counts"
              />
            )}
            {filter !== null && shownMonitors.length > 0 && (
              <ShowOnlyShown
                label={monitorOnlyLabel(filter)}
                onShowAll={() => setOnly(null)}
                showAllTestId="network-monitors-show-all"
                data-testid="network-monitors-shown"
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
                        onDuplicate={(id) => void handleDuplicateMonitor(id)}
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
                        searchHit={hitOf(m)}
                      />
                    );
                  })}
                </ReorderList>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
