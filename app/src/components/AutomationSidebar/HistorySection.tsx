import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { History, Trash2, X } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Select,
  ShowOnlyChips,
  ShowOnlyShown,
  Tooltip,
  TruncatedText,
  toast,
} from "@/components/ui";
import { SidebarSectionHeader } from "@/components/Sidebar/SidebarSectionHeader";
import { t, tf } from "@/i18n/catalog";
import { HistoryGapRow } from "./HistoryGapRow";
import { HistoryRunRow } from "./HistoryRunRow";
import { RunOutcomeIcon } from "./RunOutcomeIcon";
import {
  gapOutcome,
  lastHistorySummary,
  mergeHistory,
  newestUnseenFailure,
  runOutcome,
  runUnseen,
  scheduleGaps,
  schedulesOfRuns,
  type HistoryEntry,
  type HistoryOutcome,
} from "./historyEntries";
import {
  automationFilterOptions,
  automationRunCallerName,
  clearHistoryWords,
  distinguishingTailLengths,
  runsSharingAMinute,
  runsToldApartByTarget,
} from "./historyFormat";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useFlatRovingNav } from "@/hooks/useFlatRovingNav";
import { useStickyHeadPadding } from "@/components/ui/useStickyHeadPadding";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { hiddenAutomationRuns } from "@/store/hiddenWhileDeleting";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { itemId, useWithoutHidden } from "@/utils/hiddenItems";
import { useAutomationSections } from "./automationSections";
import { historyEmptyTitle, useHistoryOutcome } from "./useHistoryOutcome";
import "./HistorySection.css";

/** The select value that shows every automation's runs. */
const ALL = "__all__";

/** A history entry's id: its run's, or its missed time's. */
function entryId(entry: HistoryEntry): string {
  return entry.kind === "run" ? entry.run.id : entry.gap.id;
}

/** The name type-ahead finds a history entry by. */
function entryName(entry: HistoryEntry): string {
  return entry.kind === "run" ? entry.run.automationName : entry.gap.automationName;
}

/** Props of {@link HistorySection}. */
export interface HistorySectionProps {
  /** Show only this automation's runs; `null` shows every run. */
  automationId: string | null;
  /** Narrow the history to one automation, or `null` for every run again. */
  onFilterChange: (automationId: string | null) => void;
  /** Make the section collapsible (slice 6); absent = always open. */
  collapse?: { expanded: boolean; onChange: (expanded: boolean) => void };
}

/**
 * The one Automation history (#5818, slice 9): every recorded run, from a
 * macro playback, a workflow run or the migration, in one newest-first list
 * with one set of origin labels. Rows show the name, a status dot and when the
 * run ended; a row opens to show who started it, its outcome, its steps and
 * its terminals. The list can be narrowed to one automation, and the header's
 * "…" ▸ "Clear history…" (or "Clear runs…") clears that automation's runs (or every run) after a confirmation. The times
 * a schedule did not run stand between the runs (#6024), so one list answers
 * what happened.
 * Metadata only: neither the typed input nor the terminal output is stored.
 */
export function HistorySection({ automationId, onFilterChange, collapse }: HistorySectionProps) {
  const contentId = useId();
  const open = collapse?.expanded ?? true;
  // A run removed from the History is gone at once, and back on Undo (#7967).
  const automationRuns = useWithoutHidden(
    hiddenAutomationRuns,
    useAppStore((s) => s.automationRuns),
    itemId
  );
  const automations = useAppStore((s) => s.automations);
  const loadAutomationRuns = useAppStore((s) => s.loadAutomationRuns);
  const clearAutomationRuns = useAppStore((s) => s.clearAutomationRuns);

  useEffect(() => {
    void loadAutomationRuns();
  }, [loadAutomationRuns]);

  const names = useMemo(() => new Map(automations.map((a) => [a.id, a.name])), [automations]);
  const schedules = useAppStore((s) => s.schedules);
  const clearScheduleHistory = useAppStore((s) => s.clearScheduleHistory);
  const allGaps = useMemo(() => scheduleGaps(schedules, names), [schedules, names]);
  const options = useMemo(
    () => automationFilterOptions([...automationRuns, ...allGaps], names),
    [automationRuns, allGaps, names]
  );
  // Narrowed by automation and by outcome (#9308).
  const {
    outcome,
    setOutcome,
    runs,
    gaps,
    runsOf,
    gapsOf,
    chips: outcomeChips,
  } = useHistoryOutcome(automationRuns, allGaps, automationId);
  const entries = useMemo(
    () => mergeHistory(runs, gaps, schedulesOfRuns(schedules)),
    [runs, gaps, schedules]
  );
  // Runs of one minute show seconds, so their rows can be told apart (#6214).
  // Decided over the whole history, not the shown runs, so a run's time reads
  // the same whether the list is filtered or not (#6318).
  const sameMinute = useMemo(() => runsSharingAMinute(automationRuns), [automationRuns]);
  const twins = useMemo(() => runsToldApartByTarget(automationRuns), [automationRuns]);
  // Each name keeps the part that tells it from the others when cut (#6247).
  const keepEnds = useMemo(
    () => distinguishingTailLengths(runs.map((r) => r.automationName)),
    [runs]
  );
  const filterName = automationId
    ? (names.get(automationId) ??
      options.find((o) => o.value === automationId)?.label ??
      "this automation")
    : null;

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  // Whether the clear of the shown runs is being confirmed. The dialog clears
  // exactly what the header action named: a filtered one never offers the wider
  // "clear all" next to it (#6318).
  const [confirmClear, setConfirmClear] = useState(false);

  const handleToggle = useCallback((runId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(runId)) next.delete(runId);
      else next.add(runId);
      return next;
    });
  }, []);

  // The run that started another one (#6183, history-2): opened and focused.
  // A caller the filter hides is a link too (#6259): it clears the filter first,
  // and the run is focused once the list shows it.
  const shownRunIds = useMemo(() => new Set(entries.map(entryId)), [entries]);
  const runsById = useMemo(
    () => new Map(automationRuns.map((r) => [r.id, r] as const)),
    [automationRuns]
  );
  const knownRunIds = useMemo(() => new Set(runsById.keys()), [runsById]);
  // A nested run names its caller as the caller is called now (#6492).
  const withCallerName = useCallback(
    (run: (typeof automationRuns)[number]) => {
      if (run.origin !== "run-by-automation") return run;
      const name = automationRunCallerName(run, runsById, names);
      return name === run.startedByName ? run : { ...run, startedByName: name };
    },
    [runsById, names]
  );
  const [reveal, setReveal] = useState<string | null>(null);
  const focusRun = useCallback((runId: string) => {
    const id = runId.replace(/["\\]/g, "\\$&");
    // A run's row, or a missed time's, which a new failure can be too (#9308).
    const toggle = document.querySelector<HTMLElement>(
      `[data-testid="automation-run-toggle-${id}"], [data-testid="automation-gap-toggle-${id}"]`
    );
    toggle?.scrollIntoView?.({ block: "nearest" });
    toggle?.focus();
    // Asked from a toast's link (#9162), focus leaving the toast stack is handed
    // back to what had it before the toast; it hands back once, so ask again.
    if (toggle && document.activeElement !== toggle) toggle.focus();
  }, []);
  // A filter that hides a run asked for gives way, and only that one (#9308):
  // the outcome filter stays when the run has that outcome.
  const showHidden = useCallback(
    (runId: string) => {
      const run = runsById.get(runId);
      const gap = run ? undefined : allGaps.find((g) => g.id === runId);
      const of = run?.automationId ?? gap?.automationId;
      if (automationId !== null && of !== automationId) onFilterChange(null);
      const its = run ? runOutcome(run) : gap ? gapOutcome(gap) : null;
      if (outcome !== null && its !== outcome) setOutcome(null);
    },
    [runsById, allGaps, automationId, outcome, onFilterChange, setOutcome]
  );
  const handleShowRun = useCallback(
    (runId: string) => {
      if (!shownRunIds.has(runId)) {
        setExpanded((prev) => new Set(prev).add(runId));
        setReveal(runId);
        showHidden(runId);
        return;
      }
      flushSync(() => setExpanded((prev) => new Set(prev).add(runId)));
      focusRun(runId);
    },
    [shownRunIds, showHidden, focusRun]
  );
  useEffect(() => {
    if (reveal === null || !shownRunIds.has(reveal)) return;
    focusRun(reveal);
    setReveal(null);
  }, [reveal, shownRunIds, focusRun]);

  // The run a toast's History link or a terminal's mark asked for (#9162):
  // opened in the one expanded set and focused, as a caller link's run is. One
  // the History does not hold (yet) waits for its record; one it no longer
  // holds leaves the History on the automation's runs, nothing opened.
  const historyReveal = useAutomationSections((s) => s.historyReveal);
  // When the History was last open: what ended since is new to the user (#6448).
  const seenAt = useAutomationSections((s) => s.historySeenAt);
  const clearHistoryReveal = useAutomationSections((s) => s.clearHistoryReveal);
  useEffect(() => {
    if (!open || historyReveal === null || !knownRunIds.has(historyReveal.runId)) return;
    const { runId } = historyReveal;
    clearHistoryReveal();
    setExpanded((prev) => new Set(prev).add(runId));
    setReveal(runId);
    if (!shownRunIds.has(runId)) showHidden(runId);
  }, [open, historyReveal, knownRunIds, shownRunIds, clearHistoryReveal, showHidden]);

  const clear = useCallback(
    async (of: { runIds?: string[]; automationId: string | null }) => {
      setConfirmClear(false);
      try {
        await clearAutomationRuns(of.runIds);
        const ids = schedules
          .filter((s) => of.automationId === null || s.action.automationId === of.automationId)
          .filter((s) => (s.history ?? []).length > 0)
          .map((s) => s.id);
        if (ids.length > 0) await clearScheduleHistory(ids);
      } catch (err) {
        toast.failure({ title: `Couldn't clear history`, reason: err });
      }
    },
    [clearAutomationRuns, clearScheduleHistory, schedules]
  );

  const handleConfirm = useCallback(
    () =>
      clear({
        runIds: automationId ? runsOf.map((r) => r.id) : undefined,
        automationId,
      }),
    [clear, automationId, runsOf]
  );

  // The one delete flow (#7909), without the confirmation: the row going
  // away is the confirmation (#5859), and the toast offers Undo (#7967).
  const runRemoval = useUndoableDelete<AutomationRun>({
    entity: "historyEntry",
    confirm: false,
    describe: (r) => ({ name: r.automationName }),
    removal: {
      hidden: hiddenAutomationRuns,
      id: (r) => r.id,
      commit: (r) => clearAutomationRuns([r.id]),
      toastTestId: "automation-run-remove-undo-toast",
    },
  });
  const handleRemove = runRemoval.request;
  // Enter shows or hides an entry's details; Delete removes a run. A missed
  // time is not a record of its own: nothing removes it (#7967).
  const nav = useFlatRovingNav<HistoryEntry, HTMLDivElement>(
    entries,
    entryName,
    (entry) => handleToggle(entryId(entry)),
    { onDelete: (entry) => (entry.kind === "run" ? handleRemove(entry.run) : undefined) }
  );
  // An opened run's title row is pinned while its details scroll (#6448):
  // focus moving up stops below it (#10273). Every row is one height.
  const [list, setList] = useState<HTMLDivElement | null>(null);
  useStickyHeadPadding(list, ".automation-history__row");

  const selectOptions = useMemo(() => {
    const list = [{ value: ALL, label: t("automationHistory.filter.all") }, ...options];
    // A filter set from a row before that automation ran stays selectable.
    if (automationId && !options.some((o) => o.value === automationId)) {
      list.push({ value: automationId, label: filterName ?? automationId });
    }
    return list;
  }, [options, automationId, filterName]);

  const total = automationRuns.length + allGaps.length;
  // Closed, it still says how the newest run went (#6431), and what failed
  // before it since the History was last open (#6448).
  const last = open ? null : lastHistorySummary(automationRuns, allGaps, undefined, seenAt);
  // Says since when: new since the History was last open (#6492).
  const lastFailed =
    last && last.failed > 0
      ? last.failed === 1
        ? t("automationHistory.lastFailed.one")
        : tf("automationHistory.lastFailed.many", { count: String(last.failed) })
      : null;
  // "N new failures" opens the History on what failed or warned, at the newest
  // of those failures, opened and focused, as a toast's History link does
  // (#9308, #9162). The filter on another automation gives way to it.
  const openNewFailure = useCallback(() => {
    const target = newestUnseenFailure(automationRuns, allGaps, seenAt);
    collapse?.onChange(true);
    setOutcome("problems");
    if (target === null) return;
    const run = runsById.get(target);
    const of = run?.automationId ?? allGaps.find((g) => g.id === target)?.automationId;
    if (automationId !== null && of !== automationId) onFilterChange(null);
    setExpanded((prev) => new Set(prev).add(target));
    setReveal(target);
  }, [
    automationRuns,
    allGaps,
    seenAt,
    collapse,
    setOutcome,
    runsById,
    automationId,
    onFilterChange,
  ]);
  // Clear is the automation's (or the whole History's), whatever outcome
  // shows: it never clears only what a chip left (#9308).
  const clearCount = runsOf.length + gapsOf.length;
  const clearDisabled = clearCount === 0;
  // One wording from the header action to the dialog's button, with the count
  // of what goes (#6318).
  const clearWords = clearHistoryWords(clearCount, filterName);

  return (
    <section
      className="automation-history"
      data-open={open ? "true" : "false"}
      data-testid="automation-history"
      aria-label="Automation history"
    >
      <SidebarSectionHeader
        title="History"
        data-testid="automation-history-header"
        icon={<History size={ICON_SIZE.xs} aria-hidden="true" />}
        collapse={
          collapse
            ? {
                expanded: open,
                onToggle: () => collapse.onChange(!open),
                controls: contentId,
                testId: "automation-history-toggle",
              }
            : undefined
        }
        // The section's tools sit in its one "…", as the toolbars' do (#8180):
        // the destructive clear never shows inline at the right edge. Clear
        // belongs to the runs it clears: nothing destructive on a closed section.
        actionsLabel="History actions"
        menuEntries={
          open
            ? [
                {
                  id: "clear",
                  // It names what it clears (#6247): the shown runs, or the
                  // whole history, in Recent's words (#8180).
                  label: automationId
                    ? t("automationHistory.clear.filtered")
                    : t("automationHistory.clear.all"),
                  icon: <Trash2 size={ICON_SIZE.sm} />,
                  onSelect: () => setConfirmClear(true),
                  disabled: clearDisabled,
                  danger: true,
                  testId: "automation-history-clear",
                },
              ]
            : undefined
        }
      />
      {last ? (
        // On a line of its own, as the Schedules' trouble: the header keeps its
        // words however narrow. It opens the runs; with new failures, at the
        // newest of them, the History showing what failed or warned (#9308).
        <button
          type="button"
          className="automation-history__last"
          onClick={lastFailed ? openNewFailure : () => collapse?.onChange(true)}
          aria-label={lastFailed ? `${last.text} · ${lastFailed}` : last.text}
          data-testid="automation-history-last"
        >
          <RunOutcomeIcon tone={last.tone} />
          {/* Each part wraps whole with the "·" before it; the line clips the one
              that would lead a line, as on the run rows (#6448). */}
          <span className="automation-history__last-line">
            <span className="automation-history__last-parts">
              <span className="automation-history__last-part">
                <TruncatedText>{last.text}</TruncatedText>
              </span>{" "}
              {lastFailed ? (
                // Never cut: an earlier failure is why the line is worth reading.
                <span
                  className="automation-history__last-part automation-history__last-failed"
                  title={t("automationHistory.lastFailed.hint")}
                  data-testid="automation-history-last-failed"
                >
                  {lastFailed}
                </span>
              ) : null}
            </span>
          </span>
        </button>
      ) : null}
      {open && (total > 0 || automationId) ? (
        <div className="automation-history__filter-bar">
          <Select
            value={automationId ?? ALL}
            onChange={(value) => onFilterChange(value === ALL ? null : value)}
            options={selectOptions}
            aria-label="Filter by automation"
            data-testid="automation-history-filter"
          />
          {automationId ? (
            <Tooltip content="Show every automation" side="top">
              <Button
                variant="ghost"
                size="xs"
                iconOnly
                aria-label={`Clear filter: ${filterName}`}
                data-testid="automation-history-show-all"
                icon={<X size={ICON_SIZE.xs} />}
                onClick={() => onFilterChange(null)}
              />
            </Tooltip>
          ) : null}
        </div>
      ) : null}
      {open && (outcomeChips.length > 0 || outcome) ? (
        <ShowOnlyChips<HistoryOutcome>
          chips={outcomeChips}
          only={outcome}
          onOnly={setOutcome}
          chipTestId={(id) => `automation-history-outcome-${id}`}
          data-testid="automation-history-outcomes"
        />
      ) : null}
      {open && outcome && entries.length > 0 ? (
        <ShowOnlyShown
          label={t(`automationHistory.only.${outcome}`)}
          onShowAll={() => setOutcome(null)}
          showAllTestId="automation-history-outcome-all"
          data-testid="automation-history-outcome-shown"
        />
      ) : null}
      <ConfirmDialog
        open={confirmClear}
        title={clearWords.title}
        variant="danger"
        message={clearWords.message}
        confirmLabel={clearWords.confirm}
        // The clear the header action named is the dialog's one danger action
        // (#6247); nothing wider sits beside it (#6318).
        confirmVariant="danger-filled"
        testIdBase="automation-history-clear-confirm"
        onConfirm={handleConfirm}
        onCancel={() => setConfirmClear(false)}
      />
      {!open ? null : entries.length === 0 ? (
        <div id={contentId}>
          <EmptyState
            title={historyEmptyTitle(automationId !== null, outcome)}
            data-testid="automation-history-empty"
          />
        </div>
      ) : (
        // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys
        <div
          ref={setList}
          id={contentId}
          className="automation-history__list"
          role="tree"
          aria-label="Automation runs"
          onKeyDown={nav.onKeyDown}
          data-testid="automation-history-list"
        >
          {entries.map((entry, index) => {
            const { ref, ...rovingProps } = nav.getItemProps(index);
            return entry.kind === "run" ? (
              <HistoryRunRow
                key={entry.run.id}
                run={withCallerName(entry.run)}
                schedule={entry.schedule}
                depth={entry.depth}
                expanded={expanded.has(entry.run.id)}
                onToggle={handleToggle}
                unseen={runUnseen(entry.run, seenAt)}
                showSeconds={sameMinute.has(entry.run.id)}
                twinTargets={twins.get(entry.run.id)}
                nameKeepEnd={keepEnds.get(entry.run.automationName)}
                onShowRun={
                  entry.run.startedByRunId && knownRunIds.has(entry.run.startedByRunId)
                    ? handleShowRun
                    : undefined
                }
                onRemove={handleRemove}
                rowRef={ref}
                rowProps={rovingProps}
              />
            ) : (
              <HistoryGapRow
                key={entry.gap.id}
                gap={entry.gap}
                expanded={expanded.has(entry.gap.id)}
                onToggle={handleToggle}
                rowRef={ref}
                rowProps={rovingProps}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}
