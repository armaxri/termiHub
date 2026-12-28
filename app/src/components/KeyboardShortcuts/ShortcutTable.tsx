import type { ReactNode } from "react";
import "./ShortcutTable.css";

/** Props of {@link ShortcutTable}. */
interface ShortcutTableProps {
  /** The column headers, left to right. An empty header gets `srLabel`. */
  columns: readonly { label: ReactNode; srLabel?: string }[];
  /** The surface's own class, for its column widths. */
  className?: string;
  /** {@link ShortcutGroup}s and any trailing `<tbody>`. */
  children: ReactNode;
  "data-testid"?: string;
}

/**
 * The one shortcut table (#9787): one header row, then one {@link ShortcutGroup}
 * per group. The shortcuts overlay and Settings ▸ Keyboard both draw it, so
 * their tables have the same structure and the same group headers.
 */
export function ShortcutTable({
  columns,
  className,
  children,
  "data-testid": testId,
}: ShortcutTableProps) {
  return (
    <table
      className={className ? `shortcut-table ${className}` : "shortcut-table"}
      data-testid={testId}
    >
      <thead>
        <tr>
          {columns.map((column, i) => (
            <th key={i} scope="col">
              {column.label}
              {column.srLabel && <span className="sr-only">{column.srLabel}</span>}
            </th>
          ))}
        </tr>
      </thead>
      {children}
    </table>
  );
}

/** Props of {@link ShortcutGroupHeader}. */
interface ShortcutGroupHeaderProps {
  /** The group's name ({@link SHORTCUT_CATEGORY_LABELS}). */
  label: string;
  /** A quiet note after the name, e.g. that the keys are fixed. */
  note?: string;
  /** How many columns the table has; the header spans them all. */
  colSpan: number;
  /** Test id of the header row. */
  rowTestId?: string;
  /** Test id of the header cell. */
  labelTestId?: string;
}

/**
 * A group's header row (#9787): a row header spanning the table, read by a
 * screen reader as the heading of the group's rows. The same in the overlay
 * and in Settings ▸ Keyboard.
 */
export function ShortcutGroupHeader({
  label,
  note,
  colSpan,
  rowTestId,
  labelTestId,
}: ShortcutGroupHeaderProps) {
  return (
    <tr className="shortcut-group__header" data-testid={rowTestId}>
      <th
        scope="rowgroup"
        colSpan={colSpan}
        className="ui-section-label shortcut-group__label"
        data-testid={labelTestId}
      >
        {label}
        {note && <span className="shortcut-group__note"> · {note}</span>}
      </th>
    </tr>
  );
}

/** Props of {@link ShortcutGroup}. */
interface ShortcutGroupProps extends ShortcutGroupHeaderProps {
  /** The group's rows. */
  children: ReactNode;
}

/** One group of a {@link ShortcutTable}: its own `<tbody>`, headed by its header row. */
export function ShortcutGroup({ children, ...header }: ShortcutGroupProps) {
  return (
    <tbody className="shortcut-group">
      <ShortcutGroupHeader {...header} />
      {children}
    </tbody>
  );
}
