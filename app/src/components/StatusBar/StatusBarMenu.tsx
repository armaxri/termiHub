import type { ReactNode } from "react";
import {
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  Tooltip,
  type MenuWidth,
} from "@/components/ui";

/** Props for {@link StatusBarMenu}. */
export interface StatusBarMenuProps {
  /** What the bar shows: the current value (e.g. "LF", "UTF-8"). */
  value: ReactNode;
  /** The trigger's accessible name: the action (e.g. "Select line endings"). */
  label: string;
  /** The trigger's tooltip; defaults to {@link label}. */
  tooltip?: ReactNode;
  /** The trigger's `data-testid`. */
  testId: string;
  /** Which trigger edge the menu lines up with. */
  align?: "start" | "end";
  /** Minimum-width preset of the menu surface. */
  width?: MenuWidth;
  /** Controlled open state, for a menu that resets itself on close. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Keep focus where it was when the menu closes (the language search does). */
  keepFocusOnClose?: boolean;
  /** The menu rows. */
  children: ReactNode;
}

/**
 * The one menu of the file editor's status-bar items (#8667): indentation,
 * encoding, line endings and language. Each is a bar button that shows the
 * current value, names its action in a tooltip and opens a menu above the bar,
 * so items that look alike behave alike (same look, same implementation).
 */
export function StatusBarMenu({
  value,
  label,
  tooltip,
  testId,
  align = "start",
  width,
  open,
  onOpenChange,
  keepFocusOnClose,
  children,
}: StatusBarMenuProps) {
  return (
    <DropdownMenuRoot open={open} onOpenChange={onOpenChange}>
      <Tooltip content={tooltip ?? label} side="top">
        <DropdownMenuTrigger asChild>
          <button
            className="status-bar__item status-bar__item--interactive"
            aria-label={label}
            data-testid={testId}
          >
            {value}
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent
        width={width}
        side="top"
        align={align}
        sideOffset={4}
        onCloseAutoFocus={keepFocusOnClose ? (e) => e.preventDefault() : undefined}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
