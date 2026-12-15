/**
 * #6661: a symlink row's "→ target" hint gives way to the link's name. It is
 * cut in its middle at its last path segment and names the whole target in
 * the shared tooltip once a hover finds it cut.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { withTooltip } from "@/test/tooltip";
import { FileRowSymlinkTarget, symlinkTargetTailStart } from "./FileRowSymlinkTarget";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(target: string): HTMLElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(withTooltip(<FileRowSymlinkTarget name="current" target={target} />)));
  return container.querySelector<HTMLElement>('[data-testid="file-row-target-current"]')!;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
});

describe("symlinkTargetTailStart", () => {
  it("starts the kept end at the last path segment", () => {
    expect(symlinkTargetTailStart("releases/2026.12.1")).toBe("releases/".length);
    expect(symlinkTargetTailStart("/etc/hosts")).toBe("/etc/".length);
    expect(symlinkTargetTailStart("C:\\Tools\\app.exe")).toBe("C:\\Tools\\".length);
  });

  it("leaves a target without a directory part, or ending in one, to the default cut", () => {
    expect(symlinkTargetTailStart("hosts")).toBeUndefined();
    expect(symlinkTargetTailStart("/opt/app/")).toBeUndefined();
  });
});

describe("FileRowSymlinkTarget", () => {
  it("shows an arrow and the whole target, cut in its middle at the last segment", () => {
    const hint = render("releases/2026.12.1");
    expect(hint.textContent).toBe("→releases/2026.12.1");
    expect(hint.querySelector(".file-browser__symlink-arrow")?.getAttribute("aria-hidden")).toBe(
      "true"
    );
    const path = hint.querySelector(".file-browser__symlink-path");
    expect(path?.querySelector(".ui-truncate--middle")).not.toBeNull();
    expect(path?.querySelector(".ui-truncate__head")?.textContent).toBe("releases/");
    expect(path?.querySelector(".ui-truncate__tail")?.textContent).toBe("2026.12.1");
    // The shared tooltip names it, not a native title drawn outside the app.
    expect(hint.querySelector("[title]")).toBeNull();
    expect(hint.querySelector("[data-full-text-tooltip]")).not.toBeNull();
  });

  it("names the whole target in the tooltip when its head is cut", () => {
    const hint = render("releases/2026.12.1");
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(80);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(20);
    const cut = hint.querySelector<HTMLElement>(".ui-truncate--middle")!;
    act(() => {
      cut.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    // The tooltip mounts on the first cut hover; open it on the new trigger.
    const armed = hint.querySelector<HTMLElement>(".ui-truncate--middle")!;
    act(() => {
      armed.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      "Symbolic link → releases/2026.12.1"
    );
  });

  it("names a target too short to cut in a plain title", () => {
    const hint = render("hosts");
    expect(hint.querySelector("[title]")?.getAttribute("title")).toBe("Symbolic link → hosts");
  });
});
