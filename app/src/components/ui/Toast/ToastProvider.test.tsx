import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { drainSonnerRemovalTimers } from "@/test/sonnerTimers";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ToastProvider } from "./ToastProvider";
import { toast } from "./toast";
import { toastHotkey } from "./toastHotkey";
import { TOAST_AVOID_ATTR, TOAST_DOCKED_CLASS } from "./toastAvoid";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

/** Advance a real macrotask tick inside act so sonner can flush its subscription. */
async function tick(ms = 25) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

/** Poll the DOM until `predicate` holds or the attempt budget is exhausted. */
async function waitFor(predicate: () => boolean, attempts = 60) {
  for (let i = 0; i < attempts; i++) {
    if (predicate()) return;
    await tick();
  }
  throw new Error("waitFor: condition not met within budget");
}

/**
 * Emulate the browser's keyboard activation of a native `<button>` — jsdom does
 * not synthesize it. Per the HTML spec, Enter activates on keydown and Space on
 * keyup, each only when no handler cancelled the key event; activation is a
 * `click`. So this proves nothing in the toast swallows the key and that the
 * resulting activation dismisses, on an element that is a real, enabled button.
 */
function activateWithKey(el: HTMLButtonElement, key: string) {
  expect(el.tagName).toBe("BUTTON");
  expect(el.disabled).toBe(false);
  const init = { key, code: key === " " ? "Space" : key, bubbles: true, cancelable: true };
  const down = new KeyboardEvent("keydown", init);
  const downOk = el.dispatchEvent(down);
  if (key === "Enter") {
    if (downOk) el.click();
    return;
  }
  const upOk = el.dispatchEvent(new KeyboardEvent("keyup", init));
  if (downOk && upOk) el.click();
}

// A toast dismissed by the last test must not outlive jsdom (see the helper).
afterAll(drainSonnerRemovalTimers);

describe("ToastProvider close button", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    toast.dismiss();
    act(() => root.unmount());
    container.remove();
  });

  it("renders a keyboard-accessible close button with a lucide icon on a toast", async () => {
    render(<ToastProvider />);
    act(() => {
      toast.success("Saved");
    });
    await waitFor(() => document.querySelector("[data-close-button]") !== null);

    const close = document.querySelector("[data-close-button]") as HTMLButtonElement;
    expect(close).toBeTruthy();
    // Native <button> is keyboard-focusable by default.
    expect(close.tagName).toBe("BUTTON");
    // Has an accessible name for screen-reader / keyboard users.
    expect(close.getAttribute("aria-label")).toBeTruthy();
    // Renders a real lucide SVG icon, not a unicode glyph.
    expect(close.querySelector("svg")).toBeTruthy();
    expect(close.textContent?.trim()).toBe("");
  });

  it("dismisses the toast immediately when the close button is clicked", async () => {
    render(<ToastProvider />);
    act(() => {
      toast.success("Dismiss me");
    });
    await waitFor(() => (document.body.textContent ?? "").includes("Dismiss me"));

    const close = document.querySelector("[data-close-button]") as HTMLButtonElement;
    act(() => close.click());

    await waitFor(() => !(document.body.textContent ?? "").includes("Dismiss me"));
    expect(document.body.textContent).not.toContain("Dismiss me");
  });

  it.each([
    ["success", () => toast.success("Intent success")],
    ["error", () => toast.error("Intent error")],
    ["info", () => toast.info("Intent info")],
  ])("renders the close button on a %s toast (#4013)", async (type, fire) => {
    render(<ToastProvider />);
    act(() => {
      fire();
    });
    await waitFor(
      () => document.querySelector(`[data-sonner-toast][data-type="${type}"]`) !== null
    );

    const toastEl = document.querySelector(`[data-sonner-toast][data-type="${type}"]`)!;
    const close = toastEl.querySelector("[data-close-button]");
    expect(close).not.toBeNull();
    expect(close?.getAttribute("aria-label")).toBe("Close");
    // The design-system lucide X, not sonner's built-in icon.
    expect(close?.querySelector("svg.th-toast__close-icon")).not.toBeNull();
  });

  it("draws a failure toast with the shared failure glyph, never the crossed circle (#8221)", async () => {
    render(<ToastProvider />);
    act(() => {
      toast.error("Glyph error");
    });
    await waitFor(() => document.querySelector('[data-sonner-toast][data-type="error"]') !== null);
    const icon = document.querySelector('[data-sonner-toast][data-type="error"] [data-icon]')!;
    expect(icon.querySelector("svg.lucide-octagon-x")).not.toBeNull();
    expect(icon.querySelector("svg.lucide-circle-x")).toBeNull();
  });

  it("renders no close button on a loading toast (#4013)", async () => {
    render(<ToastProvider />);
    act(() => {
      toast.loading("Deploying agent");
    });
    await waitFor(() => (document.body.textContent ?? "").includes("Deploying agent"));

    const toastEl = document.querySelector('[data-sonner-toast][data-type="loading"]');
    expect(toastEl).not.toBeNull();
    expect(toastEl?.querySelector("[data-close-button]")).toBeNull();
  });

  it.each([
    ["Enter", "Enter"],
    ["Space", " "],
  ])(
    "dismisses the toast when %s is pressed on the focused close button (#4013)",
    async (_name, key) => {
      render(<ToastProvider />);
      act(() => {
        // An error toast persists, so only the keypress can remove it.
        toast.error("Keyboard dismiss");
      });
      await waitFor(() => (document.body.textContent ?? "").includes("Keyboard dismiss"));

      const close = document.querySelector("[data-close-button]") as HTMLButtonElement;
      act(() => close.focus());
      expect(document.activeElement).toBe(close);

      act(() => {
        activateWithKey(close, key);
      });

      await waitFor(() => !(document.body.textContent ?? "").includes("Keyboard dismiss"));
      expect(document.body.textContent).not.toContain("Keyboard dismiss");
    }
  );
});

/**
 * #4812: sonner mounts a toast on a timer tick but applies a dismiss on
 * animation frames. When a frame runs before the mount timer — emulated here
 * by running frame callbacks as microtasks — a dismiss issued right after
 * `toast.loading` used to find nothing to remove and was lost, leaving the
 * loading toast (which has no close button) on screen for good.
 */
describe("ToastProvider dismiss before mount (#4812)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      queueMicrotask(() => cb(0));
      return 0;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    toast.dismiss();
    act(() => root.unmount());
    container.remove();
  });

  it("removes a loading toast dismissed before it mounted", async () => {
    render(<ToastProvider />);
    await act(async () => {
      const id = toast.loading("Instant work");
      await Promise.resolve();
      toast.dismiss(id);
    });

    await waitFor(() => !(document.body.textContent ?? "").includes("Instant work"));
    // Let every pending mount/dismiss settle, then confirm it stays gone.
    for (let i = 0; i < 10; i++) await tick();
    expect(document.querySelector('[data-sonner-toast][data-type="loading"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Instant work");
  });

  it("keeps a toast that reuses the id right after the dismiss", async () => {
    render(<ToastProvider />);
    await act(async () => {
      const id = toast.loading("Instant work");
      toast.dismiss(id);
      toast.error("Replacement error", { id });
    });

    await waitFor(() => (document.body.textContent ?? "").includes("Replacement error"));
    for (let i = 0; i < 10; i++) await tick();
    expect(document.body.textContent).toContain("Replacement error");
  });
});

describe("ToastProvider hotkey (#5316)", () => {
  let input: HTMLInputElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    input = document.createElement("input");
    document.body.appendChild(input);
  });

  afterEach(() => {
    toast.dismiss();
    act(() => root.unmount());
    container.remove();
    input.remove();
  });

  function press(init: KeyboardEventInit) {
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
      );
    });
  }

  async function showToast() {
    render(<ToastProvider />);
    act(() => {
      toast.error("Hotkey toast");
    });
    await waitFor(() => document.querySelector("[data-sonner-toaster]") !== null);
    input.focus();
    expect(document.activeElement).toBe(input);
  }

  it("leaves focus where it is on Alt+T, so a terminal keeps transpose-words", async () => {
    await showToast();
    press({ key: "t", code: "KeyT", altKey: true });
    expect(document.activeElement).toBe(input);
  });

  it("moves focus into the toast list on the configured chord", async () => {
    await showToast();
    const chord = toastHotkey();
    press({
      key: chord.includes("F8") ? "F8" : "t",
      code: chord.includes("F8") ? "F8" : "KeyT",
      ctrlKey: chord.includes("ctrlKey"),
      shiftKey: chord.includes("shiftKey"),
      altKey: chord.includes("altKey"),
      metaKey: chord.includes("metaKey"),
    });
    expect(document.activeElement).toBe(document.querySelector("[data-sonner-toaster]"));
  });
});

describe("ToastProvider stack offset (#5556)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    toast.dismiss();
    act(() => root.unmount());
    container.remove();
  });

  it("anchors the stack above the banner or a keep-clear element, 16px from other edges", async () => {
    render(<ToastProvider />);
    act(() => {
      toast.success("Connected");
    });
    await waitFor(() => document.querySelector("[data-sonner-toaster]") !== null);
    const toaster = document.querySelector("[data-sonner-toaster]") as HTMLElement;
    // BottomBannerRegion publishes --app-bottom-banner-inset (0px when no banner).
    for (const prefix of ["--offset", "--mobile-offset"]) {
      expect(toaster.style.getPropertyValue(`${prefix}-bottom`)).toBe(
        "calc(max(var(--app-bottom-banner-inset, 0px), var(--app-toast-avoid-inset, 0px)) + 16px)"
      );
      expect(toaster.style.getPropertyValue(`${prefix}-right`)).toBe("16px");
    }
  });
});

describe("ToastProvider stacking (#5618)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    toast.dismiss();
    act(() => root.unmount());
    container.remove();
  });

  it("lays toasts out expanded, each in its own slot, never drawn over each other", async () => {
    render(<ToastProvider />);
    act(() => {
      toast.success("Closed tab", { id: "first" });
      toast.info("Connect canceled", { id: "second" });
    });
    await waitFor(() => document.querySelectorAll("[data-sonner-toast]").length === 2);
    for (const el of document.querySelectorAll("[data-sonner-toast]")) {
      // Collapsed (data-expanded=false) back cards are where the older toast's
      // text showed through the newer one on the unstyled skin.
      expect(el.getAttribute("data-expanded")).toBe("true");
    }
  });
});

describe("ToastProvider docked over a tall dialog (#5715)", () => {
  const original = { width: window.innerWidth, height: window.innerHeight };
  let dialog: HTMLDivElement;

  /** A `lg` dialog at the 800x600 minimum window: no room above or beside it. */
  function openTallDialog() {
    dialog = document.createElement("div");
    dialog.setAttribute(TOAST_AVOID_ATTR, "");
    dialog.setAttribute("aria-modal", "true");
    dialog.getBoundingClientRect = () =>
      ({ left: 80, top: 24, right: 720, bottom: 576, width: 640, height: 552 }) as DOMRect;
    document.body.appendChild(dialog);
  }

  const shown = (text: string) => (document.body.textContent ?? "").includes(text);

  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", { value: 800, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    toast.dismiss();
    act(() => root.unmount());
    container.remove();
    dialog?.remove();
    Object.defineProperty(window, "innerWidth", { value: original.width, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: original.height, configurable: true });
  });

  it("shows errors compact at the top edge and defers success until the dialog closes", async () => {
    openTallDialog();
    render(<ToastProvider />);
    expect(document.documentElement.classList.contains(TOAST_DOCKED_CLASS)).toBe(true);
    act(() => {
      toast.success("Ran workflow");
      toast.error("Save failed");
    });
    await waitFor(() => shown("Save failed"));
    const toaster = document.querySelector("[data-sonner-toaster]") as HTMLElement;
    expect(toaster.getAttribute("data-y-position")).toBe("top");
    expect(toaster.getAttribute("data-x-position")).toBe("center");
    expect(toaster.style.getPropertyValue("--offset-top")).toBe("8px");
    expect(shown("Ran workflow")).toBe(false);

    act(() => dialog.remove());
    await waitFor(() => shown("Ran workflow"));
    expect(document.documentElement.classList.contains(TOAST_DOCKED_CLASS)).toBe(false);
    const after = document.querySelector("[data-sonner-toaster]") as HTMLElement;
    expect(after.getAttribute("data-y-position")).toBe("bottom");
    expect(shown("Save failed")).toBe(true);
  });

  it("dismisses a success toast already showing when the dialog opens (#5830)", async () => {
    render(<ToastProvider />);
    act(() => {
      toast.success("Connected");
      toast.error("Save failed");
    });
    await waitFor(() => shown("Connected"));

    act(() => openTallDialog());
    await waitFor(() => !shown("Connected"));

    // Old feedback never comes back beside the new decision; errors stay.
    act(() => dialog.remove());
    await tick(100);
    expect(shown("Connected")).toBe(false);
    expect(shown("Save failed")).toBe(true);
  });

  it("shows one toast at a time while docked", async () => {
    openTallDialog();
    render(<ToastProvider />);
    act(() => {
      toast.error("First failure", { id: "f1" });
      toast.error("Second failure", { id: "f2" });
    });
    await waitFor(() => document.querySelectorAll("[data-sonner-toast]").length > 0);
    await tick(100);
    const visible = Array.from(document.querySelectorAll("[data-sonner-toast]")).filter(
      (el) => el.getAttribute("data-visible") === "true"
    );
    expect(visible).toHaveLength(1);
  });
});
