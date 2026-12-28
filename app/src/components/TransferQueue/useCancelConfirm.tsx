import { useCallback, useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import type { TransferEntry } from "@/types/transfer";
import { formatBytes } from "@/utils/formatters";
import { joinWordsCapped, quoteName } from "@/utils/joinWords";
import { pausableTransfers } from "./cancelPendingTransfers";
import { cancelLoss, type CancelLoss } from "./transferLeftover";

/** One Cancel the user asked for: a row's, a folder row's, or Cancel all. */
export interface CancelRequest {
  /** The transfers the cancel stops; the finished ones are ignored. */
  entries: readonly TransferEntry[];
  /** Run the cancel itself. */
  cancel: () => void | Promise<void>;
  /**
   * Pause the same transfers instead. Offered as "Pause instead" when one of
   * `entries` runs or waits: pausing keeps every byte.
   */
  pause?: () => void | Promise<void>;
  /**
   * The row the Cancel belongs to, named in the title ("Cancel “video.mkv”?",
   * "Cancel folder “site”?"). Omitted for Cancel all, which counts instead.
   */
  target?: { name: string; folder?: boolean };
}

/** The shared Cancel handler and the dialog it opens. */
export interface CancelConfirm {
  /**
   * Cancel `request.entries`; asks first when that discards real work (see
   * {@link cancelLoss}). Resolves once an immediate cancel finished, or as soon
   * as the confirm opens.
   */
  requestCancel: (request: CancelRequest) => Promise<void>;
  /** The confirm dialog, to render beside the controls. */
  dialog: ReactNode;
}

/** What the open confirm would cancel. */
interface PendingCancel {
  request: CancelRequest;
  loss: CancelLoss;
  canPause: boolean;
}

/** The dialog's body: what is discarded, then what may be left damaged. */
function cancelMessage(loss: CancelLoss): string {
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

/** The dialog's title: the row it cancels, or how many for Cancel all. */
function cancelTitle({ request, loss }: PendingCancel): string {
  const { target } = request;
  if (target) {
    return tf(target.folder ? "transfer.cancel.title.folder" : "transfer.cancel.title", {
      name: quoteName(target.name),
    });
  }
  return loss.count === 1
    ? t("transfer.cancelAll.title.one")
    : tf("transfer.cancelAll.title", { count: loss.count });
}

/**
 * A cancel deletes the partial file, so Retry starts over. When that throws
 * away real work (a large amount copied, or an in-place upload that may be
 * left partly written), ask once first, as Remove does for a large partial
 * (#9200). A transfer that copied little goes at once.
 *
 * One rule and one dialog for every Cancel (#9742): Cancel all in the
 * Transfers panel and Open connections (`TransferBulkControls`, #9599, #9651)
 * and each row's and folder row's own Cancel (`TransferRows`, so the panel,
 * Open connections and the remote desktop's Files popover alike). Keep
 * transferring is the safe default, Pause instead keeps every byte.
 */
export function useCancelConfirm(): CancelConfirm {
  const [pending, setPending] = useState<PendingCancel | null>(null);

  const requestCancel = useCallback(async (request: CancelRequest) => {
    const loss = cancelLoss(request.entries);
    if (!loss.asks) {
      await request.cancel();
      return;
    }
    const canPause = !!request.pause && pausableTransfers(request.entries).length > 0;
    setPending({ request, loss, canPause });
  }, []);

  const close = () => setPending(null);
  const confirm = () => {
    if (pending) void pending.request.cancel();
    close();
  };
  const pauseInstead = () => {
    if (pending?.request.pause) void pending.request.pause();
    close();
  };

  const one = pending?.loss.count === 1;
  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      variant="warn"
      title={pending ? cancelTitle(pending) : ""}
      message={pending ? cancelMessage(pending.loss) : ""}
      confirmLabel={one ? t("transfer.cancelAll.confirm.one") : t("transfer.cancelAll.confirm")}
      cancelLabel={t("transfer.cancelAll.keep")}
      confirmVariant="danger"
      alternateAction={
        pending?.canPause
          ? { label: t("transfer.cancel.pauseInstead"), onClick: pauseInstead }
          : undefined
      }
      testIdBase={pending?.request.target ? "transfer-cancel-dialog" : "transfer-cancel-all-dialog"}
      onConfirm={confirm}
      onCancel={close}
    />
  );

  return { requestCancel, dialog };
}
