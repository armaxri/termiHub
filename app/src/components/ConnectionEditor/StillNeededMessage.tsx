import { Fragment } from "react";

import { tf } from "@/i18n/catalog";

import type { StillNeededField } from "./stillNeeded";

/** Props for {@link StillNeededMessage}. */
export interface StillNeededMessageProps {
  /** The fields still needed, in the order the footer names them. */
  fields: readonly StillNeededField[];
  /** Take the user to a field: scroll it into view and focus it. */
  onGoToField: (key: string) => void;
}

/** Stands in for the field list while the template is split around it. */
const SLOT = "\u0000";

/**
 * "Still needed: host, username" with each name a link to its field (#7912),
 * so a field below the fold of a small window is one click away. Reads the
 * same as the plain line (#6321).
 */
export function StillNeededMessage({ fields, onGoToField }: StillNeededMessageProps) {
  const [before, after = ""] = tf("server.editor.missing", { fields: SLOT }).split(SLOT);
  return (
    <>
      {before}
      {fields.map((field, i) => (
        <Fragment key={field.key}>
          {i > 0 && ", "}
          <button
            type="button"
            className="connection-editor__still-needed-link"
            onClick={() => onGoToField(field.key)}
            data-testid={`connection-editor-still-needed-${field.key}`}
          >
            {field.label}
          </button>
        </Fragment>
      ))}
      {after}
    </>
  );
}
