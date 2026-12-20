import { Fragment } from "react";

import { stillNeededFrame, type StillNeededField } from "./stillNeeded";

/** Props for {@link StillNeededMessage}. */
export interface StillNeededMessageProps {
  /** What is still needed, in the order the line names it. */
  fields: readonly StillNeededField[];
  /** Take the user to a field: open it, scroll it into view and focus it. */
  onGoToField: (key: string) => void;
  /**
   * Each link's `data-testid` is this prefix and its field's key
   * (`connection-editor-still-needed-host`).
   */
  testIdPrefix: string;
  /**
   * Words said before the line: "Not saved. " once a click on Save was
   * blocked (#8298), so the line still names every field, with its link.
   */
  lead?: string;
}

/**
 * "Still needed: host, username" with each name a link to its field (#7912),
 * so a field below the fold of a small window is one click away. Reads the
 * same as the plain line (#6321), in every editor (#8080).
 */
export function StillNeededMessage({
  fields,
  onGoToField,
  testIdPrefix,
  lead,
}: StillNeededMessageProps) {
  const [before, after] = stillNeededFrame();
  return (
    <>
      {lead}
      {before}
      {fields.map((field, i) => (
        <Fragment key={field.key}>
          {i > 0 && ", "}
          <button
            type="button"
            className="ui-still-needed__link"
            onClick={() => onGoToField(field.key)}
            data-testid={`${testIdPrefix}${field.key}`}
          >
            {field.label}
          </button>
          {field.detail ? `: ${field.detail}` : null}
        </Fragment>
      ))}
      {after}
    </>
  );
}
