import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CalendarClock, Pause, Play, Plus } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { Button, toast, SidebarEmptyState } from "@/components/ui";
import { failureGlyph, warningGlyph } from "@/components/Sidebar/wordMark";
import { MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import {
  showHistoryInSidebar,
  useAutomationSections,
} from "@/components/AutomationSidebar/automationSections";
import { SidebarSectionHeader } from "@/components/Sidebar/SidebarSectionHeader";
import { useElementWidth } from "@/hooks/useElementWidth";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useJustSavedRow } from "@/hooks/useJustSavedRow";
import { hiddenSchedules } from "@/store/hiddenWhileDeleting";
import { itemId, useWithoutHidden } from "@/utils/undoableDelete";
import { useSiblingNames } from "@/hooks/useSiblingNames";
import type { ScheduleView } from "@/types/schedule";
import { t } from "@/i18n/catalog";
import { SCHEDULE_REORDER_TYPE, ScheduleRow } from "./ScheduleRow";
import { useListMoves } from "@/hooks/useListReorder";
import { ReorderList } from "@/components/ui/ReorderList";
import { ScheduleSwitchOn } from "./ScheduleSwitchOn";
import { ScheduleRunNow } from "./ScheduleRunNow";
import { stopScheduledRun } from "@/store/scheduledRunStops";
import { concernText, lastRunAttention } from "./scheduleStatus";
import { useScheduleLabels } from "./useScheduleLabels";
import { pauseAllLabel, pauseSchedules } from "./pauseSchedules";
import { useScheduleFirstStep } from "./useScheduleFirstStep";
import { MissingStep } from "@/components/Sidebar/MissingStep";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { ROW_JUST_SAVED_MS } from "@/components/ui/rowState";
import "./Schedules.css";
import { clock } from "@/utils/clock";
import { modalIsOpen, onEachFrame } from "@/services/frameFocus";

/**
 * Header content width (px) below which "Pause all" moves into the header's
 * one "…" (#4709, #8192): the title, the labelled action and the "+" no longer
 * fit on one line under it. A header action is never icon-only but for its
 * New plus (docs/design-system.md, "Header order").
 */
export const SCHEDULES_HEADER_COMPACT_WIDTH = 220;

/**
 * The compact width while the schedules are paused (#8162): the title carries
 * its state ("Schedules · Paused") and needs more room, and the state is never
 * cut while "Resume" still shows its label. The action folds into the "…" first.
 */
export const SCHEDULES_HEADER_PAUSED_COMPACT_WIDTH = 280;

/** A schedule's name, for the move announcement. */
const scheduleName = (schedule: ScheduleView) => schedule.name;

/**
 * The schedules list: one {@link ScheduleRow} per schedule, with its
 * switch (the first time it is switched on asks for confirmation of the target
 * hosts), edit and delete, and the global pause switch. What ran, and what did
 * not, is in the one History (#6024). Lives in the Automations sidebar, where it collapses to
 * its header (#5818), and in Settings → Schedules (#4623).
 */
export interface SchedulesSectionProps {
  /**
   * Render the "Schedules" section header (default `true`). A page that already
   * titles itself "Schedules" passes `false` and gets a plain toolbar instead,
   * so the title is not repeated (#5633).
   */
  showTitle?: boolean;
  /** Make the titled section collapsible (#5818); absent = always open. */
  collapse?: { expanded: boolean; onChange: (expanded: boolean) => void };
}

/** Renders the schedules list; see the module notes above. */
export function SchedulesSection({ showTitle = true, collapse }: SchedulesSectionProps) {
  const contentId = useId();
  const open = collapse?.expanded ?? true;
  // A deleted schedule is hidden while its delete can be undone (#7909).
  const schedules = useWithoutHidden(
    hiddenSchedules,
    useAppStore((s) => s.schedules),
    itemId
  );
  // The names the list shows side by side: each is cut against them (#6461).
  const scheduleNames = useSiblingNames(schedules.map((s) => s.name));
  const paused = useAppStore((s) => s.schedulesPaused);
  const setScheduleEnabled = useAppStore((s) => s.setScheduleEnabled);
  const deleteSchedule = useAppStore((s) => s.deleteSchedule);
  const openScheduleEditor = useAppStore((s) => s.openScheduleEditor);
  const saveSchedule = useAppStore((s) => s.saveSchedule);
  const duplicateSchedule = useAppStore((s) => s.duplicateSchedule);
  const labels = useScheduleLabels();
  // A fresh profile: no automation, or no connection to run it on (#9987).
  const firstStep = useScheduleFirstStep();
  const [confirming, setConfirming] = useState<ScheduleView | null>(null);
  const [runningNow, setRunningNow] = useState<ScheduleView | null>(null);
  const [headerRef, headerWidth] = useElementWidth<HTMLElement>();
  const compactHeader =
    headerWidth !== null &&
    headerWidth < (paused ? SCHEDULES_HEADER_PAUSED_COMPACT_WIDTH : SCHEDULES_HEADER_COMPACT_WIDTH);

  const scheduleDelete = useUndoableDelete<{ id: string; name: string }>({
    entity: "schedule",
    describe: ({ name }) => ({ name }),
    removal: {
      hidden: hiddenSchedules,
      id: ({ id }) => id,
      commit: ({ id }) => deleteSchedule(id),
      toastTestId: "schedule-delete-undo-toast",
    },
  });

  // F2 and the row menu's Rename rename a schedule in place (#7908).
  const renameSchedule = useCallback(
    async (id: string, name: string) => {
      const s = schedules.find((x) => x.id === id);
      if (!s) return;
      try {
        await saveSchedule({
          id,
          name,
          description: s.description,
          action: s.action,
          targets: s.targets,
          rule: s.rule,
          missedRuns: s.missedRuns,
          connectIfNeeded: s.connectIfNeeded,
        });
      } catch (err) {
        toast.failure({ title: `Couldn't rename schedule`, reason: err });
      }
    },
    [schedules, saveSchedule]
  );
  const renaming = useInlineRename({
    rename: renameSchedule,
    focusRow: (id) => nav.focusRow(schedules.findIndex((s) => s.id === id)),
  });
  // The user's order (#7906): drag, the move keys and the menu's Move up /
  // down, the same as in Connections.
  const allSchedules = useAppStore((s) => s.schedules);
  const reorderSchedules = useAppStore((s) => s.reorderSchedules);
  const moves = useListMoves({
    visible: schedules,
    all: allSchedules,
    reorder: reorderSchedules,
    nameOf: scheduleName,
  });
  const nav = useFlatRovingNav<ScheduleView, HTMLElement>(
    schedules,
    (s) => s.name,
    (s) => openScheduleEditor({ scheduleId: s.id }),
    {
      onRename: (s) => renaming.start(s.id),
      onDelete: (s) => scheduleDelete.request({ id: s.id, name: s.name }),
      onMove: (s, delta) => moves.moveBy(s.id, delta),
      // Space switches the row, its hover action (#9554); the first switch-on
      // still asks for confirmation.
      onRun: (s) => handleToggle(s, !s.enabled),
    }
  );

  const enable = useCallback(
    async (s: ScheduleView, enabled: boolean) => {
      try {
        await setScheduleEnabled(s.id, enabled, false);
      } catch (err) {
        toast.failure({ title: `Couldn't update schedule`, reason: err });
      }
    },
    [setScheduleEnabled]
  );

  const handleToggle = useCallback(
    (s: ScheduleView, enabled: boolean) => {
      // The first enable must be confirmed; later toggles need no prompt.
      if (enabled && !s.confirmedAt) setConfirming(s);
      else void enable(s, enabled);
    },
    [enable]
  );

  const handleDuplicate = useCallback(
    (s: ScheduleView) => {
      duplicateSchedule(s.id).catch((err: unknown) =>
        toast.failure({ title: `Couldn't duplicate “${s.name}”`, reason: err })
      );
    },
    [duplicateSchedule]
  );

  // The one pause of the header and the status-bar chip (#10266).
  const handlePause = pauseSchedules;

  // The schedule just saved: its row is tinted and brought into view, so the
  // user sees at once whether it is on (#6024).
  // The mark is the shared one (#7954): it plays out once the row shows.
  const saved = useAutomationSections((s) => s.savedSchedule);
  const rowExists = saved !== null && schedules.some((s) => s.id === saved.id);
  const justSaved = useJustSavedRow(saved, rowExists && open);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!justSaved || !rowExists || !open) return;
    listRef.current
      ?.querySelector(`[data-testid="schedule-row-${justSaved.id}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [justSaved, rowExists, open]);

  // Asked to show one schedule (#10266, the status-bar chip's menu): once its
  // row renders in the open section, it is selected, focused and in view.
  // Only the sidebar's section answers; the Settings page's has no collapse.
  const scheduleReveal = useAutomationSections((s) => s.scheduleReveal);
  const clearScheduleReveal = useAutomationSections((s) => s.clearScheduleReveal);
  useEffect(() => {
    if (scheduleReveal === null || collapse === undefined || !open) return;
    const { id } = scheduleReveal;
    const shown = schedules.some((s) => s.id === id);
    // Rows render after the section opens; one deleted meanwhile is not shown.
    if (!shown && allSchedules.some((s) => s.id === id)) return;
    clearScheduleReveal();
    if (!shown) return;
    // The menu that asked still holds the focus in its trap while it closes.
    onEachFrame(() => {
      if (modalIsOpen() || document.querySelector("[role='menu']")) return false;
      const row = listRef.current?.querySelector<HTMLElement>(
        `[data-testid="schedule-item-${id}"]`
      );
      if (!row) return false;
      row.scrollIntoView?.({ block: "nearest" });
      // Its focus selects it, as a click would.
      row.focus();
      return true;
    });
  }, [scheduleReveal, collapse, open, schedules, allSchedules, clearScheduleReveal]);

  // Opened from Settings or the status bar: the section takes the focus and is
  // marked for a moment, so the user sees what changed (#5860).
  const revealed = useAutomationSections((s) => s.schedulesRevealed);
  const [shownReveal, setShownReveal] = useState(revealed);
  const revealing = collapse !== undefined && revealed > shownReveal;
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!revealing || !open) return;
    sectionRef.current?.scrollIntoView?.({ block: "nearest" });
    sectionRef.current?.focus({ preventScroll: true });
    const timer = clock.setTimeout(() => setShownReveal(revealed), ROW_JUST_SAVED_MS);
    return () => clock.clearTimeout(timer);
  }, [revealing, open, revealed]);

  // Neither a closed section nor the fold hides a schedule that needs attention.
  const concerns = schedules.map(lastRunAttention);
  const failed = concerns.filter((c) => c === "error").length;
  const notRun = concerns.filter((c) => c === "warning").length;
  const count = collapse && schedules.length > 0 ? ` (${schedules.length})` : "";
  const suffix = paused ? ` · ${t("schedule.state.paused")}` : count;
  const concern = concernText(failed, notRun);
  const pauseLabel = pauseAllLabel(paused);
  // There is nothing to pause while no schedule is switched on (#6734);
  // a pause left on stays reachable so it can be undone.
  const anyOn = schedules.some((s) => s.enabled);
  const pausable = anyOn || paused;
  const pauseIcon = paused ? <Play size={ICON_SIZE.xs} /> : <Pause size={ICON_SIZE.xs} />;
  const pauseShort = paused ? "Resume" : "Pause all";

  const openNew = () => {
    collapse?.onChange(true);
    openScheduleEditor();
  };

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      className={`schedules ${showTitle ? "" : "schedules--page"} ${revealing && open ? "schedules--revealed" : ""}`}
      data-open={open ? "true" : "false"}
      data-revealed={revealing && open ? "true" : undefined}
      data-testid="schedules-section"
      aria-label="Schedules"
    >
      {showTitle ? (
        <SidebarSectionHeader
          ref={headerRef}
          title="Schedules"
          // The header of the sidebar is narrow: words before the icon.
          icon={collapse ? undefined : <CalendarClock size={ICON_SIZE.xs} aria-hidden="true" />}
          suffix={suffix || undefined}
          collapse={
            collapse
              ? {
                  expanded: open,
                  onToggle: () => collapse.onChange(!open),
                  controls: contentId,
                  testId: "schedules-section-toggle",
                }
              : undefined
          }
          data-testid="schedules-header"
          // The header follows the toolbar rules (#8180, #8192): Pause all is
          // labelled while it fits beside the title and folds into the one "…"
          // when it does not, so "Schedules · Paused" is never cut while it shows.
          actionsLabel="Schedules actions"
          actions={[
            ...(pausable && !compactHeader
              ? [
                  {
                    id: "pause",
                    label: pauseLabel,
                    shortLabel: pauseShort,
                    icon: pauseIcon,
                    onClick: () => handlePause(!paused),
                    testId: "schedules-pause-toggle",
                  },
                ]
              : []),
            {
              id: "new",
              label: "New schedule",
              icon: <Plus size={ICON_SIZE.xs} />,
              iconOnly: true,
              primary: true,
              onClick: openNew,
              // Never a dialog that cannot be saved: off, saying why (#9987).
              ...(firstStep ? { disabled: true, tooltip: firstStep.needs } : {}),
              testId: "schedules-new-btn",
            },
          ]}
          menuEntries={
            pausable && compactHeader
              ? [
                  {
                    id: "pause",
                    label: pauseLabel,
                    icon: paused ? <Play size={ICON_SIZE.sm} /> : <Pause size={ICON_SIZE.sm} />,
                    onSelect: () => void handlePause(!paused),
                    testId: "schedules-pause-toggle",
                  },
                ]
              : undefined
          }
        />
      ) : (
        <div className="schedules__toolbar" data-testid="schedules-toolbar">
          {schedules.length > 0 ? (
            <Button
              variant="secondary"
              size="sm"
              data-testid="schedules-new-btn"
              icon={<Plus size={ICON_SIZE.xs} />}
              onClick={() => openScheduleEditor()}
            >
              New schedule
            </Button>
          ) : null}
          {pausable ? (
            <Button
              variant="ghost"
              size="sm"
              icon={pauseIcon}
              aria-label={pauseLabel}
              onClick={() => handlePause(!paused)}
              data-testid="schedules-pause-toggle"
            >
              {pauseShort}
            </Button>
          ) : null}
        </div>
      )}
      {showTitle && concern !== "" ? (
        // On a line of its own: the header keeps its words.
        <button
          type="button"
          className="schedules__concern"
          onClick={() => collapse?.onChange(true)}
          data-testid="schedules-concern"
        >
          {/* The mark its rows draw (#8585): the failure octagon or the warning
              triangle, so "failed" and "not run" differ by more than colour. */}
          {failed > 0
            ? failureGlyph(MEANING_TONE_CLASS.failure)
            : warningGlyph(MEANING_TONE_CLASS.warning)}
          {concern}
        </button>
      ) : null}
      {!open ? null : schedules.length === 0 ? (
        <div id={contentId}>
          <SidebarEmptyState
            compact
            icon={CalendarClock}
            title="No schedules yet"
            purpose={
              <>
                {t("schedule.empty.purpose")}
                {firstStep && (
                  <>
                    {" "}
                    <MissingStep
                      needs={firstStep.needs}
                      step={firstStep.step}
                      onStep={firstStep.onStep}
                      testId={`schedules-empty-new-${firstStep.kind}`}
                    />
                  </>
                )}
              </>
            }
            primaryAction={{
              label: "New schedule",
              icon: <Plus size={ICON_SIZE.sm} />,
              onClick: () => openScheduleEditor(),
              disabledReason: firstStep?.needs ?? null,
              testId: "schedules-empty-new-btn",
            }}
            data-testid="schedules-empty"
          />
        </div>
      ) : (
        // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys
        <div
          ref={listRef}
          id={contentId}
          className="schedules__list"
          data-testid="schedules-list"
          role="tree"
          aria-label="Schedules"
          onKeyDown={nav.onKeyDown}
        >
          <ReorderList
            type={SCHEDULE_REORDER_TYPE}
            items={allSchedules}
            onReorder={moves.onReorder}
            nameOf={(id) => allSchedules.find((s) => s.id === id)?.name ?? id}
          >
            {schedules.map((s, index) => {
              return (
                <ScheduleRow
                  key={s.id}
                  rowProps={nav.getRowProps(index)}
                  rename={renaming.fieldFor(s.id, s.name)}
                  onRename={() => renaming.start(s.id)}
                  schedule={s}
                  paused={paused}
                  action={labels.actionLabel(s.action)}
                  targets={labels.targets(s.targets).label}
                  siblingNames={scheduleNames}
                  blocked={labels.blockedReason(s)}
                  repairable={labels.targets(s.targets).gone !== null}
                  onRepair={() =>
                    openScheduleEditor({ scheduleId: s.id, startAtConnections: true })
                  }
                  justSaved={justSaved?.id === s.id}
                  onToggle={(next) => handleToggle(s, next)}
                  onRunNow={() => setRunningNow(s)}
                  onStop={() => stopScheduledRun(s.id)}
                  onDuplicate={() => handleDuplicate(s)}
                  onEdit={() => openScheduleEditor({ scheduleId: s.id })}
                  onShowHistory={() => showHistoryInSidebar(s.action.automationId)}
                  onDelete={() => scheduleDelete.request({ id: s.id, name: s.name })}
                  onMove={(delta) => moves.moveBy(s.id, delta)}
                  canMove={(delta) => moves.canMoveBy(s.id, delta)}
                />
              );
            })}
          </ReorderList>
        </div>
      )}
      <ScheduleSwitchOn schedule={confirming} onDone={() => setConfirming(null)} />
      <ScheduleRunNow schedule={runningNow} onDone={() => setRunningNow(null)} />
      {scheduleDelete.dialog}
    </section>
  );
}
