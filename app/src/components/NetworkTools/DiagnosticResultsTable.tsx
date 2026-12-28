import { useState, type MouseEvent, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";

import { Button, ContextMenuRoot, ContextMenuTrigger } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { ResultRowAction } from "@/utils/networkToolActions";
import type { RowCopy } from "./copyResults";
import { ResultRowMenu } from "./ResultRowMenu";

export interface ResultColumn {
  key: string;
  label: string;
  /**
   * How the column's cells fit the pane (#9811): `"wrap"` breaks a long value
   * (an IPv6 address, a TXT token) anywhere instead of widening the table past
   * the pane; `"nowrap"` keeps a short value (TTL, RTT, port, state) on one
   * line. Unset keeps the browser's default.
   */
  fit?: "wrap" | "nowrap";
}

/** The cell class for a column's {@link ResultColumn.fit}. */
const fitClass = (col: ResultColumn) => (col.fit ? `network-panel__cell--${col.fit}` : undefined);

interface DiagnosticResultsTableProps {
  columns: ResultColumn[];
  /**
   * One record per row, keyed by column. A cell may be a rendered node, e.g.
   * a port state with its tone and icon (#6834); nullish renders as "—".
   */
  rows: Record<string, ReactNode>[];
  footer?: string | null;
  /**
   * When set, each result row is tagged `data-testid="${rowTestIdPrefix}-${index}"`
   * so the live E2E suite can address individual rows (e.g. `port-scanner-result`,
   * `dns-result`). Omit to render rows without test-ids.
   */
  rowTestIdPrefix?: string;
  /**
   * With `rowTestIdPrefix`, also tag each cell
   * `${rowTestIdPrefix}-${index}-${column.key}` so the live suite can read one
   * value (e.g. a traceroute hop's `rtt2`, #4964). Opt-in: suites that count
   * rows by the `${rowTestIdPrefix}-` prefix would otherwise count cells too.
   */
  cellTestIds?: boolean;
  /** When set, the footer is tagged with this `data-testid` (e.g. `port-scanner-footer`). */
  footerTestId?: string;
  /**
   * The actions of row `index` (#6833): ping a found host, scan a port again,
   * open an SSH connection. Rows with actions open them on right-click and
   * from a trailing "More actions" button. Needs `rowTestIdPrefix`; the
   * button is `row-actions-${rowTestIdPrefix}-${index}`, outside the row
   * prefix so suites counting rows by it are unaffected.
   */
  rowActions?: (index: number) => ResultRowAction[];
  /**
   * The copy entries of row `index` (#7087): Copy address / Copy value and
   * Copy row. They open the same menu as `rowActions`, above the actions.
   */
  rowCopies?: (index: number) => RowCopy[];
  /** What row `index` is about, for its actions button's name (e.g. its host). */
  rowLabel?: (index: number) => string;
}

/**
 * Open the table's one context menu from a row's actions button, as a
 * right-click there would: below the button, for that row.
 */
function openRowMenu(event: MouseEvent<HTMLButtonElement>): void {
  const rect = event.currentTarget.getBoundingClientRect();
  event.currentTarget.dispatchEvent(
    new globalThis.MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: rect.left,
      clientY: rect.bottom,
    })
  );
}

/** Shared results table for diagnostic panels. */
export function DiagnosticResultsTable({
  columns,
  rows,
  footer,
  rowTestIdPrefix,
  cellTestIds = false,
  footerTestId,
  rowActions,
  rowCopies,
  rowLabel,
}: DiagnosticResultsTableProps) {
  // One context menu for the whole table, opened for the row last asked:
  // a menu per row would cost a large scan thousands of menu roots.
  const [menuRow, setMenuRow] = useState<number | null>(null);
  if (rows.length === 0 && !footer) return null;
  const withActions =
    (rowActions !== undefined || rowCopies !== undefined) && rowTestIdPrefix !== undefined;
  const menuActions = withActions && menuRow !== null ? (rowActions?.(menuRow) ?? []) : [];
  const menuCopies = withActions && menuRow !== null ? (rowCopies?.(menuRow) ?? []) : [];

  return (
    <div className="network-panel__table-wrapper">
      {rows.length > 0 && (
        <table className="network-panel__table">
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col.key} className={fitClass(col)}>
                  {col.label}
                </th>
              ))}
              {withActions && (
                <th className="network-panel__row-actions">
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <ContextMenuRoot onOpenChange={(open) => !open && setMenuRow(null)}>
            <ContextMenuTrigger asChild disabled={!withActions}>
              <tbody>
                {rows.map((row, i) => {
                  // Only whether the row has a menu matters here; the copies'
                  // text is built when the menu opens.
                  const hasMenu =
                    withActions && (rowCopies !== undefined || (rowActions?.(i).length ?? 0) > 0);
                  return (
                    <tr
                      key={i}
                      data-testid={rowTestIdPrefix ? `${rowTestIdPrefix}-${i}` : undefined}
                      onContextMenu={
                        withActions
                          ? (event) => {
                              // A row without actions shows no menu at all.
                              if (!hasMenu) event.preventDefault();
                              setMenuRow(i);
                            }
                          : undefined
                      }
                    >
                      {columns.map((col) => (
                        <td
                          key={col.key}
                          className={fitClass(col)}
                          data-testid={
                            rowTestIdPrefix && cellTestIds
                              ? `${rowTestIdPrefix}-${i}-${col.key}`
                              : undefined
                          }
                        >
                          {row[col.key] ?? "—"}
                        </td>
                      ))}
                      {withActions && (
                        <td className="network-panel__row-actions">
                          {hasMenu && (
                            <Button
                              variant="ghost"
                              size="sm"
                              iconOnly
                              icon={<Ellipsis size={ICON_SIZE.sm} />}
                              aria-label={`Actions for ${rowLabel?.(i) ?? `row ${i + 1}`}`}
                              aria-haspopup="menu"
                              onClick={openRowMenu}
                              data-testid={`row-actions-${rowTestIdPrefix}-${i}`}
                            />
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </ContextMenuTrigger>
            {withActions && (
              <ResultRowMenu
                actions={menuActions}
                copies={menuCopies}
                testIdPrefix={rowTestIdPrefix}
              />
            )}
          </ContextMenuRoot>
        </table>
      )}
      {footer && (
        <div className="network-panel__table-footer" data-testid={footerTestId}>
          {footer}
        </div>
      )}
    </div>
  );
}
