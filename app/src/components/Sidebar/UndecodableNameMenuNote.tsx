import { MenuLabel, MenuSeparator } from "@/components/ui";
import { undecodableNameExplanation } from "@/utils/undecodableName";

/** Props for {@link UndecodableNameMenuNote}. */
export interface UndecodableNameMenuNoteProps {
  /** Whether the menu's entry has a name that is not valid UTF-8. */
  undecodable: boolean;
  /** Whether the entry has a raw path, so some actions still work (#7824). */
  actionable?: boolean;
}

/**
 * The first line of a row menu whose entry has a name that is not valid
 * UTF-8 (#7735): it says once why the actions below are disabled, and which
 * still work when the entry has a raw path (#7824). Renders
 * nothing for any other entry.
 */
export function UndecodableNameMenuNote({
  undecodable,
  actionable = false,
}: UndecodableNameMenuNoteProps) {
  if (!undecodable) return null;
  return (
    <>
      <MenuLabel className="ui-menu__label--note" data-testid="undecodable-name-menu-note">
        {undecodableNameExplanation(actionable)}
      </MenuLabel>
      <MenuSeparator />
    </>
  );
}
