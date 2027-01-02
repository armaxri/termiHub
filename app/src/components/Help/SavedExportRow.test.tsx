import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { fileManagerActionLabel } from "@/utils/platform";
import { SavedExportRow } from "./SavedExportRow";

const PATH = "C:\\Users\\visual\\Downloads\\termihub-diagnostics-2027-01-02.zip";

let container: HTMLDivElement;
let root: Root;
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("SavedExportRow", () => {
  it("names the file, not its full path, with its file count and Show in folder", () => {
    const onReveal = vi.fn();
    act(() => {
      root.render(
        withTooltip(
          <SavedExportRow
            path={PATH}
            fileCount={4}
            onReveal={onReveal}
            testId="x-saved-export"
            revealTestId="x-reveal-export"
          />
        )
      );
    });

    const row = byId("x-saved-export")!;
    expect(row.textContent).toContain("Saved termihub-diagnostics-2027-01-02.zip (4 files)");
    expect(row.textContent).not.toContain("C:\\Users");
    expect(row.querySelector("code")!.textContent).toBe("termihub-diagnostics-2027-01-02.zip");
    const reveal = byId("x-reveal-export")!;
    // The platform's wording: Reveal in Finder, Show in File Explorer, ...
    expect(reveal.textContent).toBe(fileManagerActionLabel());

    act(() => reveal.click());
    expect(onReveal).toHaveBeenCalledWith(PATH);
  });

  it("offers no Show in folder without a way to reveal the file", () => {
    act(() => {
      root.render(
        withTooltip(
          <SavedExportRow
            path={PATH}
            fileCount={1}
            testId="x-saved-export"
            revealTestId="x-reveal-export"
          />
        )
      );
    });

    expect(byId("x-saved-export")!.textContent).toContain("(1 file)");
    expect(byId("x-reveal-export")).toBeNull();
  });
});
