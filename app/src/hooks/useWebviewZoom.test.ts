import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
}));

import { useAppStore } from "@/store/appStore";
import { FLOATING_UNZOOM_VAR, FLOATING_ZOOM_VAR, useWebviewZoom } from "./useWebviewZoom";

function ZoomHarness() {
  useWebviewZoom();
  return null;
}

describe("useWebviewZoom", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    useAppStore.setState(useAppStore.getInitialState());
    document.documentElement.style.zoom = "";
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.documentElement.style.zoom = "";
  });

  it("does not set CSS zoom at default zoom level (1.0)", () => {
    act(() => {
      root = createRoot(container);
      root.render(createElement(ZoomHarness));
    });
    expect(document.documentElement.style.zoom).toBe("");
  });

  it("sets CSS zoom after zoomIn", () => {
    act(() => {
      root = createRoot(container);
      root.render(createElement(ZoomHarness));
    });
    act(() => {
      useAppStore.getState().zoomIn();
    });
    expect(document.documentElement.style.zoom).toBe("1.1");
  });

  it("sets CSS zoom after zoomOut", () => {
    act(() => {
      root = createRoot(container);
      root.render(createElement(ZoomHarness));
    });
    act(() => {
      useAppStore.getState().zoomOut();
    });
    expect(document.documentElement.style.zoom).toBe("0.91");
  });

  it("clears CSS zoom after zoomReset", () => {
    act(() => {
      root = createRoot(container);
      root.render(createElement(ZoomHarness));
    });
    act(() => {
      useAppStore.getState().zoomIn();
      useAppStore.getState().zoomIn();
    });
    act(() => {
      useAppStore.getState().zoomReset();
    });
    expect(document.documentElement.style.zoom).toBe("");
  });

  it("clears CSS zoom on unmount", () => {
    act(() => {
      root = createRoot(container);
      root.render(createElement(ZoomHarness));
    });
    act(() => {
      useAppStore.getState().zoomIn();
    });
    expect(document.documentElement.style.zoom).toBe("1.1");
    act(() => root.unmount());
    expect(document.documentElement.style.zoom).toBe("");
  });

  describe("floating surface compensation (#8722)", () => {
    const rootVar = (name: string) => document.documentElement.style.getPropertyValue(name);

    /** Probe rects as an engine reports them: viewport px, scaled by the root zoom. */
    function mockZoomedRects() {
      return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
        this: HTMLElement
      ) {
        const zoom = Number(document.documentElement.style.zoom) || 1;
        const width = parseFloat(this.style.width) * zoom;
        return DOMRect.fromRect({ x: 0, y: 0, width, height: 0 });
      });
    }

    afterEach(() => {
      vi.restoreAllMocks();
      document.documentElement.style.removeProperty(FLOATING_ZOOM_VAR);
      document.documentElement.style.removeProperty(FLOATING_UNZOOM_VAR);
    });

    it("publishes the measured zoom and its inverse for ui.css", () => {
      mockZoomedRects();
      act(() => {
        root = createRoot(container);
        root.render(createElement(ZoomHarness));
      });
      act(() => {
        useAppStore.setState({ zoomLevel: 1.25 });
      });
      expect(rootVar(FLOATING_ZOOM_VAR)).toBe("1.25");
      expect(rootVar(FLOATING_UNZOOM_VAR)).toBe("0.8");
      // The probe is gone again.
      expect(document.body.children).toHaveLength(1);
    });

    it("publishes nothing at 100 % or where rects stay in layout px", () => {
      act(() => {
        root = createRoot(container);
        root.render(createElement(ZoomHarness));
      });
      expect(rootVar(FLOATING_ZOOM_VAR)).toBe("");
      // jsdom has no layout: rects are 0 wide, so there is nothing to undo.
      act(() => {
        useAppStore.setState({ zoomLevel: 1.25 });
      });
      expect(document.documentElement.style.zoom).toBe("1.25");
      expect(rootVar(FLOATING_ZOOM_VAR)).toBe("");
      expect(rootVar(FLOATING_UNZOOM_VAR)).toBe("");
    });

    it("clears the compensation on reset and on unmount", () => {
      mockZoomedRects();
      act(() => {
        root = createRoot(container);
        root.render(createElement(ZoomHarness));
      });
      act(() => {
        useAppStore.setState({ zoomLevel: 1.5 });
      });
      expect(rootVar(FLOATING_ZOOM_VAR)).toBe("1.5");
      act(() => {
        useAppStore.getState().zoomReset();
      });
      expect(rootVar(FLOATING_ZOOM_VAR)).toBe("");
      act(() => {
        useAppStore.setState({ zoomLevel: 1.5 });
      });
      act(() => root.unmount());
      expect(rootVar(FLOATING_ZOOM_VAR)).toBe("");
      expect(rootVar(FLOATING_UNZOOM_VAR)).toBe("");
      root = createRoot(container);
    });
  });
});
