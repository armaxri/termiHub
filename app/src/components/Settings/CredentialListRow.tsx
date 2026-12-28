import { tf } from "@/i18n/catalog";
import type { ReactNode } from "react";
import { KeyRound } from "lucide-react";
import { Button, RowMenu, Tooltip } from "@/components/ui";
import type { FlatRovingItemProps } from "@/hooks/useFlatRovingNav";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
import "./CredentialVault.css";

/** A row name that opens something on click (its editor). */
export interface CredentialRowOpen {
  /** Opens what the row names. */
  onOpen: () => void;
  /** Accessible name of the click target, e.g. "Open Web". */
  label: string;
  /** Test hook for the click target. */
  testId: string;
}

/** Props of {@link CredentialListRow}. */
export interface CredentialListRowProps {
  /** The list's roving-focus props for this row (ref included), from `useFlatRovingNav`. */
  rowProps: FlatRovingItemProps<HTMLLIElement>;
  /** Test hook of the row; its menu's hooks derive from it. */
  testId: string;
  /** The row's name, shown cut and in its accessible name and menu label. */
  name: string;
  /** The line under the name (kind, usage, …). */
  meta: string;
  /** Tooltip of the meta line, if any. */
  metaTitle?: string;
  /** The row menu's items. */
  items: ReactNode;
  /**
   * The name is a click target that opens the row (#9758). It never takes a
   * Tab stop: Enter on the row does the same.
   */
  open?: CredentialRowOpen;
  /** A field shown in place of the name (an inline rename); the menu is off meanwhile. */
  editing?: ReactNode;
}

/**
 * One row of a Settings ▸ Passwords list (#9758): Shared credentials and Saved
 * connection passwords share it. A key icon, the name and a meta line, and the
 * shared row menu on right-click, its "…" button and Shift+F10. The row is a
 * roving `treeitem` of its list's `useFlatRovingNav`, so the list is one Tab
 * stop; the "…" button is pointer-only, as in the trees.
 */
export function CredentialListRow({
  rowProps,
  testId,
  name,
  meta,
  metaTitle,
  items,
  open,
  editing,
}: CredentialListRowProps) {
  const { ref, ...focusProps } = rowProps;
  const label = <CutName text={name} tooltip />;
  return (
    <RowMenu
      items={items}
      label={tf("rowMenu.more", { name })}
      disabled={editing !== undefined}
      buttonPointerOnly
      buttonTestId={`${testId}-menu`}
      contextTestId={`${testId}-context-menu`}
      dropdownTestId={`${testId}-dropdown`}
    >
      {(more) => (
        <li
          ref={ref}
          {...focusProps}
          className="shared-credentials__row"
          data-testid={testId}
          aria-label={metaTitle ? `${name}, ${meta}: ${metaTitle}` : `${name}, ${meta}`}
        >
          <KeyRound size={ICON_SIZE.sm} className="shared-credentials__icon" aria-hidden />
          <div className="shared-credentials__text">
            {editing ?? (
              <span className="shared-credentials__name">
                {open ? (
                  <Button
                    variant="link"
                    size="xs"
                    tabIndex={-1}
                    onClick={open.onOpen}
                    aria-label={open.label}
                    data-testid={open.testId}
                  >
                    {label}
                  </Button>
                ) : (
                  label
                )}
              </span>
            )}
            {metaTitle ? (
              // Hover only: the row is the list's one Tab stop (#9758), and its
              // accessible name carries the same list (#9786).
              <Tooltip content={metaTitle}>
                <span className="shared-credentials__meta">{meta}</span>
              </Tooltip>
            ) : (
              <span className="shared-credentials__meta">{meta}</span>
            )}
          </div>
          {editing === undefined && <div className="shared-credentials__row-actions">{more}</div>}
        </li>
      )}
    </RowMenu>
  );
}
