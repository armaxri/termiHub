/**
 * #6585: the connection tree must not re-render every row, nor re-split every
 * name against all its siblings, on each render. A change to one row
 * (selecting it, focusing its tab) re-renders that row only, and a level's
 * names are split once for the whole level.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getActivePanelId } from "@/store/layoutSelectors";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import { flushAsync } from "@/test/flushAsync";
import * as middleTruncation from "@/utils/middleTruncation";
import type { SavedConnection, ConnectionFolder, RemoteAgentDefinition } from "@/types/connection";

/** Renders of each connection row, by its test id. */
const rowRenders = new Map<string, number>();

vi.mock("./TreeRow", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./TreeRow")>();
  const CountedTreeItemRow = React.forwardRef<
    HTMLButtonElement,
    React.ComponentProps<typeof actual.TreeItemRow>
  >(function CountedTreeItemRow(props, ref) {
    if (props.testId) rowRenders.set(props.testId, (rowRenders.get(props.testId) ?? 0) + 1);
    return React.createElement(actual.TreeItemRow, { ...props, ref });
  });
  return { ...actual, TreeItemRow: CountedTreeItemRow };
});

vi.mock("@/utils/middleTruncation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/middleTruncation")>();
  return {
    ...actual,
    splitNameAmongSiblings: vi.fn(actual.splitNameAmongSiblings),
    splitNamesAmongSiblings: vi.fn(actual.splitNamesAmongSiblings),
  };
});

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
  deleteConnectionFromBackend: vi.fn(() => Promise.resolve()),
  stopPersistentSession: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

vi.mock("./AgentNode", () => ({
  AgentNode: ({ agent }: { agent: RemoteAgentDefinition }) =>
    React.createElement("div", { "data-testid": `agent-node-${agent.id}` }),
}));

/** Rows in the large folder: enough that a per-row re-render would show. */
const N = 300;

function connection(id: string, folderId: string | null): SavedConnection {
  return {
    id,
    // Names sharing a long start, so each is cut against its siblings.
    name: `Kubernetes exec for the Frankfurt production cluster ${id}`,
    folderId,
    config: { type: "local", config: {} } as SavedConnection["config"],
  };
}

const FOLDER: ConnectionFolder = { id: "f", name: "Clusters", parentId: null, isExpanded: true };

setupConnectionsRegion();
setupSettingsRegion();

const LOCAL = { type: "local", config: {} };

describe("ConnectionList — render cost of the tree (#6585)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedSettings({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: false,
      fileBrowserEnabled: false,
      experimentalFeaturesEnabled: false,
    });
    seedConnectionsRegion({
      folders: [FOLDER],
      connections: [
        ...Array.from({ length: N }, (_, i) => connection(`c${i}`, "f")),
        connection("root-a", null),
        connection("root-b", null),
      ],
    });
    vi.mocked(middleTruncation.splitNameAmongSiblings).mockClear();
    vi.mocked(middleTruncation.splitNamesAmongSiblings).mockClear();
    await act(async () => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      );
    });
    await flushAsync();
    rowRenders.clear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  /** The rows that re-rendered since the last `rowRenders.clear()`. */
  const rerendered = () => [...rowRenders.keys()].sort();

  const row = (id: string) =>
    container.querySelector(`[data-testid="connection-item-${id}"]`) as HTMLElement;

  it("renders every row", () => {
    expect(container.querySelectorAll('[data-testid^="connection-item-"]').length).toBe(N + 2);
  });

  it("re-renders only the clicked row when selecting one row", () => {
    act(() => row("c7").click());
    expect(row("c7").classList.contains("connection-tree__item--selected")).toBe(true);
    expect(rerendered()).toEqual(["connection-item-c7"]);
  });

  it("re-renders only the two rows whose selection changes", () => {
    act(() => row("c7").click());
    rowRenders.clear();
    act(() => row("c42").click());
    expect(rerendered()).toEqual(["connection-item-c42", "connection-item-c7"]);
  });

  it("re-renders at most two rows when the active tab moves to another connection", () => {
    let first = "";
    act(() => {
      first = useAppStore.getState().addTab("one", "local", LOCAL, { connectionId: "c3" });
    });
    act(() => {
      useAppStore.getState().addTab("two", "local", LOCAL, { connectionId: "c9" });
    });
    rowRenders.clear();
    act(() => useAppStore.getState().setActiveTab(first, getActivePanelId() as string));
    expect(row("c3").classList.contains("connection-tree__item--selected")).toBe(true);
    expect(rerendered().length).toBeLessThanOrEqual(2);
    expect(rerendered()).toEqual(["connection-item-c3", "connection-item-c9"]);
  });

  it("splits each level's names once, never per row against every sibling", () => {
    // Two levels (the root and the folder): one level split each, and no
    // row compares its name with all its siblings.
    expect(middleTruncation.splitNameAmongSiblings).not.toHaveBeenCalled();
    expect(middleTruncation.splitNamesAmongSiblings).toHaveBeenCalledTimes(2);
    const sizes = vi
      .mocked(middleTruncation.splitNamesAmongSiblings)
      .mock.calls.map(([names]) => names.length)
      .sort((a, b) => a - b);
    // The root shows the folder and its two connections; the folder its N rows.
    expect(sizes).toEqual([3, N]);
  });

  it("does not split again when a re-render leaves the names alone", () => {
    vi.mocked(middleTruncation.splitNamesAmongSiblings).mockClear();
    act(() => row("c7").click());
    act(() => row("c8").click());
    expect(middleTruncation.splitNamesAmongSiblings).not.toHaveBeenCalled();
    expect(middleTruncation.splitNameAmongSiblings).not.toHaveBeenCalled();
  });

  it("still cuts each name against its siblings", () => {
    const tail = row("c7").querySelector(".ui-truncate__tail")?.textContent;
    expect(tail).toBe(
      middleTruncation.splitNameAmongSiblings(
        connection("c7", "f").name,
        Array.from({ length: N }, (_, i) => connection(`c${i}`, "f").name)
      ).tail
    );
  });
});
