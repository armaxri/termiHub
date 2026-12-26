import { useCallback, useState } from "react";
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import {
  deleteWorkspace,
  importWorkspaces,
  loadWorkspace,
  saveWorkspace,
} from "@/services/workspaceApi";
import {
  formatImportWarning,
  formatUntrustedImportNotice,
  importReviewTarget,
  type ImportReviewTarget,
} from "@/services/workspaceImportTrust";
import {
  defaultImportChoice,
  importCounts,
  importSummaryDescription,
  importSummaryTitle,
  importUndoPlan,
} from "@/services/workspaceImportPlan";
import { showSidebarView } from "@/services/sidebarFocus";
import { useJsonFileImport } from "@/hooks/useJsonFile";
import type {
  WorkspaceDefinition,
  WorkspaceImportChoice,
  WorkspaceImportEntry,
  WorkspaceImportResult,
} from "@/types/workspace";
import { clock } from "@/utils/clock";
import { showUndoToast } from "@/utils/undoableDelete";

/**
 * Open where an import's held tabs are confirmed (#8545): the editor of the one
 * workspace that holds them, scrolled to its imported commands and
 * connections, or the workspace list when several do. The workspace is found
 * by the id the import gave it (#8984), so another workspace with a similar
 * name is never opened instead.
 */
export function reviewHeldImports(target: ImportReviewTarget): void {
  const { workspaces, openWorkspaceEditorTab } = useAppStore.getState();
  const workspace =
    target.kind === "workspace" ? workspaces.find((w) => w.id === target.workspaceId) : undefined;
  if (workspace) {
    openWorkspaceEditorTab(workspace.id, { field: "importedItems", nonce: clock.now() });
  } else {
    showSidebarView("workspaces");
  }
}

/** A workspace file read and previewed, waiting for Import (#8954). */
export interface PendingWorkspaceImport {
  /** The file's text, imported again for real on confirm. */
  json: string;
  /** The dry run's entries, in file order. */
  entries: WorkspaceImportEntry[];
  /** The user's choice per entry, by position. */
  choices: WorkspaceImportChoice[];
}

/** The import flow of {@link useWorkspaceImport}. */
export interface WorkspaceImport {
  /** Read workspaces from a JSON file the user picks and open the preview. */
  importFile: () => void;
  /** The preview's state, or `null` when no preview is open. */
  pending: PendingWorkspaceImport | null;
  /** Change one entry's choice in the preview. */
  setChoice: (index: number, choice: WorkspaceImportChoice) => void;
  /** Import with the preview's choices, then show the one summary. */
  confirm: () => Promise<void>;
  /** Close the preview without importing. */
  cancel: () => void;
}

/**
 * Remove what an import added and put back what it replaced (#8954), then
 * refresh the list. A failure is one error toast.
 */
async function undoImport(
  result: WorkspaceImportResult,
  previous: ReadonlyMap<string, WorkspaceDefinition>
): Promise<void> {
  const { remove, restore } = importUndoPlan(result, previous);
  try {
    for (const id of remove) await deleteWorkspace(id);
    for (const definition of restore) await saveWorkspace(definition);
  } catch (err) {
    toast.failure({ title: "Couldn't undo the workspace import", reason: err });
  }
  await useAppStore.getState().loadWorkspaces();
}

/** Where the summary's Review goes: held tabs first, else the workspace list. */
function reviewImport(result: WorkspaceImportResult): void {
  const target = importReviewTarget(result.untrustedTabs);
  if (target) reviewHeldImports(target);
  else showSidebarView("workspaces");
}

/**
 * Raise the one summary of an import (#8954): what came in, what was replaced
 * or skipped, what the imported workspaces still need, every warning behind
 * Details, with Review and the standard Undo. Nothing imported is said as
 * info, never as success, and has nothing to undo.
 */
function showImportSummary(
  result: WorkspaceImportResult,
  previous: ReadonlyMap<string, WorkspaceDefinition>
): void {
  const counts = importCounts(result);
  const title = importSummaryTitle(counts);
  const description = importSummaryDescription(
    counts,
    formatUntrustedImportNotice(result.untrustedTabs)
  );
  const details = result.warnings.map(formatImportWarning);
  if (counts.imported === 0) {
    // toast-policy: explains-outcome — nothing changed, and the toast says why
    toast.info(title, { description, testId: "workspace-import-summary" });
    return;
  }
  showUndoToast(title, {
    description,
    details,
    testId: "workspace-import-summary",
    secondary: {
      label: "Review…",
      onClick: () => reviewImport(result),
      testId: "workspace-import-review",
    },
    onUndo: () => void undoImport(result, previous),
  });
}

/**
 * Importing workspaces from a JSON file (#8178, #8954): the file is read as a
 * dry run first and previewed — every workspace with its counts, name clashes
 * with a Replace / Keep both / Skip choice — and only Import changes anything.
 * One summary toast follows, with Review and Undo; dangling-reference warnings
 * sit behind its Details instead of one toast each.
 *
 * Security surfacing (#4434, #8545): tabs that carry a command or an inline
 * connection config are held until confirmed on this machine. The summary says
 * how many wait, and Review opens where they are confirmed.
 */
export function useWorkspaceImport(): WorkspaceImport {
  const loadWorkspaces = useAppStore((s) => s.loadWorkspaces);
  const importFromFile = useJsonFileImport("workspaces");
  const [pending, setPending] = useState<PendingWorkspaceImport | null>(null);

  const importFile = useCallback(() => {
    void importFromFile(async (json) => {
      const preview = await importWorkspaces(json, { dryRun: true, choices: [] });
      const entries = preview.entries ?? [];
      if (entries.length === 0) {
        showImportSummary(preview, new Map());
        return;
      }
      setPending({ json, entries, choices: entries.map(defaultImportChoice) });
    });
  }, [importFromFile]);

  const setChoice = useCallback((index: number, choice: WorkspaceImportChoice) => {
    setPending((p) =>
      p ? { ...p, choices: p.choices.map((c, i) => (i === index ? choice : c)) } : p
    );
  }, []);

  const confirm = useCallback(async () => {
    if (!pending) return;
    const { json, entries, choices } = pending;
    setPending(null);
    try {
      // Read what Replace overwrites first, so Undo can put it back.
      const here = new Set(useAppStore.getState().workspaces.map((w) => w.id));
      const previous = new Map<string, WorkspaceDefinition>();
      for (const [i, entry] of entries.entries()) {
        const id = entry.existingId;
        if (choices[i] === "replace" && id && here.has(id) && !previous.has(id)) {
          previous.set(id, await loadWorkspace(id));
        }
      }
      const result = await importWorkspaces(json, { dryRun: false, choices });
      await loadWorkspaces();
      showImportSummary(result, previous);
    } catch (err) {
      toast.failure({ title: "Couldn't import workspaces", reason: err });
    }
  }, [pending, loadWorkspaces]);

  const cancel = useCallback(() => setPending(null), []);

  return { importFile, pending, setChoice, confirm, cancel };
}
