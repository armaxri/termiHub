import { SquareSplitHorizontal, SquareSplitVertical } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { SplitDirection } from "@/utils/panelSplitFit";
import "./SplitPanelButton.css";

/** Props for {@link SplitPanelButton}. */
export interface SplitPanelButtonProps {
  /** Which way it splits: horizontal is "Split right", vertical "Split down". */
  direction: SplitDirection;
  /** Its name and tooltip while it can split, with the key. */
  title: string;
  /** Why the active panel cannot split this way, or `null` when it can. */
  disabledReason: string | null;
  /** Split the active panel. */
  onSplit: () => void;
}

/**
 * A toolbar Split right / Split down button (#9034). When the active panel is
 * too small to split that way it is off and says why, in its tooltip and as its
 * accessible description. It is aria-disabled, not disabled, so it stays in
 * the tab order and the reason shows on keyboard focus too, like the remote
 * desktop's Files button (#7622).
 */
export function SplitPanelButton({
  direction,
  title,
  disabledReason,
  onSplit,
}: SplitPanelButtonProps) {
  const right = direction === "horizontal";
  const Icon = right ? SquareSplitHorizontal : SquareSplitVertical;
  const off = disabledReason !== null;
  return (
    <Tooltip content={disabledReason ?? title} side="bottom">
      <span className="split-panel-button__anchor">
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<Icon size={ICON_SIZE.md} />}
          onClick={off ? undefined : onSplit}
          aria-label={title}
          aria-description={disabledReason ?? undefined}
          aria-disabled={off || undefined}
          data-icon={right ? "split-right" : "split-down"}
          data-testid={right ? "terminal-view-split-horizontal" : "terminal-view-split-vertical"}
        />
      </span>
    </Tooltip>
  );
}
