import React from "react";
import "./DetailsList.css";

/** Props for {@link DetailsList}. */
export interface DetailsListProps {
  /** The rows: {@link DetailsRow} elements (or a full-width fact such as a `FingerprintFact`). */
  children: React.ReactNode;
  /** Id, e.g. for a dialog's `aria-describedby`. */
  id?: string;
  /** Extra class(es) appended to `ui-details`. */
  className?: string;
  /**
   * `compact` sets the list in small text with tighter rows, for a popover or
   * a sidebar's disclosed details. `default` is body text, for a dialog or tab.
   */
  density?: "default" | "compact";
  /** Test hook for the list. */
  "data-testid"?: string;
}

/**
 * The one label / value fact list of the app (#9020, #9678): the sudo save
 * prompt, the known_hosts replace confirm, the terminal link confirm, a network
 * run's details, an automation run's facts, the build info, the status bar's
 * SSH details and the placeholder tabs all draw their facts through it, so a
 * "Host / User / File" list looks the same everywhere.
 *
 * A description list: each label sits left of its left-aligned value, and the
 * labels share one column, so the values line up. A value is never cut: it
 * wraps at spaces (and at a token's joints, with {@link BreakableToken}), and a
 * single token wider than the line breaks rather than leaving the list. A
 * full-width child that is not a {@link DetailsRow} (a `FingerprintFact`) spans
 * both columns.
 */
export function DetailsList({
  children,
  id,
  className,
  density = "default",
  "data-testid": testId,
}: DetailsListProps): React.ReactElement {
  return (
    <dl
      id={id}
      className={["ui-details", density === "compact" ? "ui-details--compact" : "", className ?? ""]
        .filter(Boolean)
        .join(" ")}
      data-testid={testId}
    >
      {children}
    </dl>
  );
}

/** Attributes for a {@link DetailsRow}'s row element, e.g. a `data-*` hook. */
export type DetailsRowElementProps = React.HTMLAttributes<HTMLDivElement> & {
  [dataAttribute: `data-${string}`]: string | undefined;
};

/** Props for {@link DetailsRow}. */
export interface DetailsRowProps {
  /** The label, e.g. "Connection". */
  label: React.ReactNode;
  /** The value. */
  children: React.ReactNode;
  /** `error` colours the value as a failure (a reason). */
  tone?: "default" | "error";
  /**
   * The value is an identifier (a path, host, version, commit or URL): it
   * shows in monospace. Words (a status, a date, a sentence) stay in the text
   * font.
   */
  mono?: boolean;
  /** Extra class(es) for the value. */
  valueClassName?: string;
  /** Native tooltip of the value. */
  valueTitle?: string;
  /** Extra class(es) for the row. */
  rowClassName?: string;
  /** Extra attributes for the row, e.g. `{ "data-param": "host" }`. */
  rowProps?: DetailsRowElementProps;
  /**
   * Wraps the value's `<dd>`, e.g. in a tooltip trigger that needs the cell
   * itself as its one child.
   */
  wrapValue?: (value: React.ReactElement) => React.ReactElement;
  /** Test hook for the value. */
  "data-testid"?: string;
}

/** One label / value row of a {@link DetailsList}. */
export function DetailsRow({
  label,
  children,
  tone = "default",
  mono = false,
  valueClassName,
  valueTitle,
  rowClassName,
  rowProps,
  wrapValue,
  "data-testid": testId,
}: DetailsRowProps): React.ReactElement {
  const valueClass = [
    tone === "error" ? "ui-details__value--error" : "",
    mono ? "ui-details__value--mono" : "",
    valueClassName ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  const value = (
    <dd className={valueClass || undefined} title={valueTitle} data-testid={testId}>
      {children}
    </dd>
  );
  return (
    <div
      {...rowProps}
      className={["ui-details__row", rowClassName ?? ""].filter(Boolean).join(" ")}
    >
      <dt>{label}</dt>
      {wrapValue ? wrapValue(value) : value}
    </div>
  );
}
