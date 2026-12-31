/**
 * #9919: the Owner, Permissions and Symlink dialogs' entry line shows the full
 * path, cut in its middle at its file name, and names it in the shared tooltip
 * when cut, never in a native title.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { tooltipOf, withTooltip } from "@/test/tooltip";
import { FileDialogPath } from "./FileDialogPath";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(path: string, label?: string): HTMLElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      withTooltip(
        <FileDialogPath
          path={path}
          label={label}
          className="owner-dialog__target"
          data-testid="line"
        />
      )
    )
  );
  return container.querySelector<HTMLElement>('[data-testid="line"]')!;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
});

describe("FileDialogPath", () => {
  it("shows the whole path, cut in its middle at the file name, with no native title", () => {
    const line = render("/home/arne/projects/notes.txt");
    expect(line.classList.contains("owner-dialog__target")).toBe(true);
    expect(line.textContent).toBe("/home/arne/projects/notes.txt");
    expect(line.querySelector(".ui-truncate__head")?.textContent).toBe("/home/arne/projects/");
    expect(line.querySelector(".ui-truncate__tail")?.textContent).toBe("notes.txt");
    expect(line.querySelector("[title]")).toBeNull();
  });

  it("keeps a label before the path", () => {
    const line = render("/etc/hosts", "Target:");
    expect(line.querySelector(".file-dialog-path__label")?.textContent).toBe("Target:");
    expect(line.textContent).toBe("Target:/etc/hosts");
  });

  it("names the whole path in the shared tooltip when it is cut", () => {
    const line = render("/home/arne/projects/notes.txt");
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(80);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(20);
    act(() => {
      line
        .querySelector(".ui-truncate--middle")!
        .dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    expect(tooltipOf(line.querySelector(".ui-truncate--middle"))).toBe(
      "/home/arne/projects/notes.txt"
    );
  });
});
