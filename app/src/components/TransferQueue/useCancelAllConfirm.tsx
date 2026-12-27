import { useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import type { TransferEntry } from "@/types/transfer";
import { formatBytes } from "@/utils/formatters";
import { joinWordsCapped, quoteName } from "@/utils/joinWords";
import { cancelPendingTransfers } from "./cancelPendingTransfers";
import { cancelAllLoss, type CancelAllLoss } from "./transferLeftover";

/** What the open confirm would cancel. */
interface PendingCancelAll {
  entries: readonly TransferEntry[];
  loss: CancelAllLoss;
}

/** The Cancel all handler and the dialog it opens. */
export interface CancelAllConfirm {
  /**
   * Cancel every unfinished transfer of `entries`; asks first when that
   * discards real work (see {@link cancelAllLoss}).
   */
  requestCancelAll: (entries: readonly TransferEntry[]) => void;
  /** The confirm dialog, to render beside the button. */
  dialog: ReactNode;
}

/** The dialog's body: what is discarded, then what may be left damaged. */
function cancelAllMessage(loss: CancelAllLoss): string {
  const parts: string[] = [];
  if (loss.copied > 0) {
    parts.push(tf("transfer.cancelAll.copied", { size: formatBytes(loss.copied) }));
  }
  if (loss.inPlace.length > 0) {
    parts.push(
      tf(
        loss.inPlace.length === 1 ? "transfer.cancelAll.inPlace.one" : "transfer.cancelAll.inPlace",
        {
          names: joinWordsCapped(loss.inPlace.map(quoteName)),
        }
      )
    );
  }
  return parts.join(" ");
}

/**
 * Cancel all deletes every partial file, so Retry starts over (#9599). When
 * that throws away real work (a large amount copied, or an in-place upload
 * that may be left partly written), ask once first, as Remove does for a
 * large partial (#9200). A queue that copied little goes at once.
 *
 * `TransferBulkControls` cancels through it for the Transfers panel and Open
 * connections alike, so both Cancel all buttons ask the same question (#9651).
 */
export function useCancelAllConfirm(): CancelAllConfirm {
  const [pending, setPending] = useState<PendingCancelAll | null>(null);

  const requestCancelAll = (entries: readonly TransferEntry[]) => {
    const loss = cancelAllLoss(entries);
    if (loss.count === 0) return;
    if (!loss.asks) {
      void cancelPendingTransfers(entries);
      return;
    }
    setPending({ entries, loss });
  };

  const confirm = () => {
    if (pending) void cancelPendingTransfers(pending.entries);
    setPending(null);
  };

  const one = pending?.loss.count === 1;
  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      variant="warn"
      title={
        pending
          ? one
            ? t("transfer.cancelAll.title.one")
            : tf("transfer.cancelAll.title", { count: pending.loss.count })
          : ""
      }
      message={pending ? cancelAllMessage(pending.loss) : ""}
      confirmLabel={one ? t("transfer.cancelAll.confirm.one") : t("transfer.cancelAll.confirm")}
      cancelLabel={t("transfer.cancelAll.keep")}
      confirmVariant="danger"
      testIdBase="transfer-cancel-all-dialog"
      onConfirm={confirm}
      onCancel={() => setPending(null)}
    />
  );

  return { requestCancelAll, dialog };
}
