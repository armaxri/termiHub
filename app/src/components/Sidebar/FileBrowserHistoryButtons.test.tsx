/** Back / Forward controls, keys and mouse buttons of the file browsers (#7101). */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { FileBrowserHistoryButtons, historyTooltip } from "./FileBrowserHistoryButtons";
import { historyMouseButton, historyShortcut } from "./FileBrowserPathBar";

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

function asMac<T>(fn: () => T): T {
  const original = Object.getOwnPropertyDescriptor(navigator, "userAgent");
  Object.defineProperty(navigator, "userAgent", {
    value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    configurable: true,
  });
  try {
    return fn();
  } finally {
    if (original) Object.defineProperty(navigator, "userAgent", original);
    else delete (navigator as { userAgent?: string }).userAgent;
  }
}

const keydown = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);

describe("historyShortcut", () => {
  it("matches Alt+Left / Alt+Right on Windows and Linux", () => {
    expect(historyShortcut(keydown({ key: "ArrowLeft", code: "ArrowLeft", altKey: true }))).toBe(
      "back"
    );
    expect(historyShortcut(keydown({ key: "ArrowRight", code: "ArrowRight", altKey: true }))).toBe(
      "forward"
    );
  });

  it("leaves Focus panel (Alt+Shift+Arrow) and plain arrows alone", () => {
    expect(
      historyShortcut(
        keydown({ key: "ArrowLeft", code: "ArrowLeft", altKey: true, shiftKey: true })
      )
    ).toBeNull();
    expect(historyShortcut(keydown({ key: "ArrowLeft", code: "ArrowLeft" }))).toBeNull();
  });

  it("matches Cmd+[ / Cmd+] and Cmd+Left / Cmd+Right on macOS", () => {
    asMac(() => {
      expect(historyShortcut(keydown({ key: "[", code: "BracketLeft", metaKey: true }))).toBe(
        "back"
      );
      expect(historyShortcut(keydown({ key: "]", code: "BracketRight", metaKey: true }))).toBe(
        "forward"
      );
      // Cmd+Left / Cmd+Right work on every layout (a German Mac has no plain "[").
      expect(historyShortcut(keydown({ key: "ArrowLeft", code: "ArrowLeft", metaKey: true }))).toBe(
        "back"
      );
      expect(
        historyShortcut(keydown({ key: "ArrowRight", code: "ArrowRight", metaKey: true }))
      ).toBe("forward");
      // Cmd+Alt+Left is Focus panel left.
      expect(
        historyShortcut(
          keydown({ key: "ArrowLeft", code: "ArrowLeft", metaKey: true, altKey: true })
        )
      ).toBeNull();
      // Cmd+Shift+[ is Previous tab group.
      expect(
        historyShortcut(keydown({ key: "{", code: "BracketLeft", metaKey: true, shiftKey: true }))
      ).toBeNull();
    });
  });

  it("leaves a key typed into a text field to the field", () => {
    const input = document.createElement("input");
    container.appendChild(input);
    const event = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      code: "ArrowLeft",
      altKey: true,
      bubbles: true,
    });
    let seen: string | null = "unset";
    container.addEventListener("keydown", (e) => (seen = historyShortcut(e)));
    input.dispatchEvent(event);
    expect(seen).toBeNull();
  });
});

describe("historyMouseButton", () => {
  it("maps the mouse's back and forward buttons", () => {
    expect(historyMouseButton(new MouseEvent("mouseup", { button: 3 }))).toBe("back");
    expect(historyMouseButton(new MouseEvent("mouseup", { button: 4 }))).toBe("forward");
    expect(historyMouseButton(new MouseEvent("mouseup", { button: 0 }))).toBeNull();
    expect(historyMouseButton(new MouseEvent("mouseup", { button: 1 }))).toBeNull();
  });
});

describe("FileBrowserHistoryButtons", () => {
  function render(backTarget: string | null, forwardTarget: string | null) {
    const onBack = vi.fn();
    const onForward = vi.fn();
    act(() =>
      root.render(
        <TooltipProvider>
          <FileBrowserHistoryButtons
            backTarget={backTarget}
            forwardTarget={forwardTarget}
            onBack={onBack}
            onForward={onForward}
            testIdPrefix="pane"
            labelPrefix="Remote"
          />
        </TooltipProvider>
      )
    );
    const back = container.querySelector<HTMLButtonElement>('[data-testid="pane-back"]')!;
    const forward = container.querySelector<HTMLButtonElement>('[data-testid="pane-forward"]')!;
    return { back, forward, onBack, onForward };
  }

  it("names the target folders and runs the steps", () => {
    const { back, forward, onBack, onForward } = render("/srv/app/config", "/var/log");
    expect(back.getAttribute("aria-label")).toBe("Remote: Back to config");
    expect(forward.getAttribute("aria-label")).toBe("Remote: Forward to log");
    act(() => back.click());
    act(() => forward.click());
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onForward).toHaveBeenCalledTimes(1);
  });

  it("is disabled without a target, and says so", () => {
    const { back, forward } = render(null, null);
    expect(back.disabled).toBe(true);
    expect(forward.disabled).toBe(true);
    expect(back.getAttribute("aria-label")).toBe("Remote: Back (no previous folder)");
  });
});

describe("historyTooltip", () => {
  it("adds the shortcut", () => {
    expect(historyTooltip("back", "/srv/app/config")).toBe("Back to config (Alt+Left)");
    expect(historyTooltip("forward", null)).toBe("Forward (no next folder) (Alt+Right)");
  });
});
