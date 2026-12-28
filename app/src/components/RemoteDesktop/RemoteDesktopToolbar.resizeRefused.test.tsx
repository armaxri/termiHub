/**
 * After the server refused to resize (#9768), the scaling control stops
 * claiming Match window: the tab hands it the mode really in effect, and the
 * toolbar draws the warning mark on it (the Files button's, #8477) and turns
 * Match window off with its reason (#9023), inline and in "More actions".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { offReasonOf } from "@/test/offReason";
import { SCALE_MODE_LABELS } from "@/types/remoteDesktop";
import { RemoteDesktopToolbar } from "./RemoteDesktopToolbar";
import { MAX_FIT_LEVEL } from "./toolbarFit";

const REASON = "This server can't change its screen size.";

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function render(resizeRefused: string | null, onScaleModeChange = vi.fn()) {
  act(() =>
    root.render(
      <RemoteDesktopToolbar
        host="desk.example"
        protocol="vnc"
        resolution={{ width: 1024, height: 768 }}
        viewOnly={false}
        scaleMode="fit"
        resizeRefused={resizeRefused}
        onSendCtrlAltDel={vi.fn()}
        onToggleClipboard={vi.fn()}
        onScaleModeChange={onScaleModeChange}
        onToggleFullscreen={vi.fn()}
        onDisconnect={vi.fn()}
      />
    )
  );
  return onScaleModeChange;
}

function press(el: HTMLElement | null, key: string) {
  if (!el) throw new Error(`no element for ${key}`);
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("RemoteDesktopToolbar — a server that refused to resize (#9768)", () => {
  it("draws no warning while the server follows the tab", () => {
    render(null);
    expect(q("remote-desktop-scale-warning")).toBeNull();
    press(q("remote-desktop-scale"), "Enter");
    expect(offReasonOf(row("remote-desktop-scale-match"))).toBeNull();
  });

  it("names the mode in effect with the warning mark", () => {
    render(REASON);
    const scale = q("remote-desktop-scale");
    expect(scale?.getAttribute("data-scale-mode")).toBe("fit");
    expect(scale?.textContent).toBe(SCALE_MODE_LABELS.fit);
    expect(scale?.getAttribute("aria-label")).toBe(`Scaling: ${SCALE_MODE_LABELS.fit}`);
    // The Files button's warning triangle, not a coloured dot (#8477).
    const mark = q("remote-desktop-scale-warning");
    expect(mark?.classList.contains("rd-toolbar__warning")).toBe(true);
    expect(mark?.querySelector("svg.lucide-triangle-alert")).not.toBeNull();
  });

  it("turns Match window off with the reason, and picking it does nothing", () => {
    const onChange = render(REASON);
    press(q("remote-desktop-scale"), "Enter");
    const match = row("remote-desktop-scale-match");
    expect(offReasonOf(match)).toBe(REASON);
    expect(row("remote-desktop-scale-fit")?.getAttribute("aria-checked")).toBe("true");
    act(() => match?.click());
    expect(onChange).not.toHaveBeenCalled();
    expect(offReasonOf(row("remote-desktop-scale-pixel"))).toBeNull();
  });

  describe("in the More actions menu of a narrow toolbar", () => {
    let scrollWidth: PropertyDescriptor | undefined;
    let clientWidth: PropertyDescriptor | undefined;

    beforeEach(() => {
      scrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth");
      clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
      Object.defineProperty(HTMLElement.prototype, "clientWidth", {
        configurable: true,
        get: () => 100,
      });
      Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
        configurable: true,
        get(this: HTMLElement) {
          if (this.dataset.testid !== "remote-desktop-toolbar") return 0;
          return Number(this.dataset.fit ?? 0) < MAX_FIT_LEVEL ? 200 : 100;
        },
      });
    });

    afterEach(() => {
      if (scrollWidth) Object.defineProperty(HTMLElement.prototype, "scrollWidth", scrollWidth);
      if (clientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidth);
    });

    it("names the mode in effect and turns Match window off with the reason", () => {
      render(REASON);
      expect(q("remote-desktop-scale")).toBeNull();
      press(q("remote-desktop-more"), "Enter");
      const scaling = row("remote-desktop-scale");
      expect(scaling?.getAttribute("data-scale-mode")).toBe("fit");
      expect(scaling?.getAttribute("aria-label")).toBe(`Scaling: ${SCALE_MODE_LABELS.fit}`);
      press(scaling, "ArrowRight");
      expect(offReasonOf(row("remote-desktop-scale-match"))).toBe(REASON);
    });
  });
});
