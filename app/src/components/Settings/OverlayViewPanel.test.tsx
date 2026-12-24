import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { OverlayViewPanel } from "./OverlayViewPanel";
import { withTooltip } from "@/test/tooltip";

// Mock storage and API modules (required by appStore + About/Update children)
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

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/api", () => ({
  getAppInfo: vi.fn(() => Promise.resolve({ version: "1.2.3", gitHash: "abcdef1" })),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  getDefaultShell: vi.fn(() => Promise.resolve(null)),
  listAgentSessions: vi.fn(() => Promise.resolve([])),
  getCredentialStoreStatus: vi.fn(() => Promise.resolve({ mode: "none", status: "unavailable" })),
  setUpdateAutoCheck: vi.fn(),
}));

vi.mock("@/services/openExternalUrl", () => ({
  openExternalUrl: vi.fn(() => Promise.resolve()),
}));

import { useAppStore } from "@/store/appStore";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function renderPanel() {
  await act(async () => {
    root.render(withTooltip(<OverlayViewPanel />));
  });
}

describe("OverlayViewPanel", () => {
  beforeEach(() => {
    useAppStore.setState({ ...useAppStore.getInitialState() });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders nothing when no overlay view is active", async () => {
    await renderPanel();
    expect(query("overlay-view")).toBeNull();
  });

  it("renders the About view in a modal when active", async () => {
    act(() => {
      useAppStore.setState({ overlayView: "about" });
    });
    await renderPanel();

    expect(query("overlay-view")).not.toBeNull();
    expect(query("about-settings")).not.toBeNull();
  });

  it.each(["about", "updates"] as const)(
    "shows the %s title once: the dialog title, no inner heading (#8409)",
    async (view) => {
      act(() => {
        useAppStore.setState({ overlayView: view });
      });
      await renderPanel();
      expect(query("overlay-view")!.querySelector(".settings-section__heading")).toBeNull();
    }
  );

  it("closes the overlay when the modal close button is clicked", async () => {
    act(() => {
      useAppStore.setState({ overlayView: "about" });
    });
    await renderPanel();

    const closeBtn = query("modal-close");
    expect(closeBtn).not.toBeNull();
    act(() => {
      closeBtn!.click();
    });

    expect(useAppStore.getState().overlayView).toBeNull();
  });
});
