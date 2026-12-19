/**
 * The sidebar's titles are headings (#6598): the view's title is an h2 inside
 * the complementary landmark, and each section header (Saved, Remote agents,
 * History, Schedules) is an h3 holding its disclosure button, so heading
 * navigation (VoiceOver rotor, NVDA `H`) can jump to "where am I". The test ids
 * and classes the harnesses key off stay where they were.
 *
 * The views that draw their own section titles follow the same pattern
 * (#6626): Network tools' Quick actions, Monitors and This computer are h3s
 * under the view's h2, each holding its disclosure button (#8162). The Plugins
 * view shows its one list with no section heading (#8162).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { checkA11y } from "@/test/axe";
import { withTooltip } from "@/test/tooltip";
import { SidebarSectionHeader } from "./SidebarSectionHeader";
import { NetworkToolsSidebar } from "@/components/NetworkTools/NetworkToolsSidebar";
import { PluginManagerView } from "@/components/Plugins/PluginManagerView";
import { useAppStore } from "@/store/appStore";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import type { InstalledPlugin } from "@/types/plugin";

vi.mock("@/hooks/useConnectAgent", () => ({ useConnectAgent: () => () => Promise.resolve() }));
vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/services/api", () => ({
  previewPlugin: vi.fn(),
  assessPluginTrust: vi.fn(),
  checkPluginUpdates: vi.fn(() => Promise.resolve([])),
  fetchPluginIndex: vi.fn(() =>
    Promise.resolve({ url: "https://idx", isDefault: true, signature: "verified", entries: [] })
  ),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

setupAgentsRegion();

/** The text of each h3 in the container, in document order. */
const h3s = () => [...container.querySelectorAll("h3")].map((h) => h.textContent);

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

describe("SidebarSectionHeader with a hint and actions (#6598, #7904)", () => {
  for (const arrayActions of [false, true]) {
    it(`is an h3 around the toggle (${arrayActions ? "responsive" : "plain"} actions)`, () => {
      act(() =>
        root.render(
          withTooltip(
            <SidebarSectionHeader
              title="Saved"
              collapse={{
                expanded: true,
                onToggle: () => {},
                controls: "saved",
                testId: "connection-list-group-toggle",
              }}
              actions={
                arrayActions ? (
                  [{ id: "new", label: "New", icon: null, onClick: () => {} }]
                ) : (
                  <button type="button">New</button>
                )
              }
              hint="Connections saved on this computer"
              data-testid="sidebar-group-header-connections"
            />
          )
        )
      );
      const heading = container.querySelector("h3");
      expect(heading?.textContent).toContain("Saved");
      expect(heading?.textContent).not.toContain("New");
      const toggle = heading?.querySelector('[data-testid="connection-list-group-toggle"]');
      expect(toggle?.tagName).toBe("BUTTON");
      expect(toggle?.getAttribute("aria-expanded")).toBe("true");
      expect(toggle?.getAttribute("aria-description")).toBe("Connections saved on this computer");
      expect(
        container.querySelector('[data-testid="sidebar-group-header-connections"]')
      ).not.toBeNull();
    });
  }

  it("has no axe violations", async () => {
    act(() =>
      root.render(
        <aside aria-label="Connections">
          <h2>Connections</h2>
          <SidebarSectionHeader
            title="Saved"
            collapse={{ expanded: false, onToggle: () => {}, controls: "saved" }}
          />
        </aside>
      )
    );
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});

describe("SidebarSectionHeader heading (#6598)", () => {
  it("is an h3 around a plain title", () => {
    act(() => root.render(<SidebarSectionHeader title="History" />));
    const heading = container.querySelector("h3");
    expect(heading?.textContent).toContain("History");
    expect(heading?.querySelector(".sidebar-section-header__title")).not.toBeNull();
  });

  it("is an h3 around a collapsible title's button, with the actions outside it", () => {
    act(() =>
      root.render(
        <SidebarSectionHeader
          title="Schedules"
          collapse={{ expanded: true, onToggle: () => {}, controls: "list", testId: "toggle" }}
          actions={<button type="button">Add</button>}
        />
      )
    );
    const heading = container.querySelector("h3")!;
    expect(heading.querySelector('[data-testid="toggle"]')?.tagName).toBe("BUTTON");
    expect(heading.textContent).not.toContain("Add");
    expect(container.querySelector(".sidebar-section-header__actions")?.textContent).toBe("Add");
  });

  it("has no axe violations", async () => {
    act(() =>
      root.render(
        <aside aria-label="Automations">
          <h2>Automations</h2>
          <SidebarSectionHeader
            title="Schedules"
            collapse={{ expanded: false, onToggle: () => {}, controls: "list" }}
          />
        </aside>
      )
    );
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});

describe("NetworkToolsSidebar section titles (#6626)", () => {
  async function renderView() {
    useAppStore.setState({ httpMonitors: [] });
    await act(async () =>
      root.render(
        withTooltip(
          <aside aria-label="Network tools">
            <h2>Network tools</h2>
            <NetworkToolsSidebar />
          </aside>
        )
      )
    );
    await act(async () => {
      await Promise.resolve();
    });
  }

  it("are h3s; the Monitors heading leaves its Refresh button outside", async () => {
    await renderView();
    expect(h3s()).toEqual(["Quick actions", "Monitors", "This computer"]);
    const refresh = container.querySelector('[data-testid="network-refresh-monitors"]');
    expect(refresh).not.toBeNull();
    expect(refresh?.closest("h3")).toBeNull();
    expect(
      container.querySelectorAll(".network-sidebar__section > .sidebar-section-header")
    ).toHaveLength(3);
  });

  it("has no axe violations", async () => {
    await renderView();
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});

describe("PluginManagerView headings (#6626, #8162)", () => {
  const installed: InstalledPlugin = {
    manifest: {
      id: "k8s",
      name: "Kubernetes Exec",
      version: "1.2.0",
      author: "author",
      description: "desc",
      license: "MIT",
      apiVersion: "1.0",
      platforms: ["macos"],
      permissions: ["terminal"],
      extensions: {
        terminalBackend: { connectionType: "k8s", displayName: "Kubernetes", configSchema: {} },
      },
    },
    state: "active",
    installedAt: 1767225600000,
  };

  async function renderView() {
    useAppStore.setState({ plugins: [installed] });
    await act(async () =>
      root.render(
        withTooltip(
          <aside aria-label="Plugins">
            <h2>Plugins</h2>
            <PluginManagerView />
          </aside>
        )
      )
    );
  }

  it("has no section heading over its one list (#8162)", async () => {
    await renderView();
    expect(container.querySelector("h3")).toBeNull();
  });

  it("has no axe violations", async () => {
    await renderView();
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});
