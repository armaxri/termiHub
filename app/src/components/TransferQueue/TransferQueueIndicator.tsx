import { ArrowDownUp } from "lucide-react";
import { Tooltip } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useProjectedTransfers } from "@/store/useProjectedTransfers";
import { isTransferSummaryShown, useTransferSummariesVersion } from "./transferSummaryVisibility";
import { countTransfers, shortSummaryParts } from "./transferSummary";
import { TransferSummaryParts } from "./TransferSummaryParts";
import { useTransferHosts } from "./useTransferHosts";
import { transferIndicatorTooltip } from "@/utils/transferHost";
import { onEachFrame } from "@/services/frameFocus";
import { isFocusLost } from "@/utils/focusGuard";
import { withActionAccelerator } from "@/services/keybindings";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** The indicator's test id, also how focus finds it once the panel collapses. */
const INDICATOR_TEST_ID = "transfer-queue-indicator";

/**
 * Hand focus to the indicator once the panel it stands for has collapsed
 * (#9404): Minimize, or the auto-collapse, with focus in the panel would
 * otherwise drop it on the page. Acts only while focus is lost; when the
 * indicator stays away (a file browser's summary line says the same), the
 * app's focus recovery takes it to the terminal area instead.
 */
export function focusTransferIndicatorWhenShown(): void {
  onEachFrame(() => {
    if (!isFocusLost()) return true;
    const indicator = document.querySelector<HTMLElement>(`[data-testid="${INDICATOR_TEST_ID}"]`);
    if (!indicator) return false;
    indicator.focus();
    return true;
  });
}

/**
 * Minimized status-bar indicator for the Transfer Queue panel (#1337).
 *
 * Renders only while the panel is minimized and the queue is non-empty. Shows the
 * short transfer summary, the same counts and words as the panel header and the
 * file browser's line (#9405), and re-expands the panel on click. A transfer
 * that is paused or waits for its link is never called "transferring".
 *
 * It stays away while it would only repeat what is on screen (#5834): when every
 * queued transfer belongs to a session whose file browser already shows its
 * "N done" line, that line is the one transfer summary. A transfer of
 * any other session (or a local copy) brings the count back.
 *
 * A failure always shows (#8310): "1 transferring · 2 failed", "1 done ·
 * 2 failed", with the failure glyph, and the tooltip says how many failed.
 *
 * When every transfer is on one server, the tooltip names it with the label the
 * Transfers rows show ("Show transfers with deploy@build (SFTP)", #8810).
 */
export function TransferQueueIndicator() {
  // Render from the authoritative `transfers` region (#2229).
  const { queue: transferQueue, minimized } = useProjectedTransfers();
  const setMinimized = useAppStore((s) => s.setTransferQueueMinimized);
  // Re-render when a file browser's summary line appears or goes away.
  useTransferSummariesVersion();

  const entries = Object.values(transferQueue);
  const { sharedHost } = useTransferHosts(entries);
  if (!minimized || entries.length === 0) return null;
  if (entries.every((e) => isTransferSummaryShown(e.sessionId))) return null;

  const { pending, failed } = countTransfers(entries);
  const count = pending > 0 ? pending : entries.length;
  const tooltip = transferIndicatorTooltip(sharedHost, failed);

  return (
    <Tooltip content={withActionAccelerator(tooltip, "show-transfers")} side="top">
      <button
        className="status-bar__item status-bar__item--interactive"
        aria-label={tooltip}
        data-testid="transfer-queue-indicator"
        onClick={() => setMinimized(false)}
      >
        <ArrowDownUp size={ICON_SIZE.xs} />
        <TransferSummaryParts parts={shortSummaryParts(entries)} />
        <span className="transfer-queue-indicator__count" aria-hidden="true">
          {count}
        </span>
      </button>
    </Tooltip>
  );
}
