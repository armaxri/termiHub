import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import { Button, Tooltip, TooltipProvider } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

interface RemoteDesktopPopoverProps {
  /** The header title, also the dialog's accessible name. */
  title: string;
  /** Extra class for the popover's own placement and sections (`rd-files`, `rd-clipboard`). */
  className: string;
  /** The popover's test id. */
  testId: string;
  /** The close button's test id. */
  closeTestId: string;
  onClose: () => void;
  /** Where focus returns when the popover closes: its toolbar button (#6593). */
  returnFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

/**
 * Move focus into the popover when it opens and back to its opener when it
 * closes (#6593), so Escape or the X never drops focus on the page body.
 * Focus only returns when it was lost or still inside the popover: Browse
 * remote files hands focus to the File Browser, which keeps it.
 */
function usePopoverFocus(
  containerRef: RefObject<HTMLDivElement | null>,
  returnFocusRef: RefObject<HTMLElement | null> | undefined
): void {
  useEffect(() => {
    const container = containerRef.current;
    const opener = document.activeElement;
    // The toolbar button, else whatever opened the popover (a mouse click in
    // WKWebView leaves the button unfocused, so the ref comes first).
    const returnTo =
      returnFocusRef?.current ??
      (opener instanceof HTMLElement && opener !== document.body ? opener : null);
    container?.focus();
    return () => {
      const active = document.activeElement;
      const lost = !active || active === document.body || !!container?.contains(active);
      if (!lost) return;
      if (returnTo?.isConnected) returnTo.focus();
    };
  }, [containerRef, returnFocusRef]);
}

/**
 * The one popover shell of the remote desktop toolbar (Files, Clipboard,
 * #8476): a dialog under the toolbar with a title, a close button named in
 * the shared Tooltip, Escape to close, and focus moved in on open and back
 * to the toolbar button on close. Each popover adds its own placement class
 * and body.
 */
export function RemoteDesktopPopover({
  title,
  className,
  testId,
  closeTestId,
  onClose,
  returnFocusRef,
  children,
}: RemoteDesktopPopoverProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  usePopoverFocus(containerRef, returnFocusRef);

  return (
    <TooltipProvider>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape closes the dialog from anywhere inside it; the lint allows this on <dialog> but cannot see role="dialog" */}
      <div
        ref={containerRef}
        className={`rd-popover ${className}`}
        role="dialog"
        tabIndex={-1}
        aria-label={title}
        data-testid={testId}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        <div className="rd-popover__header">
          <span>{title}</span>
          <Tooltip content="Close" side="bottom">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<X size={ICON_SIZE.sm} />}
              aria-label="Close"
              onClick={onClose}
              data-testid={closeTestId}
            />
          </Tooltip>
        </div>
        {children}
      </div>
    </TooltipProvider>
  );
}
