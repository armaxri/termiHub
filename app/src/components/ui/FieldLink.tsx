import type { ReactNode } from "react";

/** Props for {@link FieldLink}. */
export interface FieldLinkProps {
  /** Take the user to the field: open it, scroll it into view and focus it. */
  onGoToField: () => void;
  /** The link's `data-testid`. */
  testId: string;
  /** The link's words: the field's label, or "Go to <field>". */
  children: ReactNode;
}

/**
 * An inline link that takes the user to a form field: each name of the
 * "Still needed: host, username" line (#7912) and a failed Test's "Go to
 * <field>" (#9104). One look and one implementation for the one action, in
 * the line's own font, underlined in the link colour.
 */
export function FieldLink({ onGoToField, testId, children }: FieldLinkProps) {
  return (
    <button type="button" className="ui-field-link" onClick={onGoToField} data-testid={testId}>
      {children}
    </button>
  );
}
