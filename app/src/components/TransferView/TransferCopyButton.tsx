import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { PaneSide } from "@/services/paneTransfer";

/**
 * Why the copy arrows are off: the remote pane has no target yet, or its
 * session's link is down or reconnecting (#8938).
 */
export type CopyBlocker =
  | { kind: "none" }
  | { kind: "link-down"; reason: string }
  | { kind: "no-remote-open" }
  | { kind: "choose-remote" }
  | { kind: "waiting"; name: string };

/** What each arrow copies, named for the pane the items come from. */
const COPY = {
  local: {
    label: "Copy selected local items to the remote folder",
    tip: "Copy selection to the remote pane (F5)",
    text: "Copy to remote",
    testId: "transfer-view-copy-to-remote",
  },
  remote: {
    label: "Copy selected remote items to the local folder",
    tip: "Copy selection to the local pane (F5)",
    text: "Copy to local",
    testId: "transfer-view-copy-to-local",
  },
} as const;

/**
 * Why the arrow copying out of `from` cannot run, or `null` when it can
 * (#7547): first a missing remote, then an empty selection.
 */
export function copyDisabledReason(
  from: PaneSide,
  blocker: CopyBlocker,
  selectedCount: number
): string | null {
  switch (blocker.kind) {
    case "no-remote-open":
      return "Open a remote connection first";
    case "choose-remote":
      return "Choose a remote connection first";
    case "waiting":
      return `Waiting for ${blocker.name} to connect`;
    case "link-down":
      return blocker.reason;
    case "none":
      return selectedCount === 0 ? `Select items in the ${from} pane first` : null;
  }
}

/** Props of {@link TransferCopyButton}. */
export interface TransferCopyButtonProps {
  /** The pane the arrow copies out of. */
  from: PaneSide;
  /** Why it is off, from {@link copyDisabledReason}; `null` when it is on. */
  disabledReason: string | null;
  onCopy: () => void;
}

/**
 * One copy arrow between the transfer view's panes. Off, it is "off with a
 * reason" (#9023): it stays in the tab order and says why in its tooltip, on
 * hover and on keyboard focus, and as its description (#7547).
 */
export function TransferCopyButton({ from, disabledReason, onCopy }: TransferCopyButtonProps) {
  const copy = COPY[from];
  const Icon = from === "local" ? ArrowRight : ArrowLeft;
  return (
    <Button
      variant="secondary"
      size="sm"
      icon={<Icon size={ICON_SIZE.sm} />}
      aria-label={copy.label}
      aria-keyshortcuts="F5"
      tooltip={copy.tip}
      tooltipSide="top"
      disabledReason={disabledReason}
      onClick={onCopy}
      data-testid={copy.testId}
    >
      {/* Shown only when the panes stack and the arrows turn (transfer-1). */}
      <span className="transfer-view__copy-label">{copy.text}</span>
    </Button>
  );
}
