import { describe, it, expect } from "vitest";
import type { WorkspaceImportEntry, WorkspaceImportResult } from "@/types/workspace";
import {
  importCounts,
  importPreviewMessage,
  importSummaryDescription,
  importSummaryTitle,
  importUndoPlan,
} from "./workspaceImportPlan";

function entry(over: Partial<WorkspaceImportEntry>): WorkspaceImportEntry {
  return {
    name: "W",
    importedName: "W",
    outcome: "imported",
    clash: false,
    tabCount: 1,
    unlinkedConnections: 0,
    heldTabs: 0,
    ...over,
  };
}

function result(entries: WorkspaceImportEntry[]): WorkspaceImportResult {
  return { importedCount: 0, warnings: [], untrustedTabs: [], entries };
}

describe("workspaceImportPlan (#8954)", () => {
  it("counts the preview's choices", () => {
    expect(importPreviewMessage(["import", "skip", "keepBoth"])).toBe(
      "2 of 3 workspaces in this file will be imported."
    );
    expect(importPreviewMessage(["skip"])).toBe("The workspace in this file will not be imported.");
  });

  it("says an all-clash import imported nothing, and why", () => {
    const counts = importCounts(
      result([
        entry({ clash: true, outcome: "skipped" }),
        entry({ clash: true, outcome: "skipped" }),
      ])
    );
    expect(importSummaryTitle(counts)).toBe("No workspaces imported");
    expect(importSummaryDescription(counts, null)).toBe("All 2 names are taken here.");
  });

  it("titles a mixed import with what was replaced and skipped", () => {
    const counts = importCounts(
      result([
        entry({ outcome: "replaced", clash: true }),
        entry({ outcome: "renamed", clash: true }),
        entry({ outcome: "skipped" }),
      ])
    );
    expect(importSummaryTitle(counts)).toBe("Imported 2 workspaces · 1 replaced · 1 skipped");
  });

  it("undoes added workspaces by deleting them and replaced ones by restoring them", () => {
    const before = { id: "ws-1", name: "W", tabGroups: [] };
    const plan = importUndoPlan(
      result([
        entry({ outcome: "replaced", id: "ws-1" }),
        entry({ outcome: "renamed", id: "ws-2" }),
        entry({ outcome: "imported", id: "ws-3" }),
        entry({ outcome: "skipped" }),
      ]),
      new Map([["ws-1", before]])
    );
    expect(plan).toEqual({ remove: ["ws-2", "ws-3"], restore: [before] });
  });
});
