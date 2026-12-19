import { ExportIcon, ImportIcon } from "@/components/ui/transferIcons";
import type { ToolbarAction } from "@/components/ui";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * Shared export / import action pair.
 *
 * The sidebars that move their list to and from a file share one "export
 * all" and one "import" action, differing only in their labels/testids and
 * whether export is disabled when the list is empty. {@link exportImportActions}
 * owns that pair so a sidebar composes it instead of re-declaring it. Like
 * every sidebar toolbar action (#8160, #8167) each is labelled while it fits
 * and folds into the toolbar's one "…" when it does not — never icon-only.
 */
export interface ExportImportButtonsProps {
  /** Invoked when the export button ({@link ExportIcon}) is clicked. */
  onExport: () => void;
  /** Invoked when the import button ({@link ImportIcon}) is clicked. */
  onImport: () => void;
  /** Visible label, `aria-label` and tooltip of the export action (e.g. "Export…"). */
  exportLabel: string;
  /** Visible label, `aria-label` and tooltip of the import action (e.g. "Import…"). */
  importLabel: string;
  /** Disable the export button (e.g. when there is nothing to export). */
  exportDisabled?: boolean;
  /** `data-testid` for the export button. */
  exportTestId?: string;
  /** `data-testid` for the import button. */
  importTestId?: string;
}

/**
 * The export/import pair as labelled {@link ToolbarAction}s for a
 * width-responsive `SidebarToolbar` (#4709, #8167) — so the pair folds into
 * the "…" menu instead of clipping in a narrow sidebar.
 */
export function exportImportActions({
  onExport,
  onImport,
  exportLabel,
  importLabel,
  exportDisabled = false,
  exportTestId,
  importTestId,
}: ExportImportButtonsProps): ToolbarAction[] {
  return [
    {
      id: "export",
      label: exportLabel,
      icon: <ExportIcon size={ICON_SIZE.sm} />,
      onClick: onExport,
      disabled: exportDisabled,
      testId: exportTestId,
    },
    {
      id: "import",
      label: importLabel,
      icon: <ImportIcon size={ICON_SIZE.sm} />,
      onClick: onImport,
      testId: importTestId,
    },
  ];
}
