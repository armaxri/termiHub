import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";

/** Props for {@link QuickConnectError}. */
interface QuickConnectErrorProps {
  /** The id the quick-connect input names in `aria-describedby`. */
  id: string;
  /** Why the typed text cannot be connected to. */
  message: string;
}

/**
 * Why the quick-connect field refused its text (#9356), in the shared inline
 * field-message look. Recent renders it on the toolbar strip's own full-width
 * row under the field (#10255), so the field and the "…" keep their row.
 */
export function QuickConnectError({ id, message }: QuickConnectErrorProps) {
  return (
    <span className="ui-field__msg" id={id} role="alert" data-testid="quick-connect-error">
      <MEANING_ICONS.failure
        className={`ui-field__msg-icon ${MEANING_TONE_CLASS.failure}`}
        aria-hidden="true"
      />
      {message}
    </span>
  );
}
