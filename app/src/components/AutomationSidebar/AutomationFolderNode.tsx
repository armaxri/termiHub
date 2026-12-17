import { EmptyFolderHint } from "@/components/Sidebar/EmptyFolderHint";
import { InlineFolderInput } from "@/components/Sidebar/InlineFolderInput";
import { AutomationFolderRow, type AutomationFolderRowProps } from "./AutomationFolderRow";
import type { AutomationTreeNode } from "./useAutomationTree";

/** Props of {@link AutomationFolderNode}. */
export interface AutomationFolderNodeProps extends Omit<
  AutomationFolderRowProps,
  "folder" | "depth" | "expanded" | "onNewSubfolder"
> {
  /** The folder's node in the flattened tree. */
  node: AutomationTreeNode;
  /** Where the new-folder input shows: a folder id, `null` = the top level, `undefined` = nowhere. */
  creatingIn: string | null | undefined;
  /** Show the new-folder input in `parentId`, or nowhere (`undefined`). */
  setCreatingIn: (parentId: string | null | undefined) => void;
  /** Create a folder named `name` in `parentId`. */
  onCreate: (name: string, parentId: string) => void;
}

/**
 * One folder of the Automations tree with what shows below it (#7907): the
 * row, the input for a new subfolder, and the empty-folder hint, as a
 * connection folder has them.
 */
export function AutomationFolderNode({
  node,
  creatingIn,
  setCreatingIn,
  onCreate,
  ...row
}: AutomationFolderNodeProps) {
  const folder = node.folder;
  if (!folder) return null;
  const creating = creatingIn === folder.id && node.isExpanded;
  const empty = node.isExpanded && !node.hasChildren && !row.filter;
  return (
    <div role="none" className="automation-sidebar__folder">
      <AutomationFolderRow
        {...row}
        folder={folder}
        depth={node.depth}
        expanded={node.isExpanded}
        onNewSubfolder={setCreatingIn}
      />
      {creating && (
        <InlineFolderInput
          depth={node.depth + 1}
          validate={(name) => row.rename.validateNew(folder.id, name)}
          onConfirm={(name) => {
            setCreatingIn(undefined);
            onCreate(name, folder.id);
          }}
          onCancel={() => setCreatingIn(undefined)}
        />
      )}
      {empty && !creating && (
        <EmptyFolderHint depth={node.depth + 1} folderId={folder.id} things="automations" />
      )}
    </div>
  );
}
