import { useRef, type HTMLAttributes } from "react";
import { Eye } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import {
  Button,
  DeleteMenuItem,
  MenuItem,
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  RowMenu,
  rowActionsClassName,
  rowClassName,
  type StatusTone,
  Tooltip,
  TruncatedText,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { tf } from "@/i18n/catalog";
import { localKeyShortcut } from "@/services/localKeys";
import type { NetworkRunStatus, NetworkToolRun } from "@/types/network";
import { RunOutcomeIcon } from "@/components/AutomationSidebar/RunOutcomeIcon";
import { useHistoryLineFit } from "@/components/AutomationSidebar/historyLineFit";
import "@/components/AutomationSidebar/HistorySection.css";
import {
  formatRunTime,
  RUN_STATUS_LABEL,
  runFailureReason,
  runLocationLabel,
} from "./runHistoryFormat";

/** Props of {@link NetworkToolHistoryRow}. */
export interface NetworkToolHistoryRowProps {
  run: NetworkToolRun;
  /** The run's name in its menu's label and its Undo toast. */
  name: string;
  agentNames: Record<string, string>;
  /** Open the run read-only (a click, Enter, the menu's first item). */
  onView: (run: NetworkToolRun) => void;
  /** Re-run with the same params; omit where the panel cannot re-run. */
  onRerun?: (run: NetworkToolRun) => void;
  rerunDisabled?: boolean;
  /** Remove the run from the history, with Undo (Delete, the menu's last item). */
  onRemove: (run: NetworkToolRun) => void;
  /** Roving-focus ref of the row (`useFlatRovingNav`). */
  rowRef?: (el: HTMLLIElement | null) => void;
  /** Roving-focus props of the row (role, tabIndex, keys). */
  rowProps?: HTMLAttributes<HTMLLIElement>;
}

/** A run's status as the automation history's outcome tone (#9716). */
const RUN_TONE: Record<NetworkRunStatus, StatusTone> = {
  completed: "success",
  error: "error",
  canceled: "neutral",
};

/**
 * The order in which line 2's parts give way when it is short of room, as in
 * the automation history (#8076): where it ran first, then the time; the
 * outcome word stays.
 */
const GIVE_WAY = ["where", "time", "outcome"] as const;
type LinePart = (typeof GIVE_WAY)[number];

/**
 * One recorded run of a network tool (#8435), drawn with the automation
 * history's row parts (#9716): the shared two-line row with its hover band
 * and focus ring, the outcome mark, then the summary (or a failed run's
 * reason) on line 1 and time · where · outcome on line 2. Only Re-run and the
 * "…" show, on hover or focus, as Recent shows Connect and "…". The menu
 * (#9687) is the shared `RowMenu`: right-click, "…" and Shift+F10 show View
 * run, Re-run, then "Remove from history" last. A click or Enter views the
 * run; Delete removes it, with Undo.
 */
export function NetworkToolHistoryRow({
  run,
  name,
  agentNames,
  onView,
  onRerun,
  rerunDisabled,
  onRemove,
  rowRef,
  rowProps,
}: NetworkToolHistoryRowProps) {
  const line = useRef<HTMLSpanElement>(null);
  // A failed run says why in place of its summary (#8435), in the words the
  // tool panel used for the same failure.
  const reason = runFailureReason(run);
  const summary = reason ?? (run.summary || "—");
  const outcome = RUN_STATUS_LABEL[run.status];
  const parts: { key: LinePart; text: string }[] = [
    { key: "time", text: formatRunTime(run.startedAt) },
    { key: "where", text: runLocationLabel(run.runLocation, agentNames) },
    { key: "outcome", text: outcome },
  ];
  const fit = useHistoryLineFit(line, parts, GIVE_WAY);
  // Line 2 names all its parts only once one of them is cut or has given way;
  // while every part is in view, the row already says it all.
  const lineText = parts.map((part) => part.text).join(" · ");
  const lineCut = parts.some((part) => fit !== null && fit[part.key] !== "full");

  // The row's one quick action, as Recent's Connect (#8147): pointer-only,
  // Enter views and the menu's Re-run reaches it from the keyboard.
  const rerun = onRerun ? (
    <Tooltip content="Re-run with the same parameters" side="top">
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        aria-label="Re-run with the same parameters"
        aria-hidden="true"
        tabIndex={-1}
        disabled={rerunDisabled}
        icon={<MEANING_ICONS.runAgain size={ROW_ACTION_ICON_SIZE} />}
        onClick={(e) => {
          e.stopPropagation();
          onRerun(run);
        }}
        data-testid="network-history-rerun"
      />
    </Tooltip>
  ) : null;

  return (
    <RowMenu
      items={
        <>
          <MenuItem
            icon={<Eye size={ICON_SIZE.sm} />}
            shortcut={localKeyShortcut("listRow", "activate")}
            onSelect={() => onView(run)}
            data-testid={`network-history-menu-view-${run.id}`}
          >
            View run
          </MenuItem>
          {onRerun && (
            <MenuItem
              icon={<MEANING_ICONS.runAgain size={ICON_SIZE.sm} />}
              disabledReason={rerunDisabled ? "The tool is running" : undefined}
              onSelect={() => onRerun(run)}
              data-testid={`network-history-menu-rerun-${run.id}`}
            >
              Re-run
            </MenuItem>
          )}
          <DeleteMenuItem
            kind="historyEntry"
            onSelect={() => onRemove(run)}
            testId={`network-history-menu-remove-${run.id}`}
          />
        </>
      }
      label={tf("rowMenu.more", { name })}
      buttonTestId={`network-history-more-${run.id}`}
      buttonSize="xs"
    >
      {(more) => (
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- a roving-focus list row: its role, tabIndex and keys come with rowProps (Enter views the run)
        <li
          ref={rowRef}
          {...rowProps}
          className={`${rowClassName({ reveal: true, density: "two-line" })} automation-history__row network-history__row`}
          data-testid="network-history-row"
          data-status={run.status}
          onClick={() => onView(run)}
        >
          <RunOutcomeIcon tone={RUN_TONE[run.status]} />
          <span className="automation-history__main">
            <span className="automation-history__name-line">
              {reason ? (
                // A failed run's reason always names the raw error it stands
                // for, cut or not: the row only shows the panel's words.
                <Tooltip content={run.error ?? reason} side="top">
                  <span
                    className="ui-truncate automation-history__name network-history__summary"
                    data-testid="network-history-summary"
                  >
                    {summary}
                  </span>
                </Tooltip>
              ) : (
                <TruncatedText
                  className="automation-history__name network-history__summary"
                  data-testid="network-history-summary"
                >
                  {summary}
                </TruncatedText>
              )}
            </span>
            <Tooltip content={lineText} side="top" disabled={!lineCut}>
              <span ref={line} className="automation-history__line">
                <span className="automation-history__parts">
                  {parts.map((part) => (
                    <span
                      key={part.key}
                      className="automation-history__part"
                      data-part={part.key}
                      data-fit={fit?.[part.key]}
                      hidden={fit?.[part.key] === "hidden"}
                    >
                      <span className="automation-history__sep" aria-hidden="true">
                        ·
                      </span>
                      {part.key === "outcome" ? (
                        <span className="automation-history__outcome" data-status={run.status}>
                          {part.text}
                        </span>
                      ) : part.key === "time" ? (
                        <time className="automation-history__time" dateTime={run.startedAt}>
                          {part.text}
                        </time>
                      ) : (
                        <span className="network-history__location">{part.text}</span>
                      )}
                    </span>
                  ))}
                </span>
              </span>
            </Tooltip>
          </span>
          <span className={`automation-history__more ${rowActionsClassName()}`}>
            {rerun}
            {more}
          </span>
        </li>
      )}
    </RowMenu>
  );
}
