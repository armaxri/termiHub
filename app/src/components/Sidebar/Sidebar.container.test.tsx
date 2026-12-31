/**
 * Container-level tests for `Sidebar` (issue #2953).
 *
 * `Sidebar` is a thin multi-store container: it reads `sidebarView` and
 * `sidebarCollapsed` from the app store and switches which panel subcomponent
 * renders. Each panel (ConnectionList, FileBrowser, ServicesSidebar, …) reads
 * many stores of its own, which is why the container had no test — a full
 * mount pulled in every store at once.
 *
 * The seam here is narrow, so instead of a brittle mega-mock we stub the ten
 * panel subcomponents with inert markers and drive the real app store. That
 * lets us assert the container's own behavior deterministically: the
 * collapsed short-circuit, the header title per view, and — the core contract —
 * that exactly the one panel matching the active `sidebarView` renders and no
 * other. The `data-testid="sidebar"` hook and the optional `width` style are
 * pinned too, since layout code depends on them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore, type SidebarView } from "@/store/appStore";
import { Sidebar } from "./Sidebar";
import { getByRole } from "@/test/accessibleRoles";
import { seedLayoutState } from "@/test/layoutState";

// Stub every panel subcomponent with an inert marker so the container mounts
// without dragging in each panel's own store dependencies. The specifier paths
// must match Sidebar.tsx exactly (mix of relative + `@/` alias imports). The
// marker element is inlined per factory because `vi.mock` is hoisted above any
// top-level helper.
vi.mock("./ConnectionList", async () => {
  // Says which variant a first-use empty's first step takes in here (#9989).
  const { useSidebarFirstStepVariant } = await import("@/components/ui");
  return {
    ConnectionList: () => (
      <div data-testid="panel-connections" data-first-step={useSidebarFirstStepVariant()} />
    ),
  };
});
vi.mock("./FileBrowser", () => ({ FileBrowser: () => <div data-testid="panel-files" /> }));
vi.mock("@/components/WorkspaceSidebar", () => ({
  WorkspaceSidebar: () => <div data-testid="panel-workspaces" />,
}));
vi.mock("@/components/AutomationSidebar", () => ({
  AutomationSidebar: () => <div data-testid="panel-automations" />,
}));
vi.mock("@/components/RecentSessionsSidebar", () => ({
  RecentSessionsSidebar: () => <div data-testid="panel-recent-sessions" />,
}));
vi.mock("@/components/NetworkTools/NetworkToolsSidebar", () => ({
  NetworkToolsSidebar: () => <div data-testid="panel-network-tools" />,
}));
vi.mock("@/components/ServicesSidebar", () => ({
  ServicesSidebar: () => <div data-testid="panel-services" />,
}));
vi.mock("@/components/Plugins", () => ({
  PluginManagerView: () => <div data-testid="panel-plugins" />,
}));

/** Every view value paired with the panel marker it must render, and its header title. */
const VIEWS: ReadonlyArray<{ view: SidebarView; panelTestid: string; title: string }> = [
  { view: "connections", panelTestid: "panel-connections", title: "Connections" },
  { view: "files", panelTestid: "panel-files", title: "File browser" },
  { view: "services", panelTestid: "panel-services", title: "Services" },
  { view: "workspaces", panelTestid: "panel-workspaces", title: "Workspaces" },
  { view: "automations", panelTestid: "panel-automations", title: "Automations" },
  { view: "network-tools", panelTestid: "panel-network-tools", title: "Network tools" },
  { view: "recent-sessions", panelTestid: "panel-recent-sessions", title: "Recent sessions" },
  { view: "plugins", panelTestid: "panel-plugins", title: "Plugins" },
];

const ALL_PANEL_TESTIDS = VIEWS.map((v) => v.panelTestid);

let container: HTMLDivElement;
let root: Root;

function renderSidebar(props: { width?: number } = {}): void {
  act(() => {
    root.render(<Sidebar {...props} />);
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Sidebar container (#2953)", () => {
  it("renders nothing when the sidebar is collapsed", () => {
    act(() => {
      useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: true });
    });
    renderSidebar();

    expect(container.querySelector('[data-testid="sidebar"]')).toBeNull();
    // No panel leaks through the collapse short-circuit either.
    for (const testid of ALL_PANEL_TESTIDS) {
      expect(container.querySelector(`[data-testid="${testid}"]`)).toBeNull();
    }
  });

  it("renders the sidebar shell (header + content) when expanded", () => {
    act(() => {
      useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
    });
    renderSidebar();

    expect(container.querySelector('[data-testid="sidebar"]')).not.toBeNull();
    expect(container.querySelector(".sidebar__header")).not.toBeNull();
    expect(container.querySelector(".sidebar__content")).not.toBeNull();
  });

  for (const { view, panelTestid, title } of VIEWS) {
    it(`renders only the ${view} panel and its title for sidebarView="${view}"`, () => {
      act(() => {
        useAppStore.setState({ sidebarView: view, sidebarCollapsed: false });
      });
      renderSidebar();

      // The matching panel renders.
      expect(container.querySelector(`[data-testid="${panelTestid}"]`)).not.toBeNull();

      // Every other panel stays out of the DOM (mutually exclusive switch).
      for (const other of ALL_PANEL_TESTIDS) {
        if (other === panelTestid) continue;
        expect(container.querySelector(`[data-testid="${other}"]`)).toBeNull();
      }

      // The header shows the view's human title.
      const titleEl = container.querySelector(".sidebar__title");
      expect(titleEl?.textContent).toBe(title);
      // One section-label look (#6156).
      expect(titleEl?.classList.contains("ui-section-label")).toBe(true);
      // A level-2 heading, so heading navigation finds the view (#6598).
      expect(titleEl?.tagName).toBe("H2");
      expect(titleEl?.getAttribute("data-testid")).toBe("sidebar-title");
    });
  }

  it("reacts to a live sidebarView change without remounting the shell", () => {
    act(() => {
      useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
    });
    renderSidebar();
    expect(container.querySelector('[data-testid="panel-connections"]')).not.toBeNull();

    act(() => {
      useAppStore.setState({ sidebarView: "automations" });
    });

    expect(container.querySelector('[data-testid="panel-connections"]')).toBeNull();
    expect(container.querySelector('[data-testid="panel-automations"]')).not.toBeNull();
    expect(container.querySelector(".sidebar__title")?.textContent).toBe("Automations");
  });

  it("collapses live when sidebarCollapsed flips to true", () => {
    act(() => {
      useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false });
    });
    renderSidebar();
    expect(container.querySelector('[data-testid="sidebar"]')).not.toBeNull();

    act(() => {
      useAppStore.setState({ sidebarCollapsed: true });
    });
    expect(container.querySelector('[data-testid="sidebar"]')).toBeNull();
  });

  it("applies an explicit width to the sidebar element and omits the style when unset", () => {
    act(() => {
      useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
    });
    renderSidebar({ width: 320 });

    const el = container.querySelector<HTMLDivElement>('[data-testid="sidebar"]');
    expect(el?.style.width).toBe("320px");

    // Re-render with no width: the inline width must not be set.
    renderSidebar({});
    const elNoWidth = container.querySelector<HTMLDivElement>('[data-testid="sidebar"]');
    expect(elNoWidth?.style.width).toBe("");
  });
});

describe("Sidebar landmark (#4351)", () => {
  it("is a complementary landmark named after the active view", () => {
    act(() => {
      useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false });
    });
    renderSidebar();
    const aside = getByRole("complementary", "Services", container);
    expect(aside).toBe(container.querySelector('[data-testid="sidebar"]'));

    act(() => {
      useAppStore.setState({ sidebarView: "automations" });
    });
    expect(getByRole("complementary", "Automations", container)).toBe(aside);
  });
});

describe("one primary on screen (#9989)", () => {
  const firstStep = () =>
    container.querySelector('[data-testid="panel-connections"]')?.getAttribute("data-first-step");

  it("shows every view's first step as secondary while the window shows its empty state", () => {
    seedLayoutState({
      rootPanel: { type: "leaf", id: "leaf", tabs: [], activeTabId: null },
      activePanelId: "leaf",
    });
    act(() => useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false }));
    renderSidebar();
    expect(firstStep()).toBe("secondary");
  });

  it("gives the primary back once the window holds a tab", () => {
    seedLayoutState({
      rootPanel: {
        type: "leaf",
        id: "leaf",
        tabs: [
          {
            id: "t1",
            sessionId: null,
            title: "zsh",
            connectionType: "local",
            contentType: "terminal",
            config: { type: "local", config: {} },
            panelId: "leaf",
            isActive: true,
          },
        ],
        activeTabId: "t1",
      },
      activePanelId: "leaf",
    } as Parameters<typeof seedLayoutState>[0]);
    act(() => useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false }));
    renderSidebar();
    expect(firstStep()).toBe("primary");
  });
});
