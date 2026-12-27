/**
 * #6623: the agent tree must not re-render every saved-connection row on each
 * render. Selecting a row, or moving the roving focus, re-renders the rows
 * whose state changes only; a drag still carries the current selection.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode, bucketAgentTree } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";

/** Renders of each definition row, by its test id. */
const rowRenders = new Map<string, number>();
/** The latest drag data each definition row registered, by draggable id. */
const dragData = new Map<string, Record<string, unknown>>();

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

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

const ATTRIBUTES = {};
const LISTENERS = {};
const setNodeRef = () => {};

vi.mock("@dnd-kit/core", () => ({
  useDraggable: ({ id, data }: { id: string; data: Record<string, unknown> }) => {
    dragData.set(id, data);
    return { attributes: ATTRIBUTES, listeners: LISTENERS, setNodeRef, isDragging: false };
  },
  useDroppable: () => ({ setNodeRef, isOver: false }),
  useDndContext: () => ({ active: null }),
  useDndMonitor: () => {},
}));

vi.mock("@dnd-kit/utilities", () => ({
  CSS: { Transform: { toString: () => "" } },
}));

vi.mock("@/services/api", () => ({
  removeCredential: vi.fn(() => Promise.resolve()),
  storeCredential: vi.fn(() => Promise.resolve()),
  cancelConnectAgent: vi.fn(() => Promise.resolve()),
  listAgentConnections: vi.fn(() => Promise.resolve({ connections: [], folders: [] })),
  saveAgentDefinition: vi.fn(),
  updateAgentDefinition: vi.fn(),
  deleteAgentDefinition: vi.fn(() => Promise.resolve()),
  createAgentFolder: vi.fn(),
  updateAgentFolder: vi.fn(),
  deleteAgentFolder: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/hooks/useDesktopVersion", () => ({ useDesktopVersion: () => "1.4.0" }));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));
vi.mock("@/components/AgentUpdateBanner", () => ({
  useAgentUpdateStrip: () => ({ element: null, text: undefined, steps: [], onStep: () => {} }),
  useAgentUpdateMarker: () => null,
}));
// The row menu's "…" button imports its Tooltip directly (#7966).
vi.mock("@/components/ui/Tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/Tooltip")>()),
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, Tooltip: ({ children }: { children: React.ReactNode }) => children };
});

const AGENT_ID = "agent-render-count";
/** Rows in the large folder: enough that a per-row re-render would show. */
const N = 300;

const AGENT: RemoteAgentDefinition = {
  id: AGENT_ID,
  name: "Build box",
  config: { host: "build.example.com", port: 22, username: "ci", authMethod: "agent" },
  connectionState: "connected",
  isExpanded: true,
  agentSettings: DEFAULT_AGENT_SETTINGS,
};

function def(id: string, folderId: string | null): AgentDefinitionInfo {
  return { id, name: `Shell ${id}`, sessionType: "shell", config: {}, persistent: false, folderId };
}

const FOLDERS: AgentFolderInfo[] = [
  { id: "f", name: "Clusters", parentId: null, isExpanded: true },
  { id: "g", name: "Nested", parentId: "f", isExpanded: true },
];

setupAgentsRegion();

describe("AgentNode — render cost of the agent tree (#6623)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    seedAgentsRegion({
      remoteAgents: [AGENT],
      agentDefinitions: {
        [AGENT_ID]: [
          ...Array.from({ length: N }, (_, i) => def(`d${i}`, "f")),
          def("nested", "g"),
          def("root-a", null),
          def("root-b", null),
        ],
      },
      agentFolders: { [AGENT_ID]: FOLDERS },
      agentSessions: {},
    });
    await act(async () => {
      root.render(React.createElement(AgentNode, { agent: AGENT }));
    });
    await flushAsync();
    rowRenders.clear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    dragData.clear();
  });

  /** The rows that re-rendered since the last `rowRenders.clear()`. */
  const rerendered = () =>
    [...rowRenders.keys()].filter((id) => id.startsWith("agent-definition-")).sort();

  const row = (id: string) =>
    container.querySelector(`[data-testid="agent-definition-${id}"]`) as HTMLElement;

  const ctrlClick = (el: HTMLElement) =>
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));

  it("renders every row, nested folders included", () => {
    expect(container.querySelectorAll('[data-testid^="agent-definition-d"]').length).toBe(N);
    expect(row("nested")).not.toBeNull();
    expect(row("root-a")).not.toBeNull();
  });

  it("re-renders only the clicked row when selecting one row", () => {
    act(() => row("d7").click());
    expect(row("d7").getAttribute("aria-selected")).toBe("true");
    expect(rerendered()).toEqual(["agent-definition-d7"]);
  });

  it("re-renders only the two rows whose selection changes", () => {
    act(() => row("d7").click());
    rowRenders.clear();
    act(() => row("d42").click());
    expect(rerendered()).toEqual(["agent-definition-d42", "agent-definition-d7"]);
  });

  it("re-renders at most two rows when the roving focus moves", () => {
    act(() => row("d3").focus());
    rowRenders.clear();
    act(() => row("d9").focus());
    expect(row("d9").tabIndex).toBe(0);
    expect(row("d3").tabIndex).toBe(-1);
    expect(rerendered().length).toBeLessThanOrEqual(2);
  });

  it("drags the current selection from a row that did not re-render", () => {
    act(() => row("d1").click());
    act(() => ctrlClick(row("d2")));
    act(() => ctrlClick(row("root-a")));
    rowRenders.clear();
    // d1 did not re-render after the later picks, yet its drag carries all three.
    const data = dragData.get(`agent-def:${AGENT_ID}:d1`)!;
    expect([...(data.selectedDefIds as string[])].sort()).toEqual(["d1", "d2", "root-a"]);
    expect(data.selectionCount).toBe(3);
    // A row outside the selection drags itself alone.
    const other = dragData.get(`agent-def:${AGENT_ID}:d5`)!;
    expect(other.selectedDefIds).toEqual(["d5"]);
    expect(other.selectionCount).toBe(1);
  });
});

describe("bucketAgentTree (#6623)", () => {
  it("groups folders and definitions by parent, root under null", () => {
    const buckets = bucketAgentTree(FOLDERS, [def("a", "f"), def("b", null), def("c", "f")]);
    expect(buckets.foldersByParent.get(null)?.map((f) => f.id)).toEqual(["f"]);
    expect(buckets.foldersByParent.get("f")?.map((f) => f.id)).toEqual(["g"]);
    expect(buckets.definitionsByFolder.get("f")?.map((d) => d.id)).toEqual(["a", "c"]);
    expect(buckets.definitionsByFolder.get(null)?.map((d) => d.id)).toEqual(["b"]);
  });

  it("treats an undefined parent as the root", () => {
    const loose = { ...def("u", null), folderId: undefined } as unknown as AgentDefinitionInfo;
    expect(bucketAgentTree([], [loose]).definitionsByFolder.get(null)).toEqual([loose]);
  });
});
