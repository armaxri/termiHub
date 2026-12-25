import type { ReactNode } from "react";

import { StillNeededMessage } from "./StillNeededMessage";
import type { StillNeededField } from "./stillNeeded";

/** Each "Still needed" link in the unsaved-changes dialog: this prefix and the field's key. */
const UNSAVED_STILL_NEEDED_TEST_ID_PREFIX = "unsaved-changes-still-needed-";

/**
 * The `saveBlocked` reason an editor hands `UnsavedChangesDialog` (#8886,
 * #8893): its own "Still needed" line, through the same renderer as its
 * footer, with a link per field. `undefined` when nothing is needed, so a
 * saveable form shows no blocker.
 */
export function unsavedSaveBlocked(
  fields: readonly StillNeededField[],
  onGoToField: (key: string) => void
): ReactNode {
  if (fields.length === 0) return undefined;
  return (
    <StillNeededMessage
      fields={fields}
      onGoToField={onGoToField}
      testIdPrefix={UNSAVED_STILL_NEEDED_TEST_ID_PREFIX}
    />
  );
}

/**
 * Leave the unsaved-changes dialog, then `then` (refuse the save, go to a
 * field) once it has closed (#8893): while it is open its focus trap keeps
 * focus inside, and the field and the refused-save line sit behind its scrim.
 */
export function leaveUnsavedDialog(stopAsking: () => void, then: () => void): void {
  stopAsking();
  requestAnimationFrame(then);
}
