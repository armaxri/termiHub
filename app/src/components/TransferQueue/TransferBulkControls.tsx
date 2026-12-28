import { Pause, Play } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";
import { isTerminalTransferState, type TransferEntry } from "@/types/transfer";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import {
  cancelPendingTransfers,
  pausableTransfers,
  pauseAllTransfers,
  resumableTransfers,
  resumeAllTransfers,
} from "./cancelPendingTransfers";
import { useCancelConfirm } from "./useCancelConfirm";
import "./TransferQueue.css";

interface TransferBulkControlsProps {
  /** The transfers the controls act on. */
  entries: readonly TransferEntry[];
  /**
   * The start of each button's test id: `<base>-pause-all`, `<base>-resume-all`
   * and `<base>-cancel-all`. Each surface has its own, so the panel and Open
   * connections never share an id while both are on screen.
   */
  testIdBase: string;
  /** The group's test id. */
  "data-testid": string;
}

/**
 * The running queue's bulk controls (#9599): Pause all and Resume all keep
 * every byte; Cancel all is the danger action and asks before discarding real
 * work. Pause all shows only while something runs or waits, Resume all only
 * while something is paused, and the group only while something is unfinished.
 * A partial failure of any of them is one toast with a Retry.
 *
 * The Transfers panel footer and Open connections' Transfers section both
 * render it, so the same queue offers the same controls in both (#9651).
 */
export function TransferBulkControls({
  entries,
  testIdBase,
  "data-testid": testId,
}: TransferBulkControlsProps) {
  const { requestCancel, dialog } = useCancelConfirm();

  const hasPending = entries.some((e) => !isTerminalTransferState(e.state));
  if (!hasPending) return null;
  const canPauseAll = pausableTransfers(entries).length > 0;
  const canResumeAll = resumableTransfers(entries).length > 0;

  return (
    <div
      className="transfer-queue__bulk"
      role="group"
      aria-label="Running transfers"
      data-testid={testId}
    >
      {canPauseAll && (
        <Button
          variant="secondary"
          size="sm"
          icon={<Pause size={ICON_SIZE.sm} />}
          tooltip={t("transfer.pauseAll.tooltip")}
          data-testid={`${testIdBase}-pause-all`}
          onClick={() => void pauseAllTransfers(entries)}
        >
          {t("transfer.pauseAll.label")}
        </Button>
      )}
      {canResumeAll && (
        <Button
          variant="secondary"
          size="sm"
          icon={<Play size={ICON_SIZE.sm} />}
          tooltip={t("transfer.resumeAll.tooltip")}
          data-testid={`${testIdBase}-resume-all`}
          onClick={() => void resumeAllTransfers(entries)}
        >
          {t("transfer.resumeAll.label")}
        </Button>
      )}
      <Button
        variant="danger"
        size="sm"
        icon={<MEANING_ICONS.stop size={ICON_SIZE.sm} />}
        data-testid={`${testIdBase}-cancel-all`}
        onClick={() =>
          requestCancel({
            entries,
            cancel: () => cancelPendingTransfers(entries),
            pause: () => pauseAllTransfers(entries),
          })
        }
      >
        Cancel all
      </Button>
      {dialog}
    </div>
  );
}
