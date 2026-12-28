import { MEANING_ICONS } from "@/utils/meaningIcons";

import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

/** Props for {@link ReconnectAndRetryButton}. */
export interface ReconnectAndRetryButtonProps {
  /** Reconnect the tab's session, then repeat what failed. */
  onClick: () => void;
  /** The tooltip, naming what is repeated once the link is back. */
  tooltip: string;
  /** The test id of this use. */
  testId: string;
}

/**
 * The primary action of an editor failure whose cause is a lost connection
 * (#8314, #8391): "Reconnect and retry" with the retry glyph. A failed open and
 * a failed save share it, so one cause always offers one action.
 */
export function ReconnectAndRetryButton({
  onClick,
  tooltip,
  testId,
}: ReconnectAndRetryButtonProps) {
  return (
    <Button
      variant="primary"
      size="sm"
      icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} />}
      onClick={onClick}
      tooltip={tooltip}
      data-testid={testId}
    >
      Reconnect and retry
    </Button>
  );
}
