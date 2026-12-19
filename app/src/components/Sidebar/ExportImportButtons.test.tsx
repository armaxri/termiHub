/**
 * Unit tests for the shared export/import action pair (#4709).
 *
 * These lock in the contract the Workspaces toolbar relies on: the two
 * labelled actions (never icon-only, #8167) render in export-then-import order
 * with the caller's labels, testids, and disabled state inside the responsive
 * SidebarToolbar.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { exportImportActions } from "./ExportImportButtons";
import type { ExportImportButtonsProps } from "./ExportImportButtons";
import { SidebarToolbar } from "./SidebarToolbar";
import { withTooltip } from "@/test/tooltip";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** Render the pair the way the sidebars do: as actions of a SidebarToolbar. */
function ExportImportButtons(props: ExportImportButtonsProps) {
  return <SidebarToolbar aria-label="Actions" actions={exportImportActions(props)} />;
}

describe("exportImportActions", () => {
  it("renders export then import with labels, testids, and disabled state", () => {
    const onExport = vi.fn();
    const onImport = vi.fn();
    act(() =>
      root.render(
        withTooltip(
          <ExportImportButtons
            onExport={onExport}
            onImport={onImport}
            exportLabel="Export All Macros"
            importLabel="Import Macros"
            exportDisabled
            exportTestId="macro-export-all-btn"
            importTestId="macro-import-btn"
          />
        )
      )
    );
    const exportBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="macro-export-all-btn"]'
    );
    const importBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="macro-import-btn"]'
    );
    if (!exportBtn || !importBtn) throw new Error("export/import buttons not rendered");
    expect(exportBtn.getAttribute("aria-label")).toBe("Export All Macros");
    expect(importBtn.getAttribute("aria-label")).toBe("Import Macros");
    expect(exportBtn.disabled).toBe(true);
    // Labelled, like every sidebar toolbar action (#8167): the text shows.
    expect(exportBtn.textContent).toBe("Export All Macros");
    expect(importBtn.textContent).toBe("Import Macros");
    expect(exportBtn.classList).not.toContain("ui-btn--icon-only");
    expect(importBtn.classList).not.toContain("ui-btn--icon-only");
    // Import brings data in (arrow into the tray), export sends it out (#6249, files-2).
    expect(exportBtn.querySelector("svg")?.classList).toContain("lucide-upload");
    expect(importBtn.querySelector("svg")?.classList).toContain("lucide-download");
    // Export precedes import in document order.
    expect(
      exportBtn.compareDocumentPosition(importBtn) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("wires the click handlers", () => {
    const onExport = vi.fn();
    const onImport = vi.fn();
    act(() =>
      root.render(
        withTooltip(
          <ExportImportButtons
            onExport={onExport}
            onImport={onImport}
            exportLabel="Export"
            importLabel="Import"
            exportTestId="exp"
            importTestId="imp"
          />
        )
      )
    );
    act(() => {
      container
        .querySelector('[data-testid="exp"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    act(() => {
      container
        .querySelector('[data-testid="imp"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(onImport).toHaveBeenCalledTimes(1);
  });
});
