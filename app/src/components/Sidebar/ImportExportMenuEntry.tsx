import { ArrowDownUp } from "lucide-react";
import type { ToolbarMenuEntry } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";

/** The one label of a list's way to its file import and export (#8178). */
export const IMPORT_EXPORT_LABEL = "Import or export…";

/** Options of {@link withImportExportEntry}. */
export interface ImportExportEntryOptions {
  /**
   * The `data-settings-anchor` of the list's own section on Settings ▸ Import
   * & migration (one of the `IMPORT_*_ANCHOR`s in `settingsAnchors.ts`).
   */
  section: string;
  /** `data-testid` of the menu item. */
  testId: string;
}

/**
 * A list's toolbar "…" entries with the one "Import or export…" item at the
 * end (#8178).
 *
 * Moving a list to and from a file is a one-time job, so it lives only on
 * Settings ▸ Import & migration (#5195). Each sidebar that has such a list
 * (Connections, Workspaces, Automations) shows the same item, last in its
 * toolbar's one "…" — never a toolbar button, never in New ▾ — and it opens
 * that page at the list's own section. Built here once, so the views cannot
 * drift apart in label, icon or place.
 *
 * @param entries The list's own tools (e.g. Collapse all), shown first.
 */
export function withImportExportEntry(
  entries: ToolbarMenuEntry[],
  { section, testId }: ImportExportEntryOptions
): ToolbarMenuEntry[] {
  const item: ToolbarMenuEntry = {
    id: "import-export",
    label: IMPORT_EXPORT_LABEL,
    icon: <ArrowDownUp size={ICON_SIZE.sm} />,
    onSelect: () => useAppStore.getState().openSettingsTab({ category: "import", section }),
    testId,
  };
  return entries.length > 0
    ? [...entries, { type: "separator", id: "import-export-sep" }, item]
    : [item];
}
