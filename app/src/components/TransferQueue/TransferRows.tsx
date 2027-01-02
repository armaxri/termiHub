import { useCallback, useMemo, useRef, useState } from "react";
import { useTransferControls } from "@/hooks/useTransferControls";
import { ROW_FOCUS_CLASS } from "@/components/ui";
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
import type { TransferRowMenuItemsProps } from "./transferRowMenu";
import { TransferRowMenuItems } from "./TransferRowMenuItems";
import { sortTransferRows } from "./transferRowOrder";
import { useCancelConfirm } from "./useCancelConfirm";
import { useTransferGroupControls } from "./useTransferGroupControls";
import { useTransferRowsKeyboard } from "./useTransferRowsKeyboard";

/** Every row's menu (#10183): one stable renderer, so the memoised rows skip progress-only renders. */
const rowMenu = (props: TransferRowMenuItemsProps) => <TransferRowMenuItems {...props} />;

/** No host known: the rows name none. */
const NO_HOST = () => null;

/** The id of the element holding a folder row's file rows. */
function filesIdOf(row: TransferGroupRow): string {
  return `transfer-files-${row.group.id}`;
}

/** One row the keyboard moves to: a top row, or an open folder row's file. */
interface NavRow {
  entry: TransferEntry;
  /** The folder row, for a top row that is one. */
  group?: TransferGroupRow;
}

/** The rows in display order, the open folder rows' files included. */
function navRowsOf(rows: readonly TransferQueueRow[], expanded: ReadonlySet<string>): NavRow[] {
  return rows.flatMap((row): NavRow[] => {
    if (row.kind === "file") return [{ entry: row.entry }];
    const head: NavRow = { entry: row.entry, group: row };
    if (!expanded.has(row.group.id)) return [head];
    return [head, ...sortTransferRows(row.members).map((entry) => ({ entry }))];
  });
}

/** A file row's state as its tree item says it, after its name. */
const STATE_WORD: Record<TransferEntry["state"], string> = {
  queued: "queued",
  active: "transferring",
  paused: "paused",
  completed: "done",
  failed: "failed",
  cancelled: "cancelled",
};

/**
 * A row's accessible name (#9404): its name and its state ("report.pdf,
 * failed"; a folder row counts its files, "site, 38 of 212 files"). The row's
 * cells and controls say the rest; the controls name the file themselves.
 */
function rowLabel(entry: TransferEntry, group?: TransferGroupRow): string {
  return `${entry.name}, ${group ? groupStatusLabel(group) : STATE_WORD[entry.state]}`;
}

/** A row's class: it takes the shared row focus ring (`ui/row.css`). */
const ITEM_CLASS = `transfer-queue__item ${ROW_FOCUS_CLASS}`;

/** The type-ahead label of a row. */
const labelOf = (row: NavRow) => row.entry.name;

/** The per-row control handlers a row Cancel falls back on. */
interface FileControls {
  handleCancel: (id: string) => Promise<void>;
  handlePause: (id: string) => Promise<void>;
}

/** The folder row controls a folder row Cancel falls back on. */
interface FolderControls {
  handleCancel: (rowId: string) => Promise<void>;
  handlePause: (rowId: string) => Promise<void>;
}

/**
 * A row's and a folder row's Cancel (#9742): through the confirm Cancel all
 * uses, so a large partial, a started in-place upload or a folder copy that
 * copied a lot is not thrown away on one click. "Pause instead" pauses the
 * same files. The handlers are stable; they read the current rows through refs.
 */
function useRowCancel(
  rows: readonly TransferQueueRow[],
  groups: readonly TransferGroupRow[],
  folder: FolderControls,
  file: FileControls
) {
  const { requestCancel, dialog } = useCancelConfirm();
  const entryById = useRef(new Map<string, TransferEntry>());
  entryById.current = new Map(
    rows.flatMap((row) => (row.kind === "file" ? [row.entry] : row.members)).map((e) => [e.id, e])
  );
  const groupById = useRef(new Map<string, TransferGroupRow>());
  groupById.current = new Map(groups.map((g) => [g.entry.id, g]));
  const { handleCancel, handlePause } = file;
  const { handleCancel: cancelGroup, handlePause: pauseGroup } = folder;

  const cancelFile = useCallback(
    (id: string) => {
      const entry = entryById.current.get(id);
      if (!entry) return handleCancel(id);
      return requestCancel({
        entries: [entry],
        target: { name: entry.name },
        cancel: () => handleCancel(id),
        pause: () => handlePause(id),
      });
    },
    [requestCancel, handleCancel, handlePause]
  );

  const cancelFolder = useCallback(
    (rowId: string) => {
      const row = groupById.current.get(rowId);
      if (!row) return cancelGroup(rowId);
      return requestCancel({
        entries: row.members,
        target: { name: row.entry.name, folder: true },
        cancel: () => cancelGroup(rowId),
        pause: () => pauseGroup(rowId),
      });
    },
    [requestCancel, cancelGroup, pauseGroup]
  );

  return { cancelFile, cancelFolder, dialog };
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
  /** The list's accessible name. */
  label?: string;
  testId: string;
  /** Receives the list element (the panel counts the rows below its fold). */
  listRef?: (element: HTMLDivElement | null) => void;
  /** The list's height cap in px (the panel's resized height, #10046); unset keeps the stylesheet's. */
  maxHeight?: number;
}

/**
 * One transfer list (#9287), shared by the Transfers panel and the remote
 * desktop's Files popover so the same transfers look and behave the same in
 * both: a folder copy is one folder row with total progress and its files
 * collapsed beneath it (#9133), and the rows that need a look come first
 * (#8474). Every row is a {@link TransferEntryRow} with the shared controls;
 * a folder row's controls act on its files only.
 *
 * The list is a tree with one tab stop (#9404), as the sidebar lists are: the
 * arrow keys move between rows and reach a row's controls, a folder row's
 * files are its group, and focus stays in the list when a row goes away (see
 * {@link useTransferRowsKeyboard}).
 */
export function TransferRows({
  rows,
  compact = false,
  hostOf = NO_HOST,
  hideHost = false,
  onRemove,
  onRemoveAll,
  className,
  label = "Transfer list",
  testId,
  listRef,
  maxHeight,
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
  const { cancelFile, cancelFolder, dialog } = useRowCancel(rows, groups, groupControls, {
    handleCancel,
    handlePause,
  });
  const navRows = useMemo(() => navRowsOf(rows, expanded), [rows, expanded]);
  const navIndex = useMemo(
    () => new Map(navRows.map((row, index) => [row.entry.id, index])),
    [navRows]
  );
  const activate = useCallback(
    (row: NavRow) => {
      if (row.group) toggleGroup(row.group.group.id);
    },
    [toggleGroup]
  );
  const keyboard = useTransferRowsKeyboard(navRows, labelOf, activate, listRef);
  /** The tree-item props of the row showing `entry`. */
  const itemProps = (entry: TransferEntry, level: 1 | 2, group?: TransferGroupRow) => ({
    ...keyboard.rowProps(navIndex.get(entry.id) ?? -1),
    "aria-level": level,
    "aria-label": rowLabel(entry, group),
  });

  const fileRow = (entry: TransferEntry) => (
    <TransferEntryRow
      entry={entry}
      compact={compact}
      siblingNames={siblingNames}
      host={hostOf(entry.sessionId)}
      hideHost={hideHost}
      onPause={handlePause}
      onResume={handleResume}
      onCancel={cancelFile}
      onRetry={handleRetry}
      onRemove={onRemove}
      controlTabIndex={-1}
      menu={rowMenu}
    />
  );

  return (
    <>
      {/* Outside the tree: the confirm's keys must not reach the tree's key handler. */}
      {dialog}
      {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tree: focus lives on its rows (WAI-ARIA APG), and this catches their keys */}
      <div
        ref={keyboard.listRef}
        className={className}
        style={maxHeight === undefined ? undefined : { maxHeight }}
        role="tree"
        aria-label={label}
        onKeyDown={keyboard.onKeyDown}
        onFocus={keyboard.onFocus}
        data-testid={testId}
      >
        {rows.map((row) => {
          if (row.kind === "file") {
            return (
              <div key={row.entry.id} {...itemProps(row.entry, 1)} className={ITEM_CLASS}>
                {fileRow(row.entry)}
              </div>
            );
          }
          const open = expanded.has(row.group.id);
          return (
            <div
              key={row.entry.id}
              {...itemProps(row.entry, 1, row)}
              aria-expanded={open}
              className={ITEM_CLASS}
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
                onCancel={cancelFolder}
                onRetry={groupControls.handleRetry}
                onRemove={groupControls.handleRemove}
                controlTabIndex={-1}
                menu={rowMenu}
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
                  role="group"
                  aria-label={`Files of ${row.group.name}`}
                  className="transfer-queue__files"
                  data-testid="transfer-folder-files"
                >
                  {sortTransferRows(row.members).map((member) => (
                    <div
                      key={member.id}
                      {...itemProps(member, 2)}
                      className={`${ITEM_CLASS} transfer-queue__item--file`}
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
    </>
  );
}
