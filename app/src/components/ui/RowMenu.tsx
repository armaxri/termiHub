import React from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "./Button";
import { ICON_SIZE } from "./iconSize";
import {
  ContextMenuContent,
  ContextMenuRoot,
  ContextMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from "./Menu";
import { Tooltip } from "./Tooltip";
import { t } from "@/i18n/catalog";

/**
 * Runs an item's action once its menu has closed (#7908). An action that opens
 * an inline field (Rename) must wait: started from `onSelect`, the field mounts
 * while the menu still holds focus, the menu then hands focus back to its
 * trigger, and the field ends on that blur (#5322).
 */
interface AfterClose {
  /** Run `action` once the menu has closed, instead of the menu's focus return. */
  defer: (action: () => void) => void;
  /** The menu content's `onCloseAutoFocus`. */
  onCloseAutoFocus: (event: Event) => void;
}

const AfterCloseContext = React.createContext<AfterClose | null>(null);

function useAfterClose(): AfterClose {
  const pending = React.useRef<(() => void) | null>(null);
  return React.useMemo(
    () => ({
      defer: (action) => {
        pending.current = action;
      },
      onCloseAutoFocus: (event) => {
        const action = pending.current;
        if (!action) return;
        pending.current = null;
        event.preventDefault();
        action();
      },
    }),
    []
  );
}

/** The row a {@link RowMenu} belongs to: its right-click trigger. */
const RowMenuOpenerContext = React.createContext<React.RefObject<HTMLElement | null> | null>(null);

/**
 * The row the menu showing this item belongs to (#10020): the element a
 * {@link RowMenu} wraps (the row, or its wrapper around the row button), for
 * an item that keeps focus on the row's list after it moves the row. `null`
 * outside a row menu or once the row is gone.
 */
export function useRowMenuOpener(): () => HTMLElement | null {
  const ref = React.useContext(RowMenuOpenerContext);
  return React.useCallback(() => ref?.current ?? null, [ref]);
}

/**
 * Gives a menu that is not a {@link RowMenu} (a tab's, a tab group's, the
 * terminal's) the same deferred Rename (#7929): wrap the menu in
 * `<MenuAfterCloseContext.Provider value={afterClose}>` and pass
 * `afterClose.onCloseAutoFocus` to its content.
 */
export const useMenuAfterClose = useAfterClose;
export const MenuAfterCloseContext = AfterCloseContext;

/**
 * Wrap a menu item's action that opens an inline field: inside a
 * {@link RowMenu} it runs once the menu has closed, elsewhere at once.
 */
export function useRunAfterMenuClose(): (action: () => void) => void {
  const afterClose = React.useContext(AfterCloseContext);
  return React.useCallback(
    (action: () => void) => (afterClose ? afterClose.defer(action) : action()),
    [afterClose]
  );
}

/**
 * A row's one item list (#7908): the items themselves, or a function that
 * builds them for the menu showing them. Use the function only where a test
 * harness tells the two menus' items apart by test id; the items must be the
 * same.
 */
export type RowMenuItems = React.ReactNode | ((menu: "context" | "dropdown") => React.ReactNode);

function itemsFor(items: RowMenuItems, menu: "context" | "dropdown"): React.ReactNode {
  return typeof items === "function" ? items(menu) : items;
}

/**
 * A menu is portaled out of the list, but its key events reach the row and the
 * list through the React tree: Enter on "Delete…" must not also open the row.
 */
function stopAtMenu(event: React.KeyboardEvent): void {
  event.stopPropagation();
}

/** Props of {@link RowMenuButton}. */
export interface RowMenuButtonProps {
  /** The menu's items: the same list the row's right-click menu shows. */
  items: RowMenuItems;
  /** Accessible name, e.g. "More actions for web-01". */
  label: string;
  /** Test hook for the button. */
  testId?: string;
  /** Test hook for the open menu's surface. */
  contentTestId?: string;
  /** The button's size: the size of the row's other buttons. */
  size?: "xs" | "sm";
  /** Extra class for the button (a hover-reveal). */
  className?: string;
  /**
   * Keep the button out of the Tab order and the accessibility tree: for a
   * row inside a listbox, which may only own options (#4559). Its keyboard
   * path is Shift+F10 / the Menu key on the row.
   */
  pointerOnly?: boolean;
  /**
   * Runs first when the menu closes and gives focus back (a list that puts
   * focus somewhere else after an item, the connection tree's Paste).
   */
  onCloseAutoFocus?: (event: Event) => void;
  /**
   * Portal target of the menu and its submenus; defaults to `document.body`.
   * A row inside a dialog passes `useModalPortalContainer()` (#9353): the
   * dialog blocks pointer events and focus outside itself, so a body-portaled
   * menu would be unclickable and lose focus to the dialog.
   */
  container?: HTMLElement | null;
}

/** The menu's close handler: the list's own first, then a deferred item action. */
function composeCloseAutoFocus(
  own: ((event: Event) => void) | undefined,
  afterClose: AfterClose | null
): ((event: Event) => void) | undefined {
  if (!own) return afterClose?.onCloseAutoFocus;
  return (event) => {
    own(event);
    afterClose?.onCloseAutoFocus(event);
  };
}

/**
 * A row's "…" button: opens the row's menu as a dropdown (#7908). Use it
 * through {@link RowMenu}, which also gives the row the same menu on
 * right-click and Shift+F10, so the two can never show different items.
 */
export function RowMenuButton({
  items,
  label,
  testId,
  contentTestId,
  size = "sm",
  className,
  pointerOnly = false,
  onCloseAutoFocus,
  container,
}: RowMenuButtonProps) {
  const afterClose = React.useContext(AfterCloseContext);
  return (
    <DropdownMenuRoot>
      <Tooltip content={t("rowMenu.moreTooltip")} side="top">
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size={size}
            iconOnly
            aria-label={label}
            className={className}
            aria-hidden={pointerOnly || undefined}
            tabIndex={pointerOnly ? -1 : undefined}
            data-testid={testId}
            data-row-menu-button=""
            icon={<MoreHorizontal size={ICON_SIZE.xs} />}
            // A click on the button is not a click on the row (select, open).
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          />
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent
        container={container}
        align="end"
        sideOffset={4}
        data-testid={contentTestId}
        onCloseAutoFocus={composeCloseAutoFocus(onCloseAutoFocus, afterClose)}
        onKeyDown={stopAtMenu}
      >
        {itemsFor(items, "dropdown")}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

/** Props of {@link RowMenu}. */
export interface RowMenuProps {
  /**
   * The one item list of the row (#7908), built from the menu parts and the
   * shared row-menu items (`EditMenuItem`, `RenameMenuItem`, …). Both the
   * right-click menu and the "…" button show exactly these items.
   */
  items: RowMenuItems;
  /** Accessible name of the "…" button, e.g. `tf("rowMenu.more", { name })`. */
  label: string;
  /** Test hook for the "…" button. */
  buttonTestId?: string;
  /** Test hook for the right-click menu's surface. */
  contextTestId?: string;
  /** Accessible name of the right-click menu's surface. */
  contextLabel?: string;
  /** Test hook for the "…" menu's surface. */
  dropdownTestId?: string;
  /** The "…" button's size: the size of the row's other buttons. */
  buttonSize?: "xs" | "sm";
  /** Extra class for the "…" button (a hover-reveal). */
  buttonClassName?: string;
  /** Keep the "…" button out of the Tab order and the a11y tree (a listbox row). */
  buttonPointerOnly?: boolean;
  /** Leave the row without a right-click menu (it is being renamed). */
  disabled?: boolean;
  /** Runs first when either menu closes; see {@link RowMenuButtonProps.onCloseAutoFocus}. */
  onCloseAutoFocus?: (event: Event) => void;
  /** Portal target of both menus; see {@link RowMenuButtonProps.container}. */
  container?: HTMLElement | null;
  /**
   * Renders the row. It receives the "…" button to place among the row's
   * actions, and must return one element that forwards its ref and props (a
   * a `TreeRow`): it becomes the right-click trigger, and
   * Shift+F10 or the Menu key on it opens the same menu.
   */
  children: (moreButton: React.ReactElement) => React.ReactElement;
}

/**
 * The one row menu of every saved-item list (#7908): one item list feeds the
 * right-click menu, the row's "…" button and Shift+F10 / the Menu key (which
 * open the right-click menu, see `handleTreeRowActionKey`).
 *
 * ```tsx
 * <RowMenu items={menu} label={tf("rowMenu.more", { name })}>
 *   {(more) => <div …>{row}{more}</div>}
 * </RowMenu>
 * ```
 */
export function RowMenu({
  items,
  label,
  buttonTestId,
  contextTestId,
  contextLabel,
  dropdownTestId,
  buttonSize,
  buttonClassName,
  buttonPointerOnly,
  disabled = false,
  onCloseAutoFocus,
  container,
  children,
}: RowMenuProps) {
  const afterClose = useAfterClose();
  const opener = React.useRef<HTMLElement | null>(null);
  const more = (
    <RowMenuButton
      items={items}
      label={label}
      testId={buttonTestId}
      contentTestId={dropdownTestId}
      size={buttonSize}
      className={buttonClassName}
      pointerOnly={buttonPointerOnly}
      onCloseAutoFocus={onCloseAutoFocus}
      container={container}
    />
  );
  return (
    <AfterCloseContext.Provider value={afterClose}>
      <RowMenuOpenerContext.Provider value={opener}>
        <ContextMenuRoot>
          <ContextMenuTrigger ref={opener} asChild disabled={disabled}>
            {children(more)}
          </ContextMenuTrigger>
          <ContextMenuContent
            container={container}
            data-testid={contextTestId}
            aria-label={contextLabel}
            onCloseAutoFocus={composeCloseAutoFocus(onCloseAutoFocus, afterClose)}
            onKeyDown={stopAtMenu}
          >
            {itemsFor(items, "context")}
          </ContextMenuContent>
        </ContextMenuRoot>
      </RowMenuOpenerContext.Provider>
    </AfterCloseContext.Provider>
  );
}
