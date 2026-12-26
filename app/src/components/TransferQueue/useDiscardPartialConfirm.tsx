import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { isTerminalTransferState, type TransferEntry } from "@/types/transfer";
import { formatBytes } from "@/utils/formatters";
import { quoteName } from "@/utils/joinWords";
import { largeKeptPartial } from "./transferLeftover";

/** What the open confirm would discard. */
type PendingDiscard =
  | { kind: "remove"; ids: string[]; name: string; size: number }
  | { kind: "clear"; count: number; size: number; ids: string[] | null };

/** The confirm handlers and the dialog they open. */
export interface DiscardPartialConfirm {
  /** Remove the row `id`; asks first when it keeps a large partial. */
  requestRemove: (id: string) => void;
  /**
   * Remove the rows `ids` together, as a folder row does with its files
   * (#9133), named `name` in the question; asks first when they keep large
   * partials.
   */
  requestRemoveAll: (ids: string[], name: string) => void;
  /**
   * Clear the finished rows (only those of `queue` when scoped); asks first
   * when they keep large partials.
   */
  requestClearFinished: () => void;
  /** The confirm dialog, to render beside the rows. */
  dialog: ReactNode;
}

/**
 * Remove and Clear finished discard a failed download's partial (#9135). When
 * that partial is large, ask once first (#9200), so a misclick does not throw
 * away a long download that Retry could finish. Smaller partials, and rows
 * that keep nothing, go at once as before.
 *
 * `queue` is the rows the handlers look their ids up in. The handlers stay
 * the same across renders, so memoised rows do not re-render. With `scoped`,
 * `queue` is one surface's share of the transfers (the remote desktop's Files
 * popover lists its session's, #9287): Clear finished then removes only the
 * finished rows of `queue` and leaves every other surface's rows alone.
 */
export function useDiscardPartialConfirm(
  queue: Record<string, TransferEntry>,
  { scoped = false }: { scoped?: boolean } = {}
): DiscardPartialConfirm {
  const removeTransfer = useAppStore((s) => s.removeTransfer);
  const clearFinished = useAppStore((s) => s.clearFinished);
  const [pending, setPending] = useState<PendingDiscard | null>(null);
  const queueRef = useRef(queue);
  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  const requestRemoveAll = useCallback(
    (ids: string[], name: string) => {
      const size = ids
        .map((id) => queueRef.current[id])
        .map((entry) => (entry ? largeKeptPartial(entry) : null))
        .reduce<number>((sum, kept) => sum + (kept ?? 0), 0);
      if (size === 0) {
        for (const id of ids) removeTransfer(id);
        return;
      }
      setPending({ kind: "remove", ids, name, size });
    },
    [removeTransfer]
  );

  const requestRemove = useCallback(
    (id: string) => requestRemoveAll([id], queueRef.current[id]?.name ?? ""),
    [requestRemoveAll]
  );

  const clear = useCallback(
    (ids: string[] | null) => {
      if (ids === null) clearFinished();
      else for (const id of ids) removeTransfer(id);
    },
    [clearFinished, removeTransfer]
  );

  const requestClearFinished = useCallback(() => {
    const entries = Object.values(queueRef.current);
    const ids = scoped
      ? entries.filter((e) => isTerminalTransferState(e.state)).map((e) => e.id)
      : null;
    const kept = entries.map(largeKeptPartial).filter((size): size is number => size !== null);
    if (kept.length === 0) {
      clear(ids);
      return;
    }
    setPending({ kind: "clear", count: kept.length, size: kept.reduce((a, b) => a + b, 0), ids });
  }, [clear, scoped]);

  const confirm = () => {
    if (pending?.kind === "remove") for (const id of pending.ids) removeTransfer(id);
    else if (pending?.kind === "clear") clear(pending.ids);
    setPending(null);
  };

  const size = pending ? formatBytes(pending.size) : "";
  const message =
    pending?.kind === "remove"
      ? tf("transfer.discardPartial.remove.message", { name: quoteName(pending.name), size })
      : pending?.kind === "clear"
        ? tf(
            pending.count === 1
              ? "transfer.discardPartial.clear.message.one"
              : "transfer.discardPartial.clear.message",
            { count: pending.count, size }
          )
        : "";

  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      variant="warn"
      title={t("transfer.discardPartial.title")}
      message={message}
      confirmLabel={
        pending?.kind === "clear"
          ? t("transfer.discardPartial.clear.confirm")
          : t("transfer.discardPartial.remove.confirm")
      }
      confirmVariant="danger"
      testIdBase="transfer-discard-partial"
      onConfirm={confirm}
      onCancel={() => setPending(null)}
    />
  );

  return { requestRemove, requestRemoveAll, requestClearFinished, dialog };
}
