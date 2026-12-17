import { folderDeleteDetails } from "@/components/Sidebar/folderDeleteMessage";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { useAppStore } from "@/store/appStore";
import { hiddenAutomationFolders } from "@/store/hiddenWhileDeleting";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationFolder } from "@/types/generated/AutomationFolder";

/**
 * Delete an automation folder as a connection folder is deleted (#7907): the
 * shared confirm naming what moves up, the folder hidden at once, and the
 * delete stored only once its Undo has passed.
 */
export function useAutomationFolderDelete(
  folders: readonly AutomationFolder[],
  automations: readonly Automation[]
) {
  const deleteFolder = useAppStore((s) => s.deleteAutomationFolder);
  return useUndoableDelete<{ id: string }>({
    entity: "folder",
    describe: ({ id }) => ({
      name: folders.find((f) => f.id === id)?.name ?? "",
      details: [folderDeleteDetails(folders, automations, id, "automation")],
    }),
    removal: {
      hidden: hiddenAutomationFolders,
      id: ({ id }) => id,
      commit: ({ id }) => deleteFolder(id),
      toastTestId: "folder-delete-undo-toast",
    },
  });
}
