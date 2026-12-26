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

/** What each arrow copies while nothing is selected, named for the pane the items come from. */
const COPY = {
  local: {
    label: "Copy selected local items to the remote folder",
    to: "remote",
    testId: "transfer-view-copy-to-remote",
  },
  remote: {
    label: "Copy selected remote items to the local folder",
    to: "local",
    testId: "transfer-view-copy-to-local",
  },
} as const;

/** What the arrow copying out of `from` would copy, and where to (#9291). */
export interface CopyAction {
  /** The names of the items it would copy: the pane's selection. */
  names: readonly string[];
  /** The folder they would land in, as shown; `null` while there is none. */
  destination: string | null;
}

/**
 * The arrow's name, and its tooltip without the key (#9291): the count (or
 * the one item's name) and the destination folder, so an icon-only arrow in
 * a narrow gutter says which way it copies. "Copy 3 items to /srv/app",
 * "Copy notes.txt to /srv/app"; with nothing selected, what it copies.
 */
export function copyActionLabel(from: PaneSide, { names, destination }: CopyAction): string {
  const copy = COPY[from];
  if (names.length === 0) return copy.label;
  const what = names.length === 1 ? names[0] : `${names.length} items`;
  return `Copy ${what} to ${destination ?? `the ${copy.to} folder`}`;
}

/**
 * The label the arrow shows once the panes stack (transfer-1, #7524): the
 * count and the target pane, "Copy 3 to local".
 */
export function copyStackedLabel(from: PaneSide, count: number): string {
  const to = COPY[from].to;
  return count > 0 ? `Copy ${count} to ${to}` : `Copy to ${to}`;
}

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
  /** What it copies and where to (#9291). */
  action: CopyAction;
  /** Why it is off, from {@link copyDisabledReason}; `null` when it is on. */
  disabledReason: string | null;
  onCopy: () => void;
}

/**
 * One copy arrow between the transfer view's panes. Off, it is "off with a
 * reason" (#9023): it stays in the tab order and says why in its tooltip, on
 * hover and on keyboard focus, and as its description (#7547).
 *
 * On, it names its count and destination and is the accent-filled primary,
 * so a live arrow and an off one differ by more than a faint tint (#9291).
 */
export function TransferCopyButton({
  from,
  action,
  disabledReason,
  onCopy,
}: TransferCopyButtonProps) {
  const copy = COPY[from];
  const Icon = from === "local" ? ArrowRight : ArrowLeft;
  const label = copyActionLabel(from, action);
  return (
    <Button
      variant={disabledReason ? "secondary" : "primary"}
      size="sm"
      icon={<Icon size={ICON_SIZE.sm} />}
      aria-label={label}
      aria-keyshortcuts="F5"
      tooltip={`${label} (F5)`}
      tooltipSide="top"
      disabledReason={disabledReason}
      onClick={onCopy}
      data-testid={copy.testId}
    >
      {/* Shown only when the panes stack and the arrows turn (transfer-1). */}
      <span className="transfer-view__copy-label">
        {copyStackedLabel(from, action.names.length)}
      </span>
    </Button>
  );
}
