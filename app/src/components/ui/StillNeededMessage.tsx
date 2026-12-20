import { Fragment } from "react";

import {
  STILL_NEEDED_PART_SEPARATOR,
  stillNeededFrame,
  stillNeededParts,
  type StillNeededField,
} from "./stillNeeded";

/** Props for {@link StillNeededMessage}. */
export interface StillNeededMessageProps {
  /**
   * What is still needed, in the order the line names it. A field marked
   * `invalid` is named under "Fix:" after the empty ones (#8324).
   */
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
   * refused (#8298, #8327; see `useRefusedSave`), so the line still names
   * every field, with its link.
   */
  lead?: string;
}

/**
 * "Still needed: host, username · Fix: port" with each name a link to its
 * field (#7912, #8324), so a field below the fold of a small window is one
 * click away. Reads the same as the plain line (#6321), in every editor
 * (#8080).
 */
export function StillNeededMessage({
  fields,
  onGoToField,
  testIdPrefix,
  lead,
}: StillNeededMessageProps) {
  return (
    <>
      {lead}
      {stillNeededParts(fields).map((part, p) => {
        const [before, after] = stillNeededFrame(part.kind);
        return (
          <Fragment key={part.kind}>
            {p > 0 && STILL_NEEDED_PART_SEPARATOR}
            {before}
            {part.fields.map((field, i) => (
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
          </Fragment>
        );
      })}
    </>
  );
}
