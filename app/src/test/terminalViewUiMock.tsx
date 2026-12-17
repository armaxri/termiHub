/**
 * A flat `@/components/ui` double for TerminalView suites (#5756).
 *
 * Tooltips pass their child through, Button is a plain `<button>`, and the
 * dropdown menu renders its rows inline (each `MenuItem` a `<button>` whose
 * click fires `onSelect`), so a suite can click the toolbar's "…" menu actions
 * without driving Radix in jsdom. The real menu is covered by
 * `TerminalToolbarMore.test.tsx`. Submenus (`MenuSub*`) and radio rows render
 * inline too, so their rows are clickable without opening anything.
 *
 * Use from a `vi.mock` factory:
 * `vi.mock("@/components/ui", async () => (await import("@/test/terminalViewUiMock")).terminalViewUiMock());`
 */
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import React from "react";
import { vi } from "vitest";

interface MockButtonProps {
  icon?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  [key: string]: unknown;
}

/** Strips the Button primitive's own props and renders a plain button. */
const Button = React.forwardRef<HTMLButtonElement, MockButtonProps>(function Button(
  {
    icon,
    children,
    className,
    variant: _variant,
    size: _size,
    iconOnly: _iconOnly,
    fullWidth: _fullWidth,
    pendingLabel: _pendingLabel,
    errorToast: _errorToast,
    ...rest
  },
  ref
) {
  return (
    <button ref={ref} className={["ui-btn", className].filter(Boolean).join(" ")} {...rest}>
      {icon as React.ReactNode}
      {children as React.ReactNode}
    </button>
  );
});

interface MockMenuItemProps {
  icon?: React.ReactNode;
  shortcut?: React.ReactNode;
  children?: React.ReactNode;
  onSelect?: () => void;
  [key: string]: unknown;
}

/** A menu row as a button; the shortcut renders in a `ui-menu__shortcut` span. */
function MenuItem({ icon, shortcut, children, onSelect, ...rest }: MockMenuItemProps) {
  return (
    <button role="menuitem" {...rest} onClick={() => onSelect?.()}>
      {icon}
      {children}
      {shortcut ? <span className="ui-menu__shortcut">{shortcut}</span> : null}
    </button>
  );
}

/**
 * The shared on/off menu row as a button: `aria-checked` carries the state, and
 * it draws its own check box (`data-menu-check`) before the icon, as the real
 * `MenuCheckboxItem` does (#8044).
 */
function MenuCheckboxItem({ checked, children, icon, ...rest }: MockMenuItemProps) {
  const on = checked === true;
  return (
    <MenuItem
      role="menuitemcheckbox"
      aria-checked={on}
      icon={
        <>
          <span className="ui-menu__check" data-menu-check={on ? "checked" : "unchecked"} />
          {icon}
        </>
      }
      {...rest}
    >
      {children}
    </MenuItem>
  );
}

/** The empty check-box column of a command row. */
function MenuCheckSlot() {
  return <span className="ui-menu__check" />;
}

const CheckedContext = React.createContext(false);

/** A radio row's tick: renders only while its row is selected, as Radix does. */
function MenuItemIndicator({ children }: { children?: React.ReactNode }) {
  const checked = React.useContext(CheckedContext);
  return checked ? <span data-menu-tick="true">{children}</span> : null;
}

/** Children-only pass-through for roots, triggers and tooltips. */
function PassThrough({ children }: { children?: React.ReactNode }) {
  return <>{children}</>;
}

/** Inline menu surface that keeps its test id. */
function DropdownMenuContent({
  children,
  "data-testid": testId,
}: {
  children?: React.ReactNode;
  "data-testid"?: string;
}) {
  return (
    <div role="menu" data-testid={testId}>
      {children}
    </div>
  );
}

/** An inline submenu trigger row; the submenu content renders beside it. */
function MenuSubTrigger({ icon, children, ...rest }: MockMenuItemProps) {
  return (
    <button role="menuitem" aria-haspopup="menu" {...rest}>
      {icon}
      {children}
    </button>
  );
}

const RadioContext = React.createContext<{
  value?: string;
  onValueChange?: (value: string) => void;
}>({});

/** Holds the selected value for its `MenuRadioItem` rows. */
function MenuRadioGroup({
  value,
  onValueChange,
  children,
}: {
  value?: string;
  onValueChange?: (value: string) => void;
  children?: React.ReactNode;
}) {
  return (
    <RadioContext.Provider value={{ value, onValueChange }}>
      <div role="group">{children}</div>
    </RadioContext.Provider>
  );
}

/**
 * A radio menu row as a button: `aria-checked` mirrors the group's value, the
 * tick renders only on the selected row, and a click reports the row's value.
 */
function MenuRadioItem({ value, children, icon, ...rest }: MockMenuItemProps) {
  const group = React.useContext(RadioContext);
  const checked = group.value === value;
  return (
    <CheckedContext.Provider value={checked}>
      <button
        role="menuitemradio"
        aria-checked={checked}
        {...rest}
        onClick={() => group.onValueChange?.(value as string)}
      >
        {icon as React.ReactNode}
        {children}
      </button>
    </CheckedContext.Provider>
  );
}

/** The module double; `toast` methods are fresh spies per mock. */
export function terminalViewUiMock() {
  return {
    Tooltip: PassThrough,
    Button,
    DropdownMenuRoot: PassThrough,
    DropdownMenuTrigger: PassThrough,
    DropdownMenuContent,
    MenuItem,
    MenuCheckboxItem,
    MenuCheckSlot,
    MenuItemIndicator,
    MenuSeparator: () => <hr />,
    MenuSub: PassThrough,
    MenuSubTrigger,
    MenuSubContent: DropdownMenuContent,
    MenuRadioGroup,
    MenuRadioItem,
    toast: {
      info: vi.fn(),
      success: vi.fn(),
      error: vi.fn(),
      failure(f: ToastFailure) {
        return failureTo(this.error, f);
      },
    },
  };
}
