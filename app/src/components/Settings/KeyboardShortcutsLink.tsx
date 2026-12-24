import { Button } from "@/components/ui";
import { SettingsField } from "./SettingsField";

interface KeyboardShortcutsLinkProps {
  /** Open Settings ▸ Keyboard. */
  onOpen: () => void;
}

/**
 * The shortcut table's search result when the query only mentions it (#8451):
 * "reset" matches the table through "reset shortcuts", but its 40-odd rows are
 * not what was asked for. One row says what the table does and opens it; the
 * matching actions themselves are listed as shortcut results.
 */
export function KeyboardShortcutsLink({ onOpen }: KeyboardShortcutsLinkProps) {
  return (
    <div className="settings-panel__section" data-testid="settings-keyboard-shortcuts-link">
      <SettingsField
        label="Keyboard shortcuts"
        hint="Change, clear or reset the key for any action."
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={onOpen}
            data-testid="settings-open-keyboard-shortcuts"
          >
            Open keyboard shortcuts
          </Button>
        }
      />
    </div>
  );
}
