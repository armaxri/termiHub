import type { ReactNode } from "react";

interface Column {
  key: string;
  label: string;
}

interface DiagnosticResultsTableProps {
  columns: Column[];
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
}

/** Shared results table for diagnostic panels. */
export function DiagnosticResultsTable({
  columns,
  rows,
  footer,
  rowTestIdPrefix,
  cellTestIds = false,
  footerTestId,
}: DiagnosticResultsTableProps) {
  if (rows.length === 0 && !footer) return null;

  return (
    <div className="network-panel__table-wrapper">
      {rows.length > 0 && (
        <table className="network-panel__table">
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col.key}>{col.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} data-testid={rowTestIdPrefix ? `${rowTestIdPrefix}-${i}` : undefined}>
                {columns.map((col) => (
                  <td
                    key={col.key}
                    data-testid={
                      rowTestIdPrefix && cellTestIds
                        ? `${rowTestIdPrefix}-${i}-${col.key}`
                        : undefined
                    }
                  >
                    {row[col.key] ?? "—"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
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
