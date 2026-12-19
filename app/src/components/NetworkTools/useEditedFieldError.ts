import { useCallback, useState } from "react";

/** A field's error, shown only once the user has edited the field. */
export interface EditedFieldError {
  /** The error to show: `null` until the field is edited. */
  shown: string | null;
  /** Mark the field as edited; call it from the field's change handler. */
  markEdited: () => void;
}

/**
 * Gate a required field's inline error on the user's own edit (#8113).
 *
 * A tool tab that opens or is restored with an empty field is not the user's
 * mistake, so it shows no error; Start stays disabled by the raw `error`. Once
 * the user edits the field, its error shows as usual.
 */
export function useEditedFieldError(error: string | null): EditedFieldError {
  const [edited, setEdited] = useState(false);
  const markEdited = useCallback(() => setEdited(true), []);
  return { shown: edited ? error : null, markEdited };
}
