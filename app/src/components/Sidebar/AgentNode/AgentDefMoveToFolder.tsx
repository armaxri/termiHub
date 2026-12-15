import { Folder, FolderInput } from "lucide-react";
import { type FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import { MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@/components/ui";
import { AgentDefinitionInfo } from "@/services/api";
import { ICON_SIZE } from "@/components/ui/iconSize";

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
  const currentFolderId = definition.folderId ?? null;
  const atRoot = currentFolderId === null;
  return (
    <MenuSub>
      <MenuSubTrigger disabled={disabled} data-testid="context-agent-def-move-folder">
        <FolderInput size={ICON_SIZE.sm} /> Move to folder
      </MenuSubTrigger>
      <MenuSubContent data-testid="context-agent-def-move-folder-submenu">
        <MenuItem
          disabled={atRoot}
          onSelect={() => onMoveToFolder(definition.id, null)}
          data-testid="context-agent-def-move-folder-root"
        >
          <Folder size={ICON_SIZE.sm} /> Top level
          {atRoot && <span className="ui-menu__hint">current</span>}
        </MenuItem>
        {folderTargets.length > 0 && <MenuSeparator />}
        {folderTargets.map((target) => {
          const isCurrent = currentFolderId === target.id;
          return (
            <MenuItem
              key={target.id}
              disabled={isCurrent}
              onSelect={() => onMoveToFolder(definition.id, target.id)}
              data-testid={`context-agent-def-move-folder-${target.id}`}
            >
              <Folder size={ICON_SIZE.sm} /> {target.label}
              {isCurrent && <span className="ui-menu__hint">current</span>}
            </MenuItem>
          );
        })}
      </MenuSubContent>
    </MenuSub>
  );
}
