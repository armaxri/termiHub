import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui";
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
