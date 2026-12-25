/**
 * The tabs of other windows and the show-tab request (#8683): the places a
 * window lists for another window's report, and how the owning window finds
 * the tab a request names.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import { getComposedLayout } from "@/store/layoutHelpers";
import { getActiveTab } from "@/store/appStore";
import { getActiveTabGroupId } from "@/store/layoutSelectors";
import { seedTwoGroupLayout, terminalTab } from "@/test/openTabsLayout";
import type { PanelNode } from "@/types/terminal";
import type { ComposedLayoutState } from "./layoutBridge";
import type { SavedConnection } from "@/types/connection";
import type { WindowLayoutReport } from "@/types/generated/WindowLayoutReport";
import { handleShowTabRequest } from "@/utils/showTabInWindow";
import { otherWindowTabPlaces, resolveShowTab } from "./otherWindowTabs";

function conn(id: string, name: string): SavedConnection {
  return { id, name, folderId: null, config: { type: "ssh", config: { host: `${id}.example` } } };
}

const CONNECTIONS = [conn("c-prod", "prod"), conn("c-db", "Database")];

const REPORT: WindowLayoutReport = {
  label: "win-3",
  activeGroupIndex: 0,
  tabGroups: [
    { name: "Ops", layout: { type: "leaf", tabs: [{ connectionRef: "c-prod" }] } },
    {
      name: "Lab",
      layout: {
        type: "split",
        direction: "horizontal",
        children: [
          { type: "leaf", tabs: [] },
          { type: "leaf", tabs: [{ connectionRef: "c-db", title: "db shell" }] },
        ],
      },
    },
  ],
};

beforeEach(() => {
  useAppStore.setState({ ...useAppStore.getInitialState(), windowLabel: "main" });
  seedTwoGroupLayout();
});

describe("otherWindowTabPlaces", () => {
  it("lists every tab of the other windows with its window, group and panel", () => {
    const places = otherWindowTabPlaces(
      [{ label: "main", activeGroupIndex: 0, tabGroups: [] }, REPORT],
      "main",
      CONNECTIONS,
      "zsh"
    );
    expect(places.map((p) => [p.title, p.where])).toEqual([
      ["prod", "Window 3 · Ops"],
      ["db shell", "Window 3 · Lab · Right panel"],
    ]);
    expect(places.every((p) => !p.current)).toBe(true);
    expect(places[1].tab.connectionId).toBe("c-db");
    expect(places[1].window).toEqual({
      label: "win-3",
      name: "Window 3",
      target: {
        groupIndex: 1,
        panelIndex: 1,
        tabIndex: 0,
        title: "db shell",
        connectionId: "c-db",
      },
    });
  });

  it("lists nothing for this window's own report", () => {
    expect(otherWindowTabPlaces([REPORT], "win-3", CONNECTIONS, "zsh")).toEqual([]);
  });
});

describe("resolveShowTab", () => {
  const layout = () => getComposedLayout(useAppStore.getState());

  it("finds the tab at the reported place", () => {
    const target = {
      groupIndex: 0,
      panelIndex: 0,
      tabIndex: 1,
      title: "prod",
      connectionId: "c-prod",
    };
    expect(resolveShowTab(layout(), target, CONNECTIONS)).toBe("prod");
  });

  it("finds a tab that moved since the report by its title and connection", () => {
    const target = {
      groupIndex: 0,
      panelIndex: 1,
      tabIndex: 0,
      title: "prod",
      connectionId: "c-prod",
    };
    expect(resolveShowTab(layout(), target, CONNECTIONS)).toBe("prod");
  });

  it("falls back to the connection's open session when the title changed", () => {
    const target = {
      groupIndex: 0,
      panelIndex: 0,
      tabIndex: 0,
      title: "old",
      connectionId: "c-db",
    };
    expect(resolveShowTab(layout(), target, CONNECTIONS)).toBe("db");
  });

  it("is null for a tab that is gone", () => {
    const target = { groupIndex: 5, panelIndex: 0, tabIndex: 0, title: "gone" };
    expect(resolveShowTab(layout(), target, CONNECTIONS)).toBeNull();
  });

  it("finds the tab holding a session", () => {
    const tab = { ...terminalTab("db", "prod-db", "p-lab", "c-db"), sessionId: "sess-db" };
    const root: PanelNode = { type: "leaf", id: "p-lab", tabs: [tab], activeTabId: "db" };
    const withSession: ComposedLayoutState = {
      rootPanel: root,
      activePanelId: "p-lab",
      activeTabGroupId: "g",
      tabGroups: [{ id: "g", name: "G", rootPanel: root, activePanelId: "p-lab" }],
    };
    expect(resolveShowTab(withSession, { sessionId: "sess-db" }, CONNECTIONS)).toBe("db");
    expect(resolveShowTab(withSession, { sessionId: "other" }, CONNECTIONS)).toBeNull();
  });
});

describe("handleShowTabRequest", () => {
  it("shows the tab when the request names this window", () => {
    handleShowTabRequest({
      label: "main",
      target: { groupIndex: 1, panelIndex: 0, tabIndex: 0, title: "prod-db", connectionId: "c-db" },
    });
    expect(getActiveTabGroupId()).toBe("g-lab");
    expect(getActiveTab(useAppStore.getState())?.id).toBe("db");
  });

  it("ignores a request for another window", () => {
    handleShowTabRequest({
      label: "win-2",
      target: { groupIndex: 1, panelIndex: 0, tabIndex: 0, title: "prod-db" },
    });
    expect(getActiveTabGroupId()).toBe("g-main");
  });
});
