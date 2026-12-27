import React, { createContext, useContext, useId } from "react";
import * as RadixContextMenu from "@radix-ui/react-context-menu";
import * as RadixDropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronRight, Square, SquareCheck } from "lucide-react";
import { toViewportPx } from "@/utils/interfaceZoom";
import { ICON_SIZE } from "./iconSize";
import { ExternalMark } from "./ExternalMark";
import { MenuScrollCues } from "./MenuScrollCues";
import {
  contextMenuAlignOffset,
  dropdownBoundary,
  lastContextMenuY,
  MENU_COLLISION_PADDING,
  setRef,
} from "./menuPlacement";
import { useModalBody } from "./Modal";
import { closeOpenTooltips } from "./Tooltip";
import "./ui.css";

/**
 * Shared Menu primitive: token-styled skins over
 * `@radix-ui/react-context-menu` and `@radix-ui/react-dropdown-menu`.
 *
 * Compose a menu from a root + trigger ({@link ContextMenuRoot} /
 * {@link DropdownMenuRoot}), one content surface ({@link ContextMenuContent} /
 * {@link DropdownMenuContent}, which portals and stacks on the `--z-popover`
 * tier, #4347), and the kind-agnostic parts ({@link MenuItem},
 * {@link MenuSeparator}, {@link MenuLabel}, …). The parts read the menu kind
 * from the enclosing content, so the same item tree renders inside a
 * right-click context menu or a click-opened dropdown.
 *
 * App code must not import the Radix menu packages directly — the
 * `tokenDiscipline` guard enforces that only `ui/` does.
 */

/** Which Radix menu family the enclosing content belongs to. */
type MenuKind = "context" | "dropdown";

const MenuKindContext = createContext<MenuKind | null>(null);

/**
 * The portal target of the enclosing content (#9353): a submenu opened from a
 * menu portaled into a dialog portals there too, or the dialog, which blocks
 * pointer events outside itself, would leave it unclickable.
 */
const MenuContainerContext = createContext<HTMLElement | null | undefined>(undefined);

/** Reads the enclosing menu kind; throws when a part is used outside a content. */
function useMenuKind(part: string): MenuKind {
  const kind = useContext(MenuKindContext);
  if (!kind) {
    throw new Error(`${part} must be rendered inside a ContextMenuContent or DropdownMenuContent`);
  }
  return kind;
}

/**
 * Guard against the right-press that opened a context menu selecting an item
 * on its release (#4915). macOS and GTK fire `contextmenu` on the button's
 * *press*, so the release of that same press lands on the already-open menu,
 * and Radix reads a pointerup on an item that saw no pointerdown as a
 * press-drag-release selection — on a terminal that silently picked the first
 * item (Paste). `armed` is true from the moment a context menu opens until the
 * first press inside it or the first release anywhere, and while it is true an
 * item ignores the pointerup. Dropdown menus are unaffected: they open on a
 * left press whose release is meant to be able to select.
 */
interface OpeningReleaseGuard {
  armed: React.MutableRefObject<boolean>;
}

const OpeningReleaseGuardContext = createContext<OpeningReleaseGuard | null>(null);

/**
 * Composes an item's `onPointerUp` with the opening-release guard: inside a
 * context menu, the release of the opening press is swallowed (default
 * prevented, so Radix's own select-on-release handler skips it).
 */
function useGuardedPointerUp(
  onPointerUp: React.PointerEventHandler<HTMLDivElement> | undefined
): React.PointerEventHandler<HTMLDivElement> | undefined {
  const guard = useContext(OpeningReleaseGuardContext);
  if (!guard) return onPointerUp;
  return (event) => {
    onPointerUp?.(event);
    if (guard.armed.current) {
      guard.armed.current = false;
      event.preventDefault();
    }
  };
}

/**
 * Closes every tooltip as a menu opens: the menu is then the top layer, so
 * the first Escape closes it, whatever tooltip showed (or was about to) when
 * it opened (run 50632833197). Tooltips outside it stay shut while it is open
 * (`Tooltip`).
 */
function CloseTooltipsOnOpen(): null {
  // Mounted inside the menu's content, which Radix renders only while open.
  React.useLayoutEffect(() => closeOpenTooltips(), []);
  return null;
}

/** Joins class names, skipping falsy entries. */
function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

/** Minimum-width preset for a menu surface. */
export type MenuWidth = "default" | "wide";

/** Props shared by both content surfaces. */
interface MenuContentExtras {
  /** Portal target; defaults to `document.body` (pass a Modal/overlay node to stay inside it). */
  container?: HTMLElement | null;
  /** `wide` raises the minimum width for menus with long rows (language, monitoring). */
  width?: MenuWidth;
}

export { contextMenuAlignOffset, MENU_COLLISION_PADDING } from "./menuPlacement";

// ── Roots & triggers ──────────────────────────────────────────────────────

/** Root of a right-click context menu. */
export const ContextMenuRoot = RadixContextMenu.Root;
/** The area that opens the context menu on right-click / long-press. */
export const ContextMenuTrigger = RadixContextMenu.Trigger;
/** Root of a click-opened dropdown menu. */
export const DropdownMenuRoot = RadixDropdownMenu.Root;
/** The control that toggles the dropdown menu. */
export const DropdownMenuTrigger = RadixDropdownMenu.Trigger;

// ── Content surfaces ──────────────────────────────────────────────────────

/** Props for {@link ContextMenuContent}. */
export type ContextMenuContentProps = React.ComponentPropsWithoutRef<
  typeof RadixContextMenu.Content
> &
  MenuContentExtras;

/** The portaled, token-styled surface of a context menu. */
export const ContextMenuContent = React.forwardRef<
  React.ElementRef<typeof RadixContextMenu.Content>,
  ContextMenuContentProps
>(function ContextMenuContent(
  { className, container, width, style, alignOffset, children, onPointerDownCapture, ...rest },
  ref
) {
  // Open up from the pointer when it fits better there (#6660), unless the caller chose.
  // Measured as the surface attaches (the portal renders it after this component
  // mounts), before Radix applies the height cap: its natural height.
  const [autoOffset, setAutoOffset] = React.useState(0);
  const surfaceRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      setRef(ref, node);
      if (!node) return;
      setAutoOffset(
        // The pointer and window are viewport px; the surface's height is its
        // own layout px, which the interface zoom scales (#8728).
        contextMenuAlignOffset(
          lastContextMenuY(),
          toViewportPx(node.offsetHeight),
          window.innerHeight
        )
      );
    },
    [ref]
  );
  // The content mounts when the menu opens, so the guard starts armed.
  const armed = React.useRef(true);
  const guard = React.useMemo<OpeningReleaseGuard>(() => ({ armed }), []);
  React.useEffect(() => {
    // A release that lands outside every item still ends the opening gesture.
    // Bubble phase on window runs after the item's own handler has checked it.
    const disarm = () => {
      armed.current = false;
    };
    window.addEventListener("pointerup", disarm);
    return () => window.removeEventListener("pointerup", disarm);
  }, []);
  return (
    <RadixContextMenu.Portal container={container}>
      <RadixContextMenu.Content
        ref={surfaceRef}
        className={cx("ui-menu__content", width === "wide" && "ui-menu__content--wide", className)}
        alignOffset={alignOffset ?? autoOffset}
        avoidCollisions
        collisionPadding={MENU_COLLISION_PADDING}
        // Cap the surface to the room Radix found; it scrolls past that (#6660).
        style={
          {
            "--ui-menu-max-height": "var(--radix-context-menu-content-available-height)",
            ...style,
          } as React.CSSProperties
        }
        onPointerDownCapture={(event) => {
          onPointerDownCapture?.(event);
          armed.current = false;
        }}
        {...rest}
      >
        <OpeningReleaseGuardContext.Provider value={guard}>
          <MenuKindContext.Provider value="context">
            <MenuContainerContext.Provider value={container}>
              <CloseTooltipsOnOpen />
              <MenuScrollCues>{children}</MenuScrollCues>
            </MenuContainerContext.Provider>
          </MenuKindContext.Provider>
        </OpeningReleaseGuardContext.Provider>
      </RadixContextMenu.Content>
    </RadixContextMenu.Portal>
  );
});

/** Props for {@link DropdownMenuContent}. */
export type DropdownMenuContentProps = React.ComponentPropsWithoutRef<
  typeof RadixDropdownMenu.Content
> &
  MenuContentExtras;

/** The portaled, token-styled surface of a dropdown menu. */
export const DropdownMenuContent = React.forwardRef<
  React.ElementRef<typeof RadixDropdownMenu.Content>,
  DropdownMenuContentProps
>(function DropdownMenuContent({ className, container, width, style, children, ...rest }, ref) {
  const modalBody = useModalBody();
  return (
    <RadixDropdownMenu.Portal container={container}>
      <RadixDropdownMenu.Content
        ref={ref}
        className={cx("ui-menu__content", width === "wide" && "ui-menu__content--wide", className)}
        // A dialog clips what it holds, so its menu fits into it (and scrolls);
        // opened from its body, between its head and footer (#8098).
        collisionBoundary={dropdownBoundary(container, modalBody)}
        avoidCollisions
        collisionPadding={MENU_COLLISION_PADDING}
        style={
          {
            "--ui-menu-max-height": "var(--radix-dropdown-menu-content-available-height)",
            ...style,
          } as React.CSSProperties
        }
        {...rest}
      >
        <MenuKindContext.Provider value="dropdown">
          <MenuContainerContext.Provider value={container}>
            <CloseTooltipsOnOpen />
            <MenuScrollCues>{children}</MenuScrollCues>
          </MenuContainerContext.Provider>
        </MenuKindContext.Provider>
      </RadixDropdownMenu.Content>
    </RadixDropdownMenu.Portal>
  );
});

// ── Items ─────────────────────────────────────────────────────────────────

/** Decorations every item-like row supports. */
interface MenuRowExtras {
  /** Destructive action (Delete, Remove…): rendered in the error colour. */
  danger?: boolean;
  /** Leading icon, rendered before the label. */
  icon?: React.ReactNode;
  /** Trailing keyboard accelerator hint (e.g. "⌘,"); nothing renders when empty. */
  shortcut?: React.ReactNode;
  /** Trailing secondary text (e.g. "current", "— Experimental"); nothing renders when empty. */
  hint?: React.ReactNode;
  /**
   * Muted second line under the label that says what the action does, for
   * actions whose difference a label alone cannot carry (e.g. Pause vs Stop,
   * #5840); nothing renders when empty.
   */
  description?: React.ReactNode;
  /**
   * The row opens a page in the browser (#9112): draws the shared trailing
   * {@link ExternalMark} after the label and adds "(opens in browser)" to its
   * accessible name, the same marker `Button` draws.
   */
  opensExternal?: boolean;
  /**
   * Why the row is off (#9023), or `null` while it is on. Set, the row is "off
   * with a reason": `aria-disabled` rather than Radix `disabled`, so arrows and
   * type-ahead still reach it; selecting it does nothing and keeps the menu
   * open; and the reason is its `aria-describedby` description, shown under
   * the label while the row has keyboard focus. It looks like a disabled row.
   * Prefer it over `disabled` whenever there is a reason to give: a row left
   * Radix-`disabled` is skipped by the keyboard and says nothing.
   */
  disabledReason?: string | null;
}

/**
 * The parts an "off with a reason" row (#9023) adds to a Radix menu row: the
 * aria and data attributes, a select that does nothing, and the reason node.
 * `null` fields while the row is on, so a Radix-`disabled` row keeps its own
 * attributes.
 */
function useOffReason<E extends Event>(
  disabledReason: string | null | undefined,
  describedBy: string | undefined,
  onSelect: ((event: E) => void) | undefined
) {
  const reasonId = useId();
  if (!disabledReason) return { rowProps: { onSelect }, reasonNode: null };
  return {
    rowProps: {
      onSelect: (event: E) => event.preventDefault(),
      "aria-disabled": true,
      "aria-describedby": describedBy ? `${reasonId} ${describedBy}` : reasonId,
      // Radix reads `disabled` from its prop, not this attribute: the row
      // stays focusable and only borrows the disabled row's look.
      "data-disabled": "",
      "data-off-reason": "",
    },
    // aria-hidden keeps the reason out of the row's name; the description
    // still reads it. Visible only on keyboard focus (ui.css).
    reasonNode: (
      <span id={reasonId} className="ui-menu__off-reason" aria-hidden="true">
        {disabledReason}
      </span>
    ),
  };
}

/** Renders a row's icon, label and trailing decorations. */
function RowBody({
  icon,
  children,
  hint,
  shortcut,
  description,
  opensExternal,
  reasonNode,
  disabledReason,
}: Pick<
  MenuRowExtras,
  "icon" | "hint" | "shortcut" | "description" | "opensExternal" | "disabledReason"
> & {
  children?: React.ReactNode;
  reasonNode?: React.ReactNode;
}) {
  // A hint or description that already says the reason is shown, not spoken
  // twice; the reason line under the label then stays hidden too.
  const hintIsReason = !!disabledReason && hint === disabledReason;
  const descriptionIsReason = !!disabledReason && description === disabledReason;
  return (
    <>
      {icon}
      {description ? (
        <span className="ui-menu__text">
          <span className="ui-menu__title">{children}</span>
          <span className="ui-menu__description" aria-hidden={descriptionIsReason || undefined}>
            {description}
          </span>
        </span>
      ) : (
        children
      )}
      {opensExternal ? <ExternalMark /> : null}
      {hint ? (
        <span className="ui-menu__hint" aria-hidden={hintIsReason || undefined}>
          {hint}
        </span>
      ) : null}
      {shortcut ? <span className="ui-menu__shortcut">{shortcut}</span> : null}
      {hintIsReason || descriptionIsReason ? <span hidden>{reasonNode}</span> : reasonNode}
    </>
  );
}

/** Props for {@link MenuItem}. */
export type MenuItemProps = React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.Item> &
  MenuRowExtras;

/** A selectable menu row. Fires `onSelect` and closes the menu (unless prevented). */
export const MenuItem = React.forwardRef<HTMLDivElement, MenuItemProps>(function MenuItem(
  {
    className,
    danger,
    icon,
    shortcut,
    hint,
    description,
    opensExternal,
    disabledReason,
    children,
    onPointerUp,
    onSelect,
    disabled,
    "aria-describedby": describedBy,
    ...rest
  },
  ref
) {
  const kind = useMenuKind("MenuItem");
  const guardedPointerUp = useGuardedPointerUp(onPointerUp);
  const { rowProps, reasonNode } = useOffReason(disabledReason, describedBy, onSelect);
  const Item = kind === "context" ? RadixContextMenu.Item : RadixDropdownMenu.Item;
  return (
    <Item
      ref={ref}
      className={cx("ui-menu__item", danger && "ui-menu__item--danger", className)}
      onPointerUp={guardedPointerUp}
      aria-describedby={describedBy}
      // A reason wins over a bare `disabled`: the row stays reachable.
      disabled={disabledReason ? false : disabled}
      {...rest}
      {...rowProps}
    >
      <RowBody
        icon={icon}
        hint={hint}
        shortcut={shortcut}
        description={description}
        opensExternal={opensExternal}
        disabledReason={disabledReason}
        reasonNode={reasonNode}
      >
        {children}
      </RowBody>
    </Item>
  );
});

/**
 * The check box of an on/off menu row: an empty box while off and a ticked box
 * while on, so the row reads as a setting with two states, not a command, in
 * every menu (#6698, #8044). Only {@link MenuCheckboxItem} draws it; a menu
 * never draws its own on/off mark. Decorative: the row carries `aria-checked`.
 */
function MenuCheckBox({ checked }: { checked: boolean }): React.ReactElement {
  const Icon = checked ? SquareCheck : Square;
  return (
    <span
      className={cx("ui-menu__check", checked && "ui-menu__check--on")}
      data-menu-check={checked ? "checked" : "unchecked"}
      aria-hidden="true"
    >
      <Icon size={ICON_SIZE.sm} />
    </span>
  );
}

/**
 * Props for {@link MenuCheckboxItem}. No `icon`: the check box is the row's
 * one leading glyph (#8367).
 */
export type MenuCheckboxItemProps = React.ComponentPropsWithoutRef<
  typeof RadixDropdownMenu.CheckboxItem
> &
  Omit<MenuRowExtras, "icon">;

/**
 * The one on/off menu row (#8044): every on/off entry of every menu (context,
 * dropdown, row menus) is this row. Its check box — empty while off, ticked
 * while on — sits in the icon column, in place of an icon, so its label starts
 * where every command row's label does (#8367). Radix gives it
 * `role="menuitemcheckbox"`, `aria-checked` and Enter/Space toggling. Callers
 * pass only the label: never an icon and never a tick of their own.
 */
export const MenuCheckboxItem = React.forwardRef<HTMLDivElement, MenuCheckboxItemProps>(
  function MenuCheckboxItem(
    {
      className,
      danger,
      shortcut,
      hint,
      description,
      disabledReason,
      children,
      onPointerUp,
      onSelect,
      disabled,
      "aria-describedby": describedBy,
      ...rest
    },
    ref
  ) {
    const kind = useMenuKind("MenuCheckboxItem");
    const guardedPointerUp = useGuardedPointerUp(onPointerUp);
    const { rowProps, reasonNode } = useOffReason(disabledReason, describedBy, onSelect);
    const Item =
      kind === "context" ? RadixContextMenu.CheckboxItem : RadixDropdownMenu.CheckboxItem;
    return (
      <Item
        ref={ref}
        className={cx("ui-menu__item", danger && "ui-menu__item--danger", className)}
        onPointerUp={guardedPointerUp}
        aria-describedby={describedBy}
        disabled={disabledReason ? false : disabled}
        {...rest}
        {...rowProps}
      >
        <MenuCheckBox checked={rest.checked === true} />
        <RowBody
          hint={hint}
          shortcut={shortcut}
          description={description}
          disabledReason={disabledReason}
          reasonNode={reasonNode}
        >
          {children}
        </RowBody>
      </Item>
    );
  }
);

/** Props for {@link MenuRadioGroup}. */
export type MenuRadioGroupProps = React.ComponentPropsWithoutRef<
  typeof RadixDropdownMenu.RadioGroup
>;

/** A single-choice group of {@link MenuRadioItem}s. */
export const MenuRadioGroup = React.forwardRef<HTMLDivElement, MenuRadioGroupProps>(
  function MenuRadioGroup(props, ref) {
    const kind = useMenuKind("MenuRadioGroup");
    const Group = kind === "context" ? RadixContextMenu.RadioGroup : RadixDropdownMenu.RadioGroup;
    return <Group ref={ref} {...props} />;
  }
);

/** Props for {@link MenuRadioItem}. */
export type MenuRadioItemProps = React.ComponentPropsWithoutRef<
  typeof RadixDropdownMenu.RadioItem
> &
  MenuRowExtras;

/** One choice inside a {@link MenuRadioGroup}; pair with {@link MenuItemIndicator} for its tick. */
export const MenuRadioItem = React.forwardRef<HTMLDivElement, MenuRadioItemProps>(
  function MenuRadioItem(
    {
      className,
      danger,
      icon,
      shortcut,
      hint,
      description,
      disabledReason,
      children,
      onPointerUp,
      onSelect,
      disabled,
      "aria-describedby": describedBy,
      ...rest
    },
    ref
  ) {
    const kind = useMenuKind("MenuRadioItem");
    const guardedPointerUp = useGuardedPointerUp(onPointerUp);
    const { rowProps, reasonNode } = useOffReason(disabledReason, describedBy, onSelect);
    const Item = kind === "context" ? RadixContextMenu.RadioItem : RadixDropdownMenu.RadioItem;
    return (
      <Item
        ref={ref}
        className={cx("ui-menu__item", danger && "ui-menu__item--danger", className)}
        onPointerUp={guardedPointerUp}
        aria-describedby={describedBy}
        disabled={disabledReason ? false : disabled}
        {...rest}
        {...rowProps}
      >
        <RowBody
          icon={icon}
          hint={hint}
          shortcut={shortcut}
          description={description}
          disabledReason={disabledReason}
          reasonNode={reasonNode}
        >
          {children}
        </RowBody>
      </Item>
    );
  }
);

/** Props for {@link MenuItemIndicator}. */
export type MenuItemIndicatorProps = React.ComponentPropsWithoutRef<
  typeof RadixDropdownMenu.ItemIndicator
>;

/**
 * Shows its children only while the enclosing radio item is checked: the tick
 * of a single-choice row. On/off rows use {@link MenuCheckboxItem}, which draws
 * its own check box.
 */
export const MenuItemIndicator = React.forwardRef<HTMLSpanElement, MenuItemIndicatorProps>(
  function MenuItemIndicator({ className, ...rest }, ref) {
    const kind = useMenuKind("MenuItemIndicator");
    const Indicator =
      kind === "context" ? RadixContextMenu.ItemIndicator : RadixDropdownMenu.ItemIndicator;
    return <Indicator ref={ref} className={cx("ui-menu__indicator", className)} {...rest} />;
  }
);

/**
 * The tick column of a single-choice row ({@link MenuRadioItem}): a tick while
 * the row is the chosen one, and the same room while it is not, so the labels
 * of every choice align in the icon column (#5671, #5832). Every single-choice
 * menu draws it, the file list's "Sort by" and the remote desktop's scaling
 * alike (#8477): one look, one implementation. Pass it as the row's first child.
 */
export function MenuTick(): React.ReactElement {
  return (
    <span className="ui-menu__tick">
      <MenuItemIndicator>
        <Check size={ICON_SIZE.sm} />
      </MenuItemIndicator>
    </span>
  );
}

// ── Structure ─────────────────────────────────────────────────────────────

/** Props for {@link MenuSeparator}. */
export type MenuSeparatorProps = React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.Separator>;

/** A token-styled divider between groups of menu rows. */
export const MenuSeparator = React.forwardRef<HTMLDivElement, MenuSeparatorProps>(
  function MenuSeparator({ className, ...rest }, ref) {
    const kind = useMenuKind("MenuSeparator");
    const Separator = kind === "context" ? RadixContextMenu.Separator : RadixDropdownMenu.Separator;
    return <Separator ref={ref} className={cx("ui-menu__separator", className)} {...rest} />;
  }
);

/** Props for {@link MenuLabel}. */
export type MenuLabelProps = React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.Label>;

/** A non-interactive section heading inside a menu. */
export const MenuLabel = React.forwardRef<HTMLDivElement, MenuLabelProps>(function MenuLabel(
  { className, ...rest },
  ref
) {
  const kind = useMenuKind("MenuLabel");
  const Label = kind === "context" ? RadixContextMenu.Label : RadixDropdownMenu.Label;
  return <Label ref={ref} className={cx("ui-menu__label", className)} {...rest} />;
});

/** Props for {@link MenuGroup}. */
export type MenuGroupProps = React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.Group>;

/** Groups related rows (for assistive tech); no visual chrome of its own. */
export const MenuGroup = React.forwardRef<HTMLDivElement, MenuGroupProps>(
  function MenuGroup(props, ref) {
    const kind = useMenuKind("MenuGroup");
    const Group = kind === "context" ? RadixContextMenu.Group : RadixDropdownMenu.Group;
    return <Group ref={ref} {...props} />;
  }
);

// ── Submenus ──────────────────────────────────────────────────────────────

/** Props for {@link MenuSub}. */
export type MenuSubProps = React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.Sub>;

/** Root of a nested submenu (e.g. "Move to window ▸"). */
export function MenuSub(props: MenuSubProps): React.ReactElement {
  const kind = useMenuKind("MenuSub");
  return kind === "context" ? (
    <RadixContextMenu.Sub {...props} />
  ) : (
    <RadixDropdownMenu.Sub {...props} />
  );
}

/** Props for {@link MenuSubTrigger}. */
export type MenuSubTriggerProps = React.ComponentPropsWithoutRef<
  typeof RadixDropdownMenu.SubTrigger
> &
  Pick<MenuRowExtras, "icon" | "hint" | "disabledReason">;

/**
 * The row that opens a {@link MenuSubContent}; renders a trailing chevron.
 * Off with a reason ({@link MenuRowExtras.disabledReason}), it is a plain
 * row that opens nothing: arrows still reach it and it says why.
 */
export const MenuSubTrigger = React.forwardRef<HTMLDivElement, MenuSubTriggerProps>(
  function MenuSubTrigger(
    { className, icon, hint, disabledReason, children, "aria-describedby": describedBy, ...rest },
    ref
  ) {
    const kind = useMenuKind("MenuSubTrigger");
    const { rowProps, reasonNode } = useOffReason<Event>(disabledReason, describedBy, undefined);
    if (disabledReason) {
      // A Radix sub trigger would open its submenu on hover, Enter or
      // ArrowRight; an item in its place opens nothing and stays reachable.
      const Item = kind === "context" ? RadixContextMenu.Item : RadixDropdownMenu.Item;
      return (
        <Item
          ref={ref}
          className={cx("ui-menu__item ui-menu__sub-trigger", className)}
          aria-haspopup="menu"
          {...(rest as React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.Item>)}
          {...rowProps}
        >
          <RowBody icon={icon} hint={hint} disabledReason={disabledReason} reasonNode={reasonNode}>
            {children}
          </RowBody>
          <ChevronRight size={ICON_SIZE.sm} className="ui-menu__sub-arrow" aria-hidden="true" />
        </Item>
      );
    }
    const Trigger = kind === "context" ? RadixContextMenu.SubTrigger : RadixDropdownMenu.SubTrigger;
    return (
      <Trigger
        ref={ref}
        className={cx("ui-menu__item ui-menu__sub-trigger", className)}
        aria-describedby={describedBy}
        {...rest}
      >
        <RowBody icon={icon} hint={hint}>
          {children}
        </RowBody>
        <ChevronRight size={ICON_SIZE.sm} className="ui-menu__sub-arrow" aria-hidden="true" />
      </Trigger>
    );
  }
);

/** Props for {@link MenuSubContent}. */
export type MenuSubContentProps = React.ComponentPropsWithoutRef<
  typeof RadixDropdownMenu.SubContent
> &
  MenuContentExtras;

/** The portaled surface of a submenu, styled like its parent content. */
export const MenuSubContent = React.forwardRef<HTMLDivElement, MenuSubContentProps>(
  function MenuSubContent(
    { className, container: ownContainer, width, style, children, ...rest },
    ref
  ) {
    const kind = useMenuKind("MenuSubContent");
    // Where its parent menu portals, unless the caller chose (#9353).
    const inherited = useContext(MenuContainerContext);
    const container = ownContainer !== undefined ? ownContainer : inherited;
    const modalBody = useModalBody();
    const classes = cx("ui-menu__content", width === "wide" && "ui-menu__content--wide", className);
    const body = (
      <MenuContainerContext.Provider value={container}>
        <MenuScrollCues>{children}</MenuScrollCues>
      </MenuContainerContext.Provider>
    );
    return kind === "context" ? (
      <RadixContextMenu.Portal container={container}>
        <RadixContextMenu.SubContent
          ref={ref}
          className={classes}
          avoidCollisions
          collisionPadding={MENU_COLLISION_PADDING}
          style={
            {
              "--ui-menu-max-height": "var(--radix-context-menu-content-available-height)",
              ...style,
            } as React.CSSProperties
          }
          {...rest}
        >
          {body}
        </RadixContextMenu.SubContent>
      </RadixContextMenu.Portal>
    ) : (
      <RadixDropdownMenu.Portal container={container}>
        <RadixDropdownMenu.SubContent
          ref={ref}
          className={classes}
          collisionBoundary={dropdownBoundary(container, modalBody)}
          avoidCollisions
          collisionPadding={MENU_COLLISION_PADDING}
          style={
            {
              "--ui-menu-max-height": "var(--radix-dropdown-menu-content-available-height)",
              ...style,
            } as React.CSSProperties
          }
          {...rest}
        >
          {body}
        </RadixDropdownMenu.SubContent>
      </RadixDropdownMenu.Portal>
    );
  }
);
