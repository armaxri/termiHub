import type React from "react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import "./ui.css";

/** Props for {@link FieldErrorMessage}. */
export interface FieldErrorMessageProps {
  /** The id the control's `aria-describedby` names. */
  id?: string;
  "data-testid"?: string;
  children: React.ReactNode;
}

/**
 * A field's inline error line: the failure icon and the message, announced as
 * an alert. {@link Field} renders it for its `error`; a control that owns its
 * own error (the detected-target picker, #10268) renders the same line.
 */
export function FieldErrorMessage({
  id,
  "data-testid": testId,
  children,
}: FieldErrorMessageProps): React.ReactElement {
  return (
    <span className="ui-field__msg" id={id} role="alert" data-testid={testId}>
      <MEANING_ICONS.failure
        className={`ui-field__msg-icon ${MEANING_TONE_CLASS.failure}`}
        aria-hidden="true"
      />
      {/* One flex item, so a message mixing text and code wraps as prose. */}
      <span>{children}</span>
    </span>
  );
}
