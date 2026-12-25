import { useCallback } from "react";
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { exportWorkspaces, importWorkspaces } from "@/services/workspaceApi";
import {
  formatImportWarning,
  formatUntrustedImportNotice,
  importReviewTarget,
  type ImportReviewTarget,
} from "@/services/workspaceImportTrust";
import { showSidebarView } from "@/services/sidebarFocus";
import { useJsonFileExport, useJsonFileImport } from "@/hooks/useJsonFile";
import { clock } from "@/utils/clock";
import { countOf } from "@/utils/joinWords";

/**
 * Open where an import's held tabs are confirmed (#8545): the editor of the one
 * workspace that holds them, scrolled to its imported commands and
 * connections, or the workspace list when several do.
 */
export function reviewHeldImports(target: ImportReviewTarget): void {
  const { workspaces, openWorkspaceEditorTab } = useAppStore.getState();
  const workspace =
    target.kind === "workspace"
      ? workspaces.find((w) => w.name === target.workspaceName)
      : undefined;
  if (workspace) {
    openWorkspaceEditorTab(workspace.id, { field: "importedItems", nonce: clock.now() });
  } else {
    showSidebarView("workspaces");
  }
}

/** The workspace file flows of {@link useWorkspaceFiles}. */
export interface WorkspaceFiles {
  /**
   * Write the workspaces of `picked` (#8203, the Settings export picker), or
   * every workspace when it is `null`, to a JSON file the user picks.
   */
  exportPicked: (picked: readonly string[] | null) => void;
  /** Read workspaces from a JSON file the user picks. */
  importFile: () => void;
}

/**
 * Moving workspaces to and from a JSON file (#8178): Settings ▸ Import &
 * migration ▸ Import / export workspaces. A cancelled file dialog is a silent
 * no-op; only a genuine failure surfaces an error.
 */
export function useWorkspaceFiles(): WorkspaceFiles {
  const loadWorkspaces = useAppStore((s) => s.loadWorkspaces);
  const exportToFile = useJsonFileExport("workspaces");
  const importFromFile = useJsonFileImport("workspaces");

  // A tab bound to a connection id that several connection files hold has no
  // portable name and is exported by id (#3625). Once the file is written, each
  // such warning is surfaced like an import warning so the user knows the
  // reference will not travel.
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
          // The outcome is the title, the backend's warning the detail (#7012).
          for (const warning of warnings) {
            toast.error("Exported workspace needs attention", { description: warning });
          }
        },
      });
    },
    [exportToFile]
  );

  // A parse failure or duplicate-skip must be reported so the user can tell if
  // 0, some, or all workspaces imported.
  //
  // Dangling connection references (a tab pointing at a connection that no longer
  // exists) are non-fatal: the workspace still imports and the tab is kept, but
  // the user must learn it will not connect until the connection is restored.
  // Surface each such warning as a persistent error toast alongside the success
  // count so the partial breakage is never silent (#3013).
  //
  // Security surfacing (#4434, #8545): tabs that carry a command or an inline
  // connection config are held until confirmed on this machine. The notice says
  // in one line how many wait, as a warning that stays, and its Review opens
  // where they are listed and confirmed: the workspace's editor, or the
  // workspace list (each held row carries the mark) when several workspaces
  // hold some.
  const importFile = useCallback(() => {
    void importFromFile(async (json) => {
      const { importedCount, warnings, untrustedTabs } = await importWorkspaces(json);
      await loadWorkspaces();
      const summary = `Imported ${countOf(importedCount, "workspace")}`;
      const untrusted = formatUntrustedImportNotice(untrustedTabs);
      const target = importReviewTarget(untrustedTabs);
      if (untrusted && target) {
        toast.warning(summary, {
          description: untrusted,
          action: {
            label: "Review…",
            onClick: () => reviewHeldImports(target),
            testId: "workspace-import-review",
          },
        });
      } else {
        // toast-policy: off-screen — the workspace list is not on the Settings page
        toast.success(summary);
      }
      for (const warning of warnings) {
        toast.warning("Imported workspace needs attention", {
          description: formatImportWarning(warning),
        });
      }
    });
  }, [loadWorkspaces, importFromFile]);

  return { exportPicked, importFile };
}
