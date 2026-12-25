import { readTextFile } from "@tauri-apps/plugin-fs";
import { open as openFileDialog } from "@/services/nativeDialog";
import { toast } from "@/components/ui";
import { readFailureTitle } from "@/components/Settings/importFileMessages";
import { errorMessage } from "@/utils/errorMessage";
import { frontendError } from "@/utils/frontendLog";
import { getBasename } from "@/utils/paths";

/**
 * Pick a termiHub connections JSON file and hand its text and file name to
 * `openPreview`; the name lets a pivot name the file (#8746).
 * Shared by Settings ▸ Import & migration and the import dialog's
 * "Choose another file…" (#8700). A file that cannot be read is reported in a
 * failure toast and the LogViewer; cancelling the picker does nothing.
 */
export async function chooseConnectionsFile(
  openPreview: (json: string, fileName: string) => void
): Promise<void> {
  let filePath: string | null = null;
  try {
    const picked = await openFileDialog({
      multiple: false,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (typeof picked !== "string") return;
    filePath = picked;
    openPreview(await readTextFile(filePath), getBasename(filePath));
  } catch (err) {
    frontendError("import_migration", `failed to read import file: ${errorMessage(err)}`);
    toast.failure({ title: readFailureTitle(filePath), reason: err });
  }
}
