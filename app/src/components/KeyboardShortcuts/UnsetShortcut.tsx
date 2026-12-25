import { UNSET_SHORTCUT_TEXT } from "./unsetShortcutText";
import "./UnsetShortcut.css";

interface UnsetShortcutProps {
  /** Test hook for the text. */
  "data-testid"?: string;
}

/**
 * An action with no shortcut, as plain muted text and never a key cap (#6478,
 * #8538). The shortcuts overlay and Settings ▸ Keyboard both render this, so
 * the state has one word and one look everywhere.
 */
export function UnsetShortcut({ "data-testid": testId }: UnsetShortcutProps) {
  return (
    <span className="unset-shortcut" data-testid={testId}>
      {UNSET_SHORTCUT_TEXT}
    </span>
  );
}
