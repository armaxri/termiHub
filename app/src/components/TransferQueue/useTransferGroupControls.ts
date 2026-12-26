import { useCallback, useMemo, useRef } from "react";

import { toast } from "@/components/ui";
import { transferCancel, transferPause, transferResume, transferRetry } from "@/services/api";
import type { TransferEntry } from "@/types/transfer";
import { frontendLog } from "@/utils/frontendLog";
import { countOf } from "@/utils/joinWords";
import {
  groupPendingMembers,
  groupRetryableMembers,
  isTerminalOnly,
  type TransferGroupRow,
} from "./transferGroups";

/** The controls of a folder row (#9133), keyed by the folder row's id. */
export interface TransferGroupControlHandlers {
  /** Pause every running or waiting file of the copy. */
  handlePause: (rowId: string) => Promise<void>;
  /** Resume every paused file of the copy. */
  handleResume: (rowId: string) => Promise<void>;
  /** Cancel every file of the copy that has not finished; other transfers keep running. */
  handleCancel: (rowId: string) => Promise<void>;
  /** Retry the copy's failed files a retry may fix, and its cancelled ones. */
  handleRetry: (rowId: string) => Promise<void>;
  /** Remove the copy's rows from the list once every file finished. */
  handleRemove: (rowId: string) => void;
}

/**
 * Run one control over `members`, as Cancel all does: one toast for the
 * ones that were refused, none when every one took.
 */
async function runOverMembers(
  members: TransferEntry[],
  control: (id: string) => Promise<boolean>,
  verb: string,
  retry: () => void
): Promise<void> {
  if (members.length === 0) return;
  const results = await Promise.allSettled(members.map((m) => control(m.id)));
  const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  if (rejected.length === 0) return;
  frontendLog("transfer_queue", `group ${verb}: ${rejected.length}/${members.length} refused`);
  toast.failure({
    title: `Couldn't ${verb} ${countOf(rejected.length, "file")}`,
    reason: rejected[0].reason,
    retry,
  });
}

/**
 * The folder row controls (#9133). Each drives the per-file transfer
 * commands over only the files of that copy, so pausing or cancelling a
 * folder never touches another transfer. The handlers are stable (the memoised
 * rows keep skipping progress-only re-renders); they read the current folder
 * rows through a ref.
 */
export function useTransferGroupControls(
  groups: readonly TransferGroupRow[],
  removeMembers: (ids: string[], name: string) => void
): TransferGroupControlHandlers {
  const byId = useRef(new Map<string, TransferGroupRow>());
  byId.current = new Map(groups.map((g) => [g.entry.id, g]));

  const over = useCallback(
    (
      pick: (row: TransferGroupRow) => TransferEntry[],
      control: (id: string) => Promise<boolean>,
      verb: string
    ) => {
      const run = async (rowId: string): Promise<void> => {
        const row = byId.current.get(rowId);
        if (!row) return;
        await runOverMembers(pick(row), control, verb, () => void run(rowId));
      };
      return run;
    },
    []
  );

  const handleRemove = useCallback(
    (rowId: string) => {
      const row = byId.current.get(rowId);
      if (!row || !isTerminalOnly(row)) return;
      removeMembers(
        row.members.map((m) => m.id),
        row.entry.name
      );
    },
    [removeMembers]
  );

  return useMemo(
    () => ({
      handlePause: over(
        (row) => row.members.filter((m) => m.state === "active" || m.state === "queued"),
        transferPause,
        "pause"
      ),
      handleResume: over(
        (row) => row.members.filter((m) => m.state === "paused"),
        transferResume,
        "resume"
      ),
      handleCancel: over(groupPendingMembers, transferCancel, "cancel"),
      handleRetry: over(groupRetryableMembers, transferRetry, "retry"),
      handleRemove,
    }),
    [over, handleRemove]
  );
}
