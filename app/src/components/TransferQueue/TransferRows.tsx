import { useCallback, useMemo, useState } from "react";
import { useTransferControls } from "@/hooks/useTransferControls";
import type { TransferEntry } from "@/types/transfer";
import { failureReasonText, TransferEntryRow, useTransferSiblingNames } from "./TransferEntry";
import {
  groupFailureText,
  groupLeftoverText,
  groupStatusLabel,
  type TransferGroupRow,
  type TransferQueueRow,
} from "./transferGroups";
import { failureLeftoverText } from "./transferLeftover";
import { sortTransferRows } from "./transferRowOrder";
import { useTransferGroupControls } from "./useTransferGroupControls";

/** No host known: the rows name none. */
const NO_HOST = () => null;

/** The id of the element holding a folder row's file rows. */
function filesIdOf(row: TransferGroupRow): string {
  return `transfer-files-${row.group.id}`;
}

/** Props for {@link TransferRows}. */
export interface TransferRowsProps {
  /** The rows in display order, see `transferListRows`. */
  rows: readonly TransferQueueRow[];
  /** Draw the narrow two-line rows (the Files popover) instead of the wide ones. */
  compact?: boolean;
  /** The host label of a transfer's session (#8806). */
  hostOf?: (sessionId: string) => string | null;
  /** Leave the host out of every row: the list's header names it once. */
  hideHost?: boolean;
  /** Remove one finished row; may ask first (see `useDiscardPartialConfirm`). */
  onRemove: (id: string) => void;
  /** Remove a finished folder copy's rows together, named `name`. */
  onRemoveAll: (ids: string[], name: string) => void;
  /** Class of the list element. */
  className: string;
  testId: string;
  /** Receives the list element (the panel counts the rows below its fold). */
  listRef?: (element: HTMLDivElement | null) => void;
}

/**
 * One transfer list (#9287), shared by the Transfers panel and the remote
 * desktop's Files popover so the same transfers look and behave the same in
 * both: a folder copy is one folder row with total progress and its files
 * collapsed beneath it (#9133), and the rows that need a look come first
 * (#8474). Every row is a {@link TransferEntryRow} with the shared controls;
 * a folder row's controls act on its files only.
 */
export function TransferRows({
  rows,
  compact = false,
  hostOf = NO_HOST,
  hideHost = false,
  onRemove,
  onRemoveAll,
  className,
  testId,
  listRef,
}: TransferRowsProps) {
  const units = useMemo(() => rows.map((row) => row.entry), [rows]);
  const groups = useMemo(() => rows.flatMap((row) => (row.kind === "group" ? [row] : [])), [rows]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const toggleGroup = useCallback(
    (groupId: string) =>
      setExpanded((open) => {
        const next = new Set(open);
        if (!next.delete(groupId)) next.add(groupId);
        return next;
      }),
    []
  );
  const siblingNames = useTransferSiblingNames(units);
  // The per-row control handlers are shared with every transfer surface, so
  // all drive one control language with honest feedback. See
  // {@link useTransferControls}.
  const { handlePause, handleResume, handleCancel, handleRetry } = useTransferControls();
  const groupControls = useTransferGroupControls(groups, onRemoveAll);

  const fileRow = (entry: TransferEntry) => (
    <TransferEntryRow
      entry={entry}
      compact={compact}
      siblingNames={siblingNames}
      host={hostOf(entry.sessionId)}
      hideHost={hideHost}
      onPause={handlePause}
      onResume={handleResume}
      onCancel={handleCancel}
      onRetry={handleRetry}
      onRemove={onRemove}
    />
  );

  return (
    <div ref={listRef} className={className} role="list" data-testid={testId}>
      {rows.map((row) => {
        if (row.kind === "file") {
          return (
            <div key={row.entry.id} role="listitem" className="transfer-queue__item">
              {fileRow(row.entry)}
            </div>
          );
        }
        const open = expanded.has(row.group.id);
        return (
          <div
            key={row.entry.id}
            role="listitem"
            className="transfer-queue__item"
            data-testid="transfer-folder"
          >
            <TransferEntryRow
              entry={row.entry}
              compact={compact}
              siblingNames={siblingNames}
              host={hostOf(row.entry.sessionId)}
              hideHost={hideHost}
              onPause={groupControls.handlePause}
              onResume={groupControls.handleResume}
              onCancel={groupControls.handleCancel}
              onRetry={groupControls.handleRetry}
              onRemove={groupControls.handleRemove}
              folder={{
                status: groupStatusLabel(row),
                reason: groupFailureText(row, (e) => failureReasonText(e, hostOf(e.sessionId))),
                leftover: groupLeftoverText(row, failureLeftoverText),
                expanded: open,
                onToggle: () => toggleGroup(row.group.id),
                filesId: filesIdOf(row),
              }}
            />
            {open && (
              <div
                id={filesIdOf(row)}
                role="list"
                aria-label={`Files of ${row.group.name}`}
                className="transfer-queue__files"
                data-testid="transfer-folder-files"
              >
                {sortTransferRows(row.members).map((member) => (
                  <div
                    key={member.id}
                    role="listitem"
                    className="transfer-queue__item transfer-queue__item--file"
                  >
                    {fileRow(member)}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
