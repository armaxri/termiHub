/**
 * The one "Import or export…" entry every list view puts last in its toolbar's
 * "…" (#8178): one label, one icon, one place, opening Settings ▸ Import &
 * migration at the list's own section.
 */
import { describe, it, expect, vi } from "vitest";
import { useAppStore } from "@/store/appStore";
import type { ToolbarMenuEntry } from "@/components/ui";
import { IMPORT_EXPORT_LABEL, withImportExportEntry } from "./ImportExportMenuEntry";

const tool: ToolbarMenuEntry = { id: "collapse-all", label: "Collapse all", onSelect: vi.fn() };

describe("withImportExportEntry", () => {
  it("is the only entry of a list without tools", () => {
    const entries = withImportExportEntry([], { section: "s", testId: "t" });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "import-export",
      label: IMPORT_EXPORT_LABEL,
      testId: "t",
    });
  });

  it("ends the list's tools, after a separator", () => {
    const entries = withImportExportEntry([tool], { section: "s", testId: "t" });
    expect(entries.map((e) => e.type ?? "item")).toEqual(["item", "separator", "item"]);
    expect(entries[0]).toBe(tool);
    expect(entries[2]).toMatchObject({ label: "Import or export…" });
  });

  it("opens Settings ▸ Import & migration at the given section", () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    const [entry] = withImportExportEntry([], { section: "import-workspaces", testId: "t" });
    if (entry.type !== undefined && entry.type !== "item") throw new Error("not an item");
    entry.onSelect();
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "import",
      section: "import-workspaces",
    });
  });
});
