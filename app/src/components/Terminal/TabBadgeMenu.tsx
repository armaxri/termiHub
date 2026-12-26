import React, { useState, type ReactNode } from "react";
import {
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  MenuLabel,
  Tooltip,
} from "@/components/ui";

/** The one action a tab badge's menu offers: "Stop recording", "Reset to 13 px". */
export interface TabBadgeAction {
  label: string;
  /** A stop (recording, logging, automation) reads as destructive. */
  danger?: boolean;
  onSelect: () => void;
}

/** Props of {@link TabBadgeMenu}. */
export interface TabBadgeMenuProps {
  /** What the badge means, as its accessible name and the menu's first line. */
  label: string;
  /** The tooltip; says what the badge means, never "Click to …". */
  tooltip: string;
  className: string;
  testId: string;
  /** The badge's action; without one a click only selects the tab. */
  action?: TabBadgeAction;
  children: ReactNode;
}

/**
 * The menu anchor. Radix's trigger props (`aria-haspopup`, `aria-expanded`,
 * a pointer-down toggle, a button `type`) are dropped: the badge stays a
 * labelled image inside `role="tab"`, not a nested control, and the menu opens
 * on the click that also selects the tab. Everything else (the tooltip's
 * handlers, the ref Radix positions the menu against) reaches the span.
 */
const BadgeAnchor = React.forwardRef<HTMLSpanElement, React.HTMLAttributes<HTMLSpanElement>>(
  function BadgeAnchor(props, ref) {
    const {
      "aria-haspopup": _haspopup,
      "aria-expanded": _expanded,
      "aria-controls": _controls,
      onPointerDown: _pointerDown,
      onKeyDown: _keyDown,
      id: _id,
      ...rest
    } = props;
    const spanProps = { ...rest } as React.HTMLAttributes<HTMLSpanElement> & {
      type?: string;
      disabled?: boolean;
    };
    delete spanProps.type;
    delete spanProps.disabled;
    return <span ref={ref} {...spanProps} />;
  }
);

/**
 * The one look and behaviour of a tab badge that has an action (#9033): text
 * size, recording, logging and the running automation. A click on the badge
 * is a click on the tab, so it selects the tab, and it opens a small menu
 * that names what the badge means and offers its action ("Stop recording",
 * "Reset to 13 px"). Nothing stops or resets on the click itself. Keyboard
 * users reach the same actions in the tab's context menu.
 */
export function TabBadgeMenu({
  label,
  tooltip,
  className,
  testId,
  action,
  children,
}: TabBadgeMenuProps) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenuRoot open={open} onOpenChange={setOpen}>
      <Tooltip content={tooltip} side="bottom">
        <DropdownMenuTrigger asChild>
          <BadgeAnchor
            className={className}
            role="img"
            aria-label={label}
            onClick={() => setOpen(true)}
            data-testid={testId}
          >
            {children}
          </BadgeAnchor>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        aria-label={label}
        data-testid={`${testId}-menu`}
        // The anchor is an image, not a focusable control: leave focus where
        // the selected tab put it.
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <MenuLabel>{label}</MenuLabel>
        {action && (
          <MenuItem
            danger={action.danger}
            onSelect={action.onSelect}
            data-testid={`${testId}-action`}
          >
            {action.label}
          </MenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
