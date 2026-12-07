import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { PuttyImportDialog } from "./PuttyImportDialog";

/**
 * App-level mount of the one-time PuTTY import (#6583). Opened through the
 * store (`setPuttyImportOpen`) from Settings → Import & migration, so the
 * dialog lives in one place, like the MobaXterm import.
 */
export function PuttyImportHost() {
  const open = useAppStore((s) => s.puttyImportOpen);
  const setOpen = useAppStore((s) => s.setPuttyImportOpen);
  const importConnectionTree = useAppStore((s) => s.importConnectionTree);
  const { folders, connections } = useProjectedConnections();

  return (
    <PuttyImportDialog
      open={open}
      onOpenChange={setOpen}
      folders={folders}
      existingConnections={connections}
      onImport={importConnectionTree}
    />
  );
}
