import type { ReactNode } from "react";
import {
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  type MenuWidth,
} from "@/components/ui";
import { StatusBarTip } from "./StatusBarTip";

/** Props for {@link StatusBarMenu}. */
export interface StatusBarMenuProps {
  /** What the bar shows: the current value (e.g. "LF", "UTF-8"). */
  value: ReactNode;
  /** The trigger's accessible name: the action (e.g. "Select line endings"). */
  label: string;
  /**
   * The trigger's tooltip; defaults to {@link label}. `null` shows none, for a
   * chip whose label already says everything.
   */
  tooltip?: ReactNode | null;
  /** The trigger's `data-testid`. */
  testId: string;
  /** More classes on the trigger, after the shared item classes. */
  className?: string;
  /** More attributes on the trigger, such as `data-*` state hooks. */
  triggerAttributes?: Record<`data-${string}`, string | undefined>;
  /** The menu surface's `data-testid`. */
  menuTestId?: string;
  /** More classes on the menu surface. */
  menuClassName?: string;
  /** Room the menu keeps from the window edge. */
  collisionPadding?: number;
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
 * The one menu of every status-bar chip that has one (#8667, #8716): the file
 * editor's items, the SSH, serial and workspace chips, host stats,
 * highlighting, broadcast and interface size. Each is a bar button that shows
 * the current value, names its action in a tooltip and opens a menu above the
 * bar. A click never changes anything by itself; the menu shows the choice
 * first, so chips that look alike behave alike (same look, same
 * implementation).
 */
export function StatusBarMenu({
  value,
  label,
  tooltip,
  testId,
  className,
  triggerAttributes,
  menuTestId,
  menuClassName,
  collisionPadding,
  align = "start",
  width,
  open,
  onOpenChange,
  keepFocusOnClose,
  children,
}: StatusBarMenuProps) {
  return (
    <DropdownMenuRoot open={open} onOpenChange={onOpenChange}>
      <StatusBarTip content={tooltip === undefined ? label : tooltip}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={`status-bar__item status-bar__item--interactive${className ? ` ${className}` : ""}`}
            aria-label={label}
            data-testid={testId}
            {...triggerAttributes}
          >
            {value}
          </button>
        </DropdownMenuTrigger>
      </StatusBarTip>
      <DropdownMenuContent
        width={width}
        side="top"
        align={align}
        sideOffset={4}
        collisionPadding={collisionPadding}
        className={menuClassName}
        data-testid={menuTestId}
        onCloseAutoFocus={keepFocusOnClose ? (e) => e.preventDefault() : undefined}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
