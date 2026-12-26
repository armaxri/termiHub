import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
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
 * Told by every open {@link RemoteDesktopPopover} that it opened (`true`) and
 * closed (`false`), so the tab keeps its toolbar shown while any popover is
 * open (#6936, #9292). `null` outside a tab: the popover then reveals nothing.
 */
const PopoverRevealContext = createContext<((open: boolean) => void) | null>(null);

/** Wraps a tab's popovers; its value is the counter {@link usePopoverReveal} returns. */
export const PopoverRevealProvider = PopoverRevealContext.Provider;

/**
 * Whether any {@link RemoteDesktopPopover} under a {@link PopoverRevealProvider}
 * given `notePopover` is open. The tab keeps its toolbar revealed while one
 * is, so the popover's toolbar toggle and Disconnect stay in reach even when
 * the pointer leaves the tab or focus moves into the popover (#9292).
 */
export function usePopoverReveal(): {
  popoverOpen: boolean;
  notePopover: (open: boolean) => void;
} {
  const [openCount, setOpenCount] = useState(0);
  const notePopover = useCallback((open: boolean) => {
    setOpenCount((n) => Math.max(0, n + (open ? 1 : -1)));
  }, []);
  return { popoverOpen: openCount > 0, notePopover };
}

/** Tell the tab this popover is open while it is mounted (#9292). */
function useRevealToolbarWhileOpen(): void {
  const note = useContext(PopoverRevealContext);
  useEffect(() => {
    if (!note) return;
    note(true);
    return () => note(false);
  }, [note]);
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
 * to the toolbar button on close. While open it keeps the toolbar shown
 * (#9292), so the toggle that closes it and Disconnect stay in reach. Each
 * popover adds its own placement class and body.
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
  useRevealToolbarWhileOpen();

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
