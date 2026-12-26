/**
 * The workspace import preview and its result (#8954).
 *
 * The backend reads the file twice: once as a dry run, which lists every
 * workspace with whether its name is already taken, and once for real with the
 * user's choice per workspace. These helpers turn those results into the
 * preview's choices, the one summary toast and the Undo plan.
 */
import type {
  WorkspaceDefinition,
  WorkspaceImportChoice,
  WorkspaceImportEntry,
  WorkspaceImportResult,
} from "@/types/workspace";
import { countOf } from "@/utils/joinWords";

/** The choice the preview starts with: a name clash is skipped, the rest imported. */
export function defaultImportChoice(entry: WorkspaceImportEntry): WorkspaceImportChoice {
  return entry.clash ? "skip" : "import";
}

/** Whether `choice` brings the workspace in. */
export function importsWorkspace(choice: WorkspaceImportChoice): boolean {
  return choice !== "skip";
}

/** "3 of 4 workspaces in this file will be imported." */
export function importPreviewMessage(choices: readonly WorkspaceImportChoice[]): string {
  const chosen = choices.filter(importsWorkspace).length;
  const total = choices.length;
  if (total === 1) {
    return chosen === 1
      ? "The workspace in this file will be imported."
      : "The workspace in this file will not be imported.";
  }
  return `${chosen} of ${countOf(total, "workspace")} in this file will be imported.`;
}

/** The detail line of one preview row: tabs, missing connections, held tabs. */
export function importEntryDetails(entry: WorkspaceImportEntry): string {
  const parts = [countOf(entry.tabCount, "tab")];
  if (entry.unlinkedConnections > 0) {
    parts.push(`${countOf(entry.unlinkedConnections, "connection")} not on this machine`);
  }
  if (entry.heldTabs > 0) {
    parts.push(`${countOf(entry.heldTabs, "tab")} to confirm`);
  }
  return parts.join(" · ");
}

/** How many workspaces the import brought in, replaced and skipped. */
export interface ImportCounts {
  imported: number;
  replaced: number;
  skipped: number;
  /** Skipped because the name is taken (left at Skip in the preview). */
  skippedClashes: number;
  /** Connections named by imported tabs that are not on this machine. */
  unlinkedConnections: number;
}

/** Count `result`'s entries by outcome. */
export function importCounts(result: WorkspaceImportResult): ImportCounts {
  const entries = result.entries ?? [];
  const skipped = entries.filter((e) => e.outcome === "skipped");
  return {
    imported: entries.length > 0 ? entries.length - skipped.length : result.importedCount,
    replaced: entries.filter((e) => e.outcome === "replaced").length,
    skipped: skipped.length,
    skippedClashes: skipped.filter((e) => e.clash).length,
    unlinkedConnections: entries.reduce((sum, e) => sum + e.unlinkedConnections, 0),
  };
}

/** "Imported 3 workspaces · 1 replaced · 2 skipped"; "No workspaces imported" at zero. */
export function importSummaryTitle(counts: ImportCounts): string {
  if (counts.imported === 0) return "No workspaces imported";
  const parts = [`Imported ${countOf(counts.imported, "workspace")}`];
  if (counts.replaced > 0) parts.push(`${counts.replaced} replaced`);
  if (counts.skipped > 0) parts.push(`${counts.skipped} skipped`);
  return parts.join(" · ");
}

/**
 * The summary's second line: why nothing came in, or what the imported
 * workspaces still need (connections that are not here, tabs to confirm).
 * `held` is the held-tabs notice, when tabs wait for confirmation.
 */
export function importSummaryDescription(
  counts: ImportCounts,
  held: string | null
): string | undefined {
  if (counts.imported === 0) {
    if (counts.skippedClashes > 0 && counts.skippedClashes === counts.skipped) {
      return counts.skipped === 1
        ? "Its name is taken here."
        : `All ${counts.skipped} names are taken here.`;
    }
    return counts.skipped > 0 ? "Every workspace was skipped." : "The file holds no workspaces.";
  }
  const lines: string[] = [];
  if (counts.unlinkedConnections > 0) {
    const one = counts.unlinkedConnections === 1;
    lines.push(
      `${countOf(counts.unlinkedConnections, "connection")} the tabs open ${one ? "is" : "are"} ` +
        `not on this machine.`
    );
  }
  if (held) lines.push(held);
  return lines.length > 0 ? lines.join(" ") : undefined;
}

/** What Undo does: delete what the import added, put back what it replaced. */
export interface ImportUndoPlan {
  /** Ids of the workspaces the import added. */
  remove: string[];
  /** The workspaces as they were before the import replaced them. */
  restore: WorkspaceDefinition[];
}

/**
 * The {@link ImportUndoPlan} of `result`. `previous` holds the definitions of
 * the workspaces the user chose to replace, read before the import.
 */
export function importUndoPlan(
  result: WorkspaceImportResult,
  previous: ReadonlyMap<string, WorkspaceDefinition>
): ImportUndoPlan {
  const remove: string[] = [];
  const restore: WorkspaceDefinition[] = [];
  for (const entry of result.entries ?? []) {
    if (!entry.id) continue;
    if (entry.outcome === "imported" || entry.outcome === "renamed") {
      remove.push(entry.id);
    } else if (entry.outcome === "replaced") {
      const before = previous.get(entry.id);
      if (before) restore.push(before);
    }
  }
  return { remove, restore };
}
