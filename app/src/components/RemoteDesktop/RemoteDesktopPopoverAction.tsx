import { useCallback, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Button, InlineStatus, type ButtonProps } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./RemoteDesktopPopoverAction.css";

interface RemoteDesktopPopoverActionProps extends Omit<
  ButtonProps,
  "variant" | "size" | "fullWidth" | "icon" | "children" | "iconOnly"
> {
  /** The glyph for the deed, drawn at the popover's icon size. */
  icon: LucideIcon;
  /** What the action does ("Upload files…", "Send to remote"). */
  label: ReactNode;
  /** A secondary note after the label ("or drop on screen"). */
  hint?: ReactNode;
}

/**
 * One action in a toolbar popover (#9769): the Files and Clipboard popovers
 * draw every action with it, so they share one look. It is a full-width
 * secondary button in primary text, so a ready action reads as enabled at a
 * glance; only an action that is off (`disabled` / `disabledReason`) dims.
 */
export function RemoteDesktopPopoverAction({
  icon: Icon,
  label,
  hint,
  className,
  ...buttonProps
}: RemoteDesktopPopoverActionProps) {
  return (
    <Button
      {...buttonProps}
      variant="secondary"
      size="sm"
      fullWidth
      icon={<Icon size={ICON_SIZE.sm} />}
      className={className ? `rd-popover-action ${className}` : "rd-popover-action"}
    >
      <span className="rd-popover-action__label">{label}</span>
      {hint != null && <span className="rd-popover-action__hint">{hint}</span>}
    </Button>
  );
}

/** The stack of a popover section's {@link RemoteDesktopPopoverAction}s. */
export function RemoteDesktopPopoverActions({ children }: { children: ReactNode }) {
  return <div className="rd-popover-actions">{children}</div>;
}

/** What a popover section's last action did, shown in its status line. */
export interface PopoverStatus {
  /** `success` for a done action, `info` for one that found nothing to do. */
  kind: "success" | "info";
  message: string;
}

/**
 * The state behind a section's {@link RemoteDesktopPopoverStatus} (#9887):
 * `show` reports an action's outcome, `clear` drops it once it is stale.
 */
export function usePopoverStatus(): {
  status: PopoverStatus | null;
  show: (kind: PopoverStatus["kind"], message: string) => void;
  clear: () => void;
} {
  const [status, setStatus] = useState<PopoverStatus | null>(null);
  const show = useCallback((kind: PopoverStatus["kind"], message: string) => {
    setStatus({ kind, message });
  }, []);
  const clear = useCallback(() => setStatus(null), []);
  return { status, show, clear };
}

/**
 * A popover section's status line (#9887): the outcome of its last action,
 * drawn right after the {@link RemoteDesktopPopoverActions} that ran it. The popover is open where the user clicked,
 * so a done send or copy is confirmed here, not in a corner toast; toasts are
 * kept for failures. Always mounted as a polite live region (empty, it takes
 * no space), so a screen reader announces each outcome.
 */
export function RemoteDesktopPopoverStatus({
  status,
  testId,
}: {
  status: PopoverStatus | null;
  testId: string;
}) {
  return (
    <InlineStatus
      kind={status?.kind ?? "success"}
      message={status?.message ?? null}
      testId={testId}
    />
  );
}
