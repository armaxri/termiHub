import { useCallback, useEffect } from "react";
import { ConfirmDialog } from "@/components/ui";
import { useNetworkToolHistoryStore } from "@/store/networkToolHistoryStore";
import { clearHttpMonitorHistory } from "@/services/networkHistoryApi";
import type { NetworkHistoryTool } from "@/types/network";
import { errorMessage } from "@/utils/errorMessage";
import { TOOL_LABEL } from "./runHistoryFormat";

/**
 * The confirmation text for clearing network tool history (#6810): one tool's
 * runs when `tool` is given, otherwise every tool's runs plus every HTTP
 * monitor's check history.
 */
export function clearNetworkToolHistoryMessage(
  runCount: number,
  tool?: NetworkHistoryTool
): string {
  if (tool) {
    return `Remove all ${runCount} recorded ${TOOL_LABEL[tool]} run(s)? This cannot be undone.`;
  }
  if (runCount === 0) {
    return "Remove the check history of every HTTP monitor? This cannot be undone.";
  }
  const runs =
    runCount === 1
      ? "the 1 recorded network tool run"
      : `all ${runCount} recorded network tool runs`;
  return `Remove ${runs} and the check history of every HTTP monitor? This cannot be undone.`;
}

/** Props for {@link ClearNetworkToolHistoryDialog}. */
export interface ClearNetworkToolHistoryDialogProps {
  /** Whether the dialog is shown. */
  open: boolean;
  /** Clear only this tool's runs; omitted clears every tool and every HTTP monitor. */
  tool?: NetworkHistoryTool;
  /** Closes the dialog: called on Cancel and once clearing has finished. */
  onClose: () => void;
  /** Called once the history has been cleared. */
  onCleared?: () => void;
  /** Called with the reason when clearing failed. */
  onError: (message: string) => void;
  /** Test id base forwarded to the {@link ConfirmDialog}. */
  testIdBase: string;
}

/**
 * The one "Clear network tool history" confirmation, shared by each tool's
 * History section and Settings ▸ Sessions so both ask the same way (#6810).
 */
export function ClearNetworkToolHistoryDialog({
  open,
  tool,
  onClose,
  onCleared,
  onError,
  testIdBase,
}: ClearNetworkToolHistoryDialogProps) {
  const allRuns = useNetworkToolHistoryStore((s) => s.runs);
  const loaded = useNetworkToolHistoryStore((s) => s.loaded);
  const load = useNetworkToolHistoryStore((s) => s.load);
  const clear = useNetworkToolHistoryStore((s) => s.clear);

  // The count in the message needs the run list, which Settings may open before
  // any network tool has loaded it.
  useEffect(() => {
    if (open && !loaded) void load();
  }, [open, loaded, load]);

  const runCount = tool ? allRuns.filter((r) => r.tool === tool).length : allRuns.length;

  const handleConfirm = useCallback(async () => {
    try {
      if (tool) {
        await clear(tool);
      } else {
        await Promise.all([clear(), clearHttpMonitorHistory()]);
      }
      onCleared?.();
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      onClose();
    }
  }, [tool, clear, onClose, onCleared, onError]);

  return (
    <ConfirmDialog
      confirmVariant="danger"
      open={open}
      title={tool ? `Clear ${TOOL_LABEL[tool]} history?` : "Clear network tool history?"}
      variant="danger"
      message={clearNetworkToolHistoryMessage(runCount, tool)}
      confirmLabel="Clear history"
      testIdBase={testIdBase}
      onConfirm={handleConfirm}
      onCancel={onClose}
    />
  );
}
