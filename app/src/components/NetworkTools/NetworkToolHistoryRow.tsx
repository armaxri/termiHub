import type { HTMLAttributes } from "react";
import { Eye, X } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button, DeleteMenuItem, MenuItem, RowMenu } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { localKeyShortcut } from "@/services/localKeys";
import type { NetworkToolRun } from "@/types/network";
import { RunStatusBadge } from "./ResultStateBadge";
import { formatRunTime, runFailureReason, runLocationLabel } from "./runHistoryFormat";

/** Props of {@link NetworkToolHistoryRow}. */
export interface NetworkToolHistoryRowProps {
  run: NetworkToolRun;
  /** The run's name in its menu's label and its Undo toast. */
  name: string;
  agentNames: Record<string, string>;
  /** Open the run read-only (Enter, the menu's first item). */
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

/**
 * One recorded run of a network tool (#8435): its status cell, its summary
 * (or a failed run's reason) and when and where it ran. Its menu (#9687) is
 * the shared `RowMenu`, as in Recent and the automation history: right-click,
 * "…" and Shift+F10 show View run, Re-run, then "Remove from history" last.
 * Enter views the run; Delete removes it, with Undo.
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
  // A failed run says why in place of its summary (#8435), in the words the
  // tool panel used for the same failure.
  const reason = runFailureReason(run);
  const summary = reason ?? (run.summary || "—");
  const removeLabel = t("rowMenu.removeFromHistory");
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
        <li
          ref={rowRef}
          {...rowProps}
          className="network-history__row"
          data-testid="network-history-row"
          data-status={run.status}
        >
          <span className="network-history__status">
            <RunStatusBadge status={run.status} />
          </span>
          <span
            className="network-history__summary"
            title={reason ? (run.error ?? reason) : run.summary || undefined}
            data-testid="network-history-summary"
          >
            {summary}
          </span>
          <span className="network-history__meta">
            <span className="network-history__time">{formatRunTime(run.startedAt)}</span>
            <span className="network-history__location">
              {runLocationLabel(run.runLocation, agentNames)}
            </span>
          </span>
          <span className="network-history__actions">
            <Button
              variant="ghost"
              size="xs"
              iconOnly
              icon={<Eye size={ICON_SIZE.xs} />}
              aria-label="View run"
              title="View run"
              onClick={() => onView(run)}
              data-testid="network-history-view"
            />
            {onRerun && (
              <Button
                variant="ghost"
                size="xs"
                iconOnly
                icon={<MEANING_ICONS.runAgain size={ICON_SIZE.xs} />}
                aria-label="Re-run with the same parameters"
                title="Re-run with the same parameters"
                disabled={rerunDisabled}
                onClick={() => onRerun(run)}
                data-testid="network-history-rerun"
              />
            )}
            <Button
              variant="ghost"
              size="xs"
              iconOnly
              icon={<X size={ICON_SIZE.xs} />}
              aria-label={removeLabel}
              title={removeLabel}
              onClick={() => onRemove(run)}
              data-testid="network-history-remove"
            />
            {more}
          </span>
        </li>
      )}
    </RowMenu>
  );
}
