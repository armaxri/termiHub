import type { ReactNode } from "react";
import { Checkbox } from "./Checkbox";
import { InlineStatus } from "./InlineStatus";
import "./ui.css";

/** Props for {@link PickList}. */
export interface PickListProps {
  /** The {@link PickRow}s. */
  children: ReactNode;
  /** Extra class for the list (e.g. a height cap). */
  className?: string;
  /** Test hook on the `<ul>`. */
  "data-testid"?: string;
}

/**
 * A list of {@link PickRow}s: "which of these should come back?" (#8439). Both
 * startup pick lists (reopen tabs, restored-off) render through it, so they
 * share one row look.
 */
export function PickList({ children, className, ...rest }: PickListProps) {
  return (
    <ul className={className ? `ui-pick-list ${className}` : "ui-pick-list"} {...rest}>
      {children}
    </ul>
  );
}

/** A status line under a {@link PickRow}'s name: an offline warning, a failure. */
export interface PickRowStatus {
  /** Tone and glyph: the shared {@link InlineStatus} kinds. */
  kind: "warning" | "error";
  /** What to say. */
  message: ReactNode;
  /** `alert` for a failure the user just caused; `status` (default) otherwise. */
  role?: "status" | "alert";
  /** Test hook on the status line. */
  testId?: string;
}

/** Props for {@link PickRow}. */
export interface PickRowProps {
  /** Id of the row's checkbox; the name is its `<label>`. */
  id: string;
  /** Whether the row is ticked. */
  checked: boolean;
  /** Called with the next value when the user ticks or unticks the row. */
  onCheckedChange: (checked: boolean) => void;
  /** The name (a `CutName` for one-line names, a `BreakableToken` for long ones). */
  name: ReactNode;
  /** What kind of thing it is ("SSH", "Tunnel"), at the end of the name line. */
  kind?: ReactNode;
  /** Pills between the name and the kind (e.g. "Keeps in background"). */
  badges?: ReactNode;
  /** Secondary lines under the name: what starts it, where it runs. */
  details?: ReactNode;
  /** A warning or failure, on its own line under the details, glyph included. */
  status?: PickRowStatus;
  /** More under the row's text (e.g. a "What it does" disclosure). */
  children?: ReactNode;
  /** Accessible name for the checkbox when the visible name is not enough. */
  checkboxLabel?: string;
  /** Test hook on the checkbox. */
  checkboxTestId?: string;
  /** Test hook on the `<li>`. */
  "data-testid"?: string;
}

/**
 * One row of a {@link PickList} (#8439): check box, name with its kind at the
 * end of the line, detail lines and a status line below the name. The one row
 * implementation for every "pick which come back" dialog — same look, same
 * implementation.
 */
export function PickRow({
  id,
  checked,
  onCheckedChange,
  name,
  kind,
  badges,
  details,
  status,
  children,
  checkboxLabel,
  checkboxTestId,
  ...rest
}: PickRowProps) {
  return (
    <li className="ui-pick-row" {...rest}>
      <span className="ui-pick-row__check">
        <Checkbox
          id={id}
          checked={checked}
          onCheckedChange={onCheckedChange}
          aria-label={checkboxLabel}
          data-testid={checkboxTestId}
        />
      </span>
      <div className="ui-pick-row__body">
        <div className="ui-pick-row__head">
          <label htmlFor={id} className="ui-pick-row__name">
            {name}
          </label>
          {badges}
          {kind != null && <span className="ui-pick-row__kind">{kind}</span>}
        </div>
        {details != null && <div className="ui-pick-row__details">{details}</div>}
        {children}
        {status && (
          <div className="ui-pick-row__status">
            <InlineStatus
              kind={status.kind}
              role={status.role}
              testId={status.testId}
              message={status.message}
            />
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * The primary label of a pick dialog (#8439): counted once something is ticked
 * ("Turn on 2 selected"), uncounted at zero ("Turn on selected") — a counted
 * button at zero reads as a broken label. The button is disabled at zero with
 * its reason beside it.
 */
export function pickActionLabel(verb: string, count: number): string {
  return count === 0 ? `${verb} selected` : `${verb} ${count} selected`;
}
