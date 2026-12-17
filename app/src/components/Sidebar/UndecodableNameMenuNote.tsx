import { MenuLabel, MenuSeparator } from "@/components/ui";
import { undecodableNameExplanation } from "@/utils/undecodableName";

/** Props for {@link UndecodableNameMenuNote}. */
export interface UndecodableNameMenuNoteProps {
  /** Whether the menu's entry has a name that is not valid UTF-8. */
  undecodable: boolean;
}

/**
 * The first line of a row menu whose entry has a name that is not valid
 * UTF-8 (#7735): it says once why the actions below are disabled. Renders
 * nothing for any other entry.
 */
export function UndecodableNameMenuNote({ undecodable }: UndecodableNameMenuNoteProps) {
  if (!undecodable) return null;
  return (
    <>
      <MenuLabel className="ui-menu__label--note" data-testid="undecodable-name-menu-note">
        {undecodableNameExplanation()}
      </MenuLabel>
      <MenuSeparator />
    </>
  );
}
