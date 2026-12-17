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

/** Props of {@link RowMenuButton}. */
export interface RowMenuButtonProps {
  /** The menu's items: the same element the row's right-click menu shows. */
  items: React.ReactNode;
  /** Accessible name, e.g. "More actions for web-01". */
  label: string;
  /** Test hook for the button. */
  testId?: string;
  /** Test hook for the open menu's surface. */
  contentTestId?: string;
}

/**
 * A row's "…" button: opens the row's menu as a dropdown (#7908). Use it
 * through {@link RowMenu}, which also gives the row the same menu on
 * right-click and Shift+F10, so the two can never show different items.
 */
export function RowMenuButton({ items, label, testId, contentTestId }: RowMenuButtonProps) {
  const afterClose = React.useContext(AfterCloseContext);
  return (
    <DropdownMenuRoot>
      <Tooltip content={t("rowMenu.moreTooltip")} side="top">
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            aria-label={label}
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
        align="end"
        sideOffset={4}
        data-testid={contentTestId}
        onCloseAutoFocus={afterClose?.onCloseAutoFocus}
      >
        {items}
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
  items: React.ReactNode;
  /** Accessible name of the "…" button, e.g. `tf("rowMenu.more", { name })`. */
  label: string;
  /** Test hook for the "…" button. */
  buttonTestId?: string;
  /** Test hook for the right-click menu's surface. */
  contextTestId?: string;
  /** Test hook for the "…" menu's surface. */
  dropdownTestId?: string;
  /** Leave the row without a right-click menu (it is being renamed). */
  disabled?: boolean;
  /**
   * Renders the row. It receives the "…" button to place among the row's
   * actions, and must return one element that forwards its ref and props (a
   * `SidebarListItem`, a `TreeRow`): it becomes the right-click trigger, and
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
 *   {(more) => <SidebarListItem … actions={<>{edit}{more}</>} />}
 * </RowMenu>
 * ```
 */
export function RowMenu({
  items,
  label,
  buttonTestId,
  contextTestId,
  dropdownTestId,
  disabled = false,
  children,
}: RowMenuProps) {
  const afterClose = useAfterClose();
  const more = (
    <RowMenuButton
      items={items}
      label={label}
      testId={buttonTestId}
      contentTestId={dropdownTestId}
    />
  );
  return (
    <AfterCloseContext.Provider value={afterClose}>
      <ContextMenuRoot>
        <ContextMenuTrigger asChild disabled={disabled}>
          {children(more)}
        </ContextMenuTrigger>
        <ContextMenuContent
          data-testid={contextTestId}
          onCloseAutoFocus={afterClose.onCloseAutoFocus}
        >
          {items}
        </ContextMenuContent>
      </ContextMenuRoot>
    </AfterCloseContext.Provider>
  );
}
