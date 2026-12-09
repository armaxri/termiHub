/**
 * #7018: a render throw in the sidebar, an overlay view or a dialog is caught
 * by that region's own boundary. The region shows the shared crash screen and
 * the terminal panels next to it stay mounted: the root boundary never trips.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ErrorBoundary } from "@/components/ui";
import { Sidebar } from "@/components/Sidebar/Sidebar";
import { OverlayViewPanel } from "@/components/Settings/OverlayViewPanel";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { DialogLayerErrorBoundary } from "./DialogLayerErrorBoundary";

const crash = vi.hoisted(() => ({ sidebar: true, overlay: true }));

/** Throws while rendering when `when()` is true: a crashing view. */
function crashing(name: string, when: () => boolean) {
  return function Crashing(): React.ReactElement {
    if (when()) throw new Error(`${name} blew up`);
    return <div data-testid={`${name}-ok`}>{name}</div>;
  };
}

vi.mock("@/components/Sidebar/ConnectionList", () => ({
  ConnectionList: crashing("connections", () => crash.sidebar),
}));
vi.mock("@/components/Sidebar/FileBrowser", () => ({ FileBrowser: () => null }));
vi.mock("@/components/WorkspaceSidebar", () => ({ WorkspaceSidebar: () => null }));
vi.mock("@/components/AutomationSidebar", () => ({ AutomationSidebar: () => null }));
vi.mock("@/components/RecentSessionsSidebar", () => ({ RecentSessionsSidebar: () => null }));
vi.mock("@/components/NetworkTools/NetworkToolsSidebar", () => ({
  NetworkToolsSidebar: () => null,
}));
vi.mock("@/components/ServicesSidebar", () => ({ ServicesSidebar: () => null }));
vi.mock("@/components/Plugins", () => ({ PluginManagerView: () => null }));
vi.mock("@/components/Settings/AboutSettings", () => ({
  AboutSettings: crashing("about", () => crash.overlay),
}));
vi.mock("@/components/Settings/UpdateSettings", () => ({ UpdateSettings: () => null }));
vi.mock("@/utils/frontendLog", () => ({ frontendError: vi.fn(), frontendLog: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
let errorSpy: ReturnType<typeof vi.spyOn>;
const panelUnmounted = vi.fn();

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** A live terminal panel: it must never unmount when a region next to it crashes. */
function Panel(): React.ReactElement {
  React.useEffect(() => panelUnmounted, []);
  return <div data-testid="live-panel">prod-db</div>;
}

/** The app shape that matters: a root boundary around a region and a panel. */
function renderWithPanel(region: React.ReactNode) {
  act(() => {
    root.render(
      withTooltip(
        <ErrorBoundary fallback={() => <div data-testid="root-fallback" />}>
          {region}
          <Panel />
        </ErrorBoundary>
      )
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  crash.sidebar = true;
  crash.overlay = true;
  panelUnmounted.mockReset();
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false, overlayView: null });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  errorSpy.mockRestore();
});

function expectPanelsAlive(): void {
  expect(byId("root-fallback")).toBeNull();
  expect(byId("live-panel")).not.toBeNull();
  expect(panelUnmounted).not.toHaveBeenCalled();
}

describe("sidebar boundary", () => {
  it("shows the crash screen in the sidebar and leaves the panels mounted", () => {
    renderWithPanel(<Sidebar />);

    const screen = byId("sidebar-crash")!;
    expect(screen.textContent).toContain("The Connections sidebar crashed");
    expect(screen.textContent).toContain("connections blew up");
    // The sidebar frame (its title) survives; only the view's content is replaced.
    expect(byId("sidebar-title")!.textContent).toBe("Connections");
    expectPanelsAlive();
  });

  it("retries the view in place", () => {
    renderWithPanel(<Sidebar />);
    crash.sidebar = false;
    act(() => byId("sidebar-crash-action")!.click());
    expect(byId("connections-ok")).not.toBeNull();
    expect(byId("sidebar-crash")).toBeNull();
  });

  it("clears the crash when the user switches to another view", () => {
    renderWithPanel(<Sidebar />);
    act(() => useAppStore.setState({ sidebarView: "files" }));
    expect(byId("sidebar-crash")).toBeNull();
    expectPanelsAlive();
  });
});

describe("overlay view boundary", () => {
  it("names the crashed view and leaves the panels mounted", () => {
    useAppStore.setState({ overlayView: "about" });
    renderWithPanel(<OverlayViewPanel />);

    const screen = byId("overlay-view-crash")!;
    expect(screen.textContent).toContain("The About termiHub view crashed");
    expect(byId("overlay-view")).not.toBeNull();
    expectPanelsAlive();
  });
});

describe("dialog layer boundary", () => {
  const Dialog = crashing("dialog", () => true);

  it("shows the crash in a dialog of its own and leaves the panels mounted", () => {
    renderWithPanel(
      <DialogLayerErrorBoundary>
        <Dialog />
      </DialogLayerErrorBoundary>
    );

    expect(byId("dialog-crash-modal")!.textContent).toContain("A dialog crashed");
    expect(byId("dialog-crash-message")!.textContent).toBe("dialog blew up");
    expect(byId("dialog-crash-report")).not.toBeNull();
    expect(byId("dialog-crash-export")).not.toBeNull();
    expectPanelsAlive();
  });
});
