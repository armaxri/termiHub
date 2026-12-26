import React from "react";
import "./DetailsList.css";

/** Props for {@link DetailsList}. */
export interface DetailsListProps {
  /** The rows: {@link DetailsRow} elements. */
  children: React.ReactNode;
  /** Id, e.g. for a dialog's `aria-describedby`. */
  id?: string;
  /** Extra class(es) appended to `ui-details`. */
  className?: string;
  /** Test hook for the list. */
  "data-testid"?: string;
}

/**
 * The label / value details of a tab that stands in for a terminal: the
 * changed-connection prompt, the agent-error tab and the deleted-connection
 * tab (#8466, #9020). A description list in body text: each label sits left of
 * its left-aligned value, and values wrap at spaces (and at a token's joints,
 * with {@link BreakableToken}), never inside a word.
 */
export function DetailsList({
  children,
  id,
  className,
  "data-testid": testId,
}: DetailsListProps): React.ReactElement {
  return (
    <dl
      id={id}
      className={["ui-details", className ?? ""].filter(Boolean).join(" ")}
      data-testid={testId}
    >
      {children}
    </dl>
  );
}

/** Props for {@link DetailsRow}. */
export interface DetailsRowProps {
  /** The label, e.g. "Connection". */
  label: React.ReactNode;
  /** The value. */
  children: React.ReactNode;
  /** `error` colours the value as a failure (a reason). */
  tone?: "default" | "error";
  /** Extra class(es) for the value. */
  valueClassName?: string;
  /** Test hook for the value. */
  "data-testid"?: string;
}

/** One label / value row of a {@link DetailsList}. */
export function DetailsRow({
  label,
  children,
  tone = "default",
  valueClassName,
  "data-testid": testId,
}: DetailsRowProps): React.ReactElement {
  const valueClass = [tone === "error" ? "ui-details__value--error" : "", valueClassName ?? ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="ui-details__row">
      <dt>{label}</dt>
      <dd className={valueClass || undefined} data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}
