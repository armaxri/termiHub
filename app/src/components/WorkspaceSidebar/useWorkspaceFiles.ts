import { useCallback } from "react";
import { toast } from "@/components/ui";
import { exportWorkspaces } from "@/services/workspaceApi";
import { useJsonFileExport } from "@/hooks/useJsonFile";
import { countOf } from "@/utils/joinWords";
import { useWorkspaceImport, type WorkspaceImport } from "./useWorkspaceImport";

export { reviewHeldImports } from "./useWorkspaceImport";

/** The workspace file flows of {@link useWorkspaceFiles}. */
export interface WorkspaceFiles extends WorkspaceImport {
  /**
   * Write the workspaces of `picked` (#8203, the Settings export picker), or
   * every workspace when it is `null`, to a JSON file the user picks.
   */
  exportPicked: (picked: readonly string[] | null) => void;
}

/**
 * Moving workspaces to and from a JSON file (#8178): Settings ▸ Import &
 * migration ▸ Import / export workspaces. A cancelled file dialog is a silent
 * no-op; only a genuine failure surfaces an error. The import flow (preview,
 * summary, Undo) is {@link useWorkspaceImport}.
 */
export function useWorkspaceFiles(): WorkspaceFiles {
  const exportToFile = useJsonFileExport("workspaces");
  const workspaceImport = useWorkspaceImport();

  // A tab bound to a connection id that several connection files hold has no
  // portable name and is exported by id (#3625). The file is written fine, so
  // once it is, those references are one warning (#8954) with each tab behind
  // its Details: the reference will not travel.
  const exportPicked = useCallback(
    (picked: readonly string[] | null) => {
      let warnings: string[] = [];
      void exportToFile({
        defaultPath: "termihub-workspaces.json",
        content: async () => {
          const result = await exportWorkspaces(picked);
          warnings = result.warnings;
          return result.json;
        },
        successMessage:
          picked === null
            ? "Exported workspaces"
            : `Exported ${picked.length} workspace${picked.length === 1 ? "" : "s"}`,
        onWritten: () => {
          if (warnings.length === 0) return;
          toast.warning(
            warnings.length === 1
              ? "A connection reference will not travel"
              : `${countOf(warnings.length, "connection reference")} will not travel`,
            {
              description: "They were exported by id: their names are not unique here.",
              details: warnings,
            }
          );
        },
      });
    },
    [exportToFile]
  );

  return { ...workspaceImport, exportPicked };
}
