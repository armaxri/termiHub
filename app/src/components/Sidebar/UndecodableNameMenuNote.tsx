import { MenuLabel, MenuSeparator } from "@/components/ui";
import type { FileEntry } from "@/types/connection";
import {
  isRawAddressed,
  isUndecodableEntry,
  undecodableNameExplanation,
} from "@/utils/undecodableName";

/** Props for {@link UndecodableNameMenuNote}. */
export interface UndecodableNameMenuNoteProps {
  /** The menu's entry. */
  entry: Pick<FileEntry, "undecodableName" | "rawPath" | "path">;
}

/**
 * The first line of a row menu whose entry has a name that is not valid
 * UTF-8 (#7735), or sits in a folder of such a name (#7842): it says once
 * why some actions below are disabled. Renders nothing for any other entry.
 */
export function UndecodableNameMenuNote({ entry }: UndecodableNameMenuNoteProps) {
  if (!isUndecodableEntry(entry) && !isRawAddressed(entry)) return null;
  return (
    <>
      <MenuLabel className="ui-menu__label--note" data-testid="undecodable-name-menu-note">
        {undecodableNameExplanation(entry)}
      </MenuLabel>
      <MenuSeparator />
    </>
  );
}
