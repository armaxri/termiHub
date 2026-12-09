import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { formatActionBindings } from "@/services/keybindings";
import { navHistoryLabel } from "@/utils/fileBrowserNav";
import {
  HISTORY_BACK_ACTION,
  HISTORY_FORWARD_ACTION,
  type NavHistoryDirection,
} from "./FileBrowserPathBar";

/** The tooltip of a Back / Forward button: its target folder and shortcut. */
export function historyTooltip(direction: NavHistoryDirection, target: string | null): string {
  const label = navHistoryLabel(direction, target);
  const keys = formatActionBindings(
    direction === "back" ? HISTORY_BACK_ACTION : HISTORY_FORWARD_ACTION
  );
  return keys ? `${label} (${keys})` : label;
}

/** Props for {@link FileBrowserHistoryButtons}. */
interface FileBrowserHistoryButtonsProps {
  /** The folder Back opens, or `null` (Back disabled). */
  backTarget: string | null;
  /** The folder Forward opens, or `null` (Forward disabled). */
  forwardTarget: string | null;
  onBack: () => void;
  onForward: () => void;
  /** Test-id prefix: renders `<prefix>-back` and `<prefix>-forward`. */
  testIdPrefix: string;
  /** Prefix of the accessible names ("Local: Back to config"). */
  labelPrefix?: string;
  /** No history yet (an unconnected transfer pane). */
  disabled?: boolean;
}

/**
 * Back and Forward buttons beside a transfer pane's path bar (#7101). Each names
 * the folder it opens in its tooltip and accessible name, and is disabled
 * when there is none.
 */
export function FileBrowserHistoryButtons({
  backTarget,
  forwardTarget,
  onBack,
  onForward,
  testIdPrefix,
  labelPrefix,
  disabled = false,
}: FileBrowserHistoryButtonsProps) {
  const prefix = labelPrefix ? `${labelPrefix}: ` : "";
  const button = (direction: NavHistoryDirection) => {
    const target = direction === "back" ? backTarget : forwardTarget;
    const Icon = direction === "back" ? ArrowLeft : ArrowRight;
    return (
      <Tooltip content={historyTooltip(direction, target)} side="top">
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<Icon size={ICON_SIZE.sm} />}
          aria-label={`${prefix}${navHistoryLabel(direction, target)}`}
          className={`file-browser__history-${direction}`}
          disabled={disabled || target === null}
          onClick={direction === "back" ? onBack : onForward}
          data-testid={`${testIdPrefix}-${direction}`}
        />
      </Tooltip>
    );
  };
  return (
    <>
      {button("back")}
      {button("forward")}
    </>
  );
}
