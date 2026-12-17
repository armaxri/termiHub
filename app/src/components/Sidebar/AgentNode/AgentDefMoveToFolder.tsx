import { type FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import { AgentDefinitionInfo } from "@/services/api";
import { MoveToFolderSubmenu } from "../MoveToFolderSubmenu";

/**
 * Move to Folder submenu for an agent's saved connection: the keyboard / menu
 * alternative to dragging it onto another folder of the same agent (#4641).
 */
interface AgentDefMoveToFolderProps {
  definition: AgentDefinitionInfo;
  folderTargets: FolderMoveTarget[];
  onMoveToFolder: (defId: string, folderId: string | null) => void;
  /** The agent is reconnecting and refuses the move (#7346). */
  disabled?: boolean;
}

export function AgentDefMoveToFolder({
  definition,
  folderTargets,
  onMoveToFolder,
  disabled = false,
}: AgentDefMoveToFolderProps) {
  // The one "Move to folder ▸" of every foldered list (#7907).
  return (
    <MoveToFolderSubmenu
      currentFolderId={definition.folderId ?? null}
      targets={folderTargets}
      onMove={(folderId) => onMoveToFolder(definition.id, folderId)}
      disabled={disabled}
      testIdPrefix="context-agent-def-move-folder"
    />
  );
}
