import type React from "react";
import { InlineRenameInput, RowMenu, type InlineRenameInputProps } from "@/components/ui";
import type { RowMenuItems } from "@/components/ui/RowMenu";
import { ROW_ACTION_BUTTON_SIZE, rowActionsClassName } from "@/components/ui/rowState";
import { tf } from "@/i18n/catalog";

/** Props of {@link TreeRowMenu}. */
export interface TreeRowMenuProps {
  /** The row's one item list: right-click, "…" and Shift+F10 show these. */
  items: RowMenuItems;
  /** The row's name, for the "…" button's accessible name. */
  name: string;
  /** Test hook of the "…" button. */
  buttonTestId: string;
  /** Test hook of the open "…" menu. */
  menuTestId?: string;
  /** Runs first when the menu closes (the connection tree's clipboard focus). */
  onCloseAutoFocus?: (event: Event) => void;
  /** Leave the row without its menu (it is being renamed). */
  disabled?: boolean;
  /** Accessible name of the right-click menu's surface. */
  contextLabel?: string;
  /**
   * Renders the row wrapper ({@link treeItemRowClassName}) with the row
   * button and, last among its inline actions, the "…" button it receives.
   */
  children: (moreButton: React.ReactElement) => React.ReactElement;
}

/**
 * The row menu of the connection and agent trees, Favorites (#7966) and the
 * Automations folders (#8022): the shared {@link RowMenu} with the tree's
 * "…" button, which lies over the row's end with its other inline actions
 * and, like them, stays out of the Tab order (a tree only owns tree items):
 * Shift+F10 opens the same menu.
 */
export function TreeRowMenu({
  items,
  name,
  buttonTestId,
  menuTestId,
  onCloseAutoFocus,
  disabled,
  contextLabel,
  children,
}: TreeRowMenuProps) {
  return (
    <RowMenu
      items={items}
      label={tf("rowMenu.more", { name })}
      buttonTestId={buttonTestId}
      dropdownTestId={menuTestId}
      buttonSize={ROW_ACTION_BUTTON_SIZE}
      buttonClassName={`connection-tree__more ${rowActionsClassName()}`}
      buttonPointerOnly
      onCloseAutoFocus={onCloseAutoFocus}
      disabled={disabled}
      contextLabel={contextLabel}
    >
      {children}
    </RowMenu>
  );
}

/** Props of {@link TreeItemRenameRow}. */
export interface TreeItemRenameRowProps {
  /** The row's left padding: the same as its row button's. */
  indentPx: number;
  /** The row's icon, kept beside the field. */
  icon: React.ReactNode;
  /** The shared inline rename field's props (`useInlineRename().fieldFor`). */
  rename: InlineRenameInputProps;
  /** Test hook of the row. */
  testId?: string;
}

/**
 * A tree item row while it is renamed in place (#7966): its icon and the
 * shared {@link InlineRenameInput} at the row's indent. A row button cannot
 * hold a text field, so the field takes the button's place until it ends.
 */
export function TreeItemRenameRow({ indentPx, icon, rename, testId }: TreeItemRenameRowProps) {
  return (
    <div
      className="connection-tree__item connection-tree__item--editing"
      style={{ paddingLeft: indentPx }}
      data-testid={testId}
    >
      {icon}
      <InlineRenameInput {...rename} />
    </div>
  );
}
