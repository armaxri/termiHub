import type { ReactNode } from "react";

/** Props for {@link BuildInfoRow}. */
export interface BuildInfoRowProps {
  /** The row's label, in the block's one label column. */
  label: ReactNode;
  /**
   * The value is an identifier (a version, commit hash or branch): it shows in
   * monospace. Words (a status, a date, a license, an OS name) stay in the
   * text font (#8454).
   */
  identifier?: boolean;
  /** Test id of the value cell, where the tests read the cell itself. */
  valueTestId?: string;
  /** Tooltip of the value cell. */
  title?: string;
  /** The value; it carries its own test id where the tests read it. */
  children: ReactNode;
}

/**
 * One label/value row of a {@link BuildInfoBlock}: the block's own build facts
 * and extra rows such as License or Latest version (#8409) all render through
 * it, so the value column has one rule for its font (#8454). It shares the
 * block's grid, so its value lines up with the rows above it. Copy build info
 * never includes extra rows.
 */
export function BuildInfoRow({
  label,
  identifier = false,
  valueTestId,
  title,
  children,
}: BuildInfoRowProps) {
  return (
    <div className="build-info__row">
      <dt className="build-info__label">{label}</dt>
      <dd
        className={identifier ? "build-info__value build-info__id" : "build-info__value"}
        data-testid={valueTestId}
        title={title}
      >
        {children}
      </dd>
    </div>
  );
}
