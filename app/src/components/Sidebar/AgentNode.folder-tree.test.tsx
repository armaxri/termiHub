/**
 * An agent's saved-connection folders on the one folder tree (#7907, #7986):
 * the shared folder row's drag wiring (drop into a folder, nest a folder),
 * the shared folder menu (Move to folder ▸, no order items: the agent keeps
 * name order, #7496), collapse state (Alt+click, Collapse/Expand all), the
 * count on a closed folder and the tree keys and selection line.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";

/** What the rows registered with dnd-kit, and the drag-end listeners. */
const dnd = vi.hoisted(() => ({
  droppables: new Map<string, Record<string, unknown>>(),
  draggables: new Map<string, Record<string, unknown>>(),
  monitors: [] as { onDragEnd?: (event: unknown) => void }[],
}));

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

vi.mock("@dnd-kit/core", () => ({
  useDraggable: ({ id, data }: { id: string; data: Record<string, unknown> }) => {
    dnd.draggables.set(id, data);
    return { attributes: {}, listeners: {}, setNodeRef: vi.fn(), isDragging: false };
  },
  useDroppable: ({ id, data }: { id: string; data: Record<string, unknown> }) => {
    dnd.droppables.set(id, data);
    return { setNodeRef: vi.fn(), isOver: false, active: null };
  },
  useDndContext: () => ({ active: null }),
  useDndMonitor: (monitor: { onDragEnd?: (event: unknown) => void }) => {
    dnd.monitors.push(monitor);
  },
}));

vi.mock("@dnd-kit/utilities", () => ({ CSS: { Transform: { toString: () => "" } } }));

vi.mock("@/services/api", () => ({
  removeCredential: vi.fn(() => Promise.resolve()),
  storeCredential: vi.fn(() => Promise.resolve()),
  cancelConnectAgent: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendError: vi.fn() }));
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));

const AGENT_ID = "agent-tree";

function makeAgent(): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Tree Agent",
    config: { host: "host.example.com", port: 22, username: "user", authMethod: "password" },
    connectionState: "connected",
    isExpanded: true,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    capabilities: {
      connectionTypes: [],
      maxSessions: 10,
      availableShells: ["bash"],
      availableSerialPorts: [],
      availableDockerImages: [],
    },
  };
}

function def(id: string, folderId: string | null = null): AgentDefinitionInfo {
  return { id, name: `Def ${id}`, sessionType: "shell", config: {}, persistent: false, folderId };
}

const DEFINITIONS = [
  def("d1"),
  def("d2"),
  def("p1", "prod"),
  def("w1", "web"),
  def("w2", "web"),
  def("l1", "lab"),
];
const FOLDERS: AgentFolderInfo[] = [
  { id: "prod", name: "Prod", parentId: null, isExpanded: true },
  { id: "web", name: "Web", parentId: "prod", isExpanded: true },
  { id: "lab", name: "Lab", parentId: null, isExpanded: false },
];

setupAgentsRegion();

describe("AgentNode — agent folders on the one folder tree (#7986)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let moveAgentFolder: Mock<
    (agentId: string, folderId: string, parentId: string | null) => Promise<void>
  >;
  let setAgentFoldersExpanded: Mock<
    (agentId: string, folderIds: string[], expanded: boolean) => void
  >;
  let toggleAgentFolder: Mock<(agentId: string, folderId: string) => void>;

  beforeEach(() => {
    dnd.droppables.clear();
    dnd.draggables.clear();
    dnd.monitors.length = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    moveAgentFolder = vi.fn(() => Promise.resolve());
    setAgentFoldersExpanded = vi.fn();
    toggleAgentFolder = vi.fn();
    useAppStore.setState({ moveAgentFolder, setAgentFoldersExpanded, toggleAgentFolder });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(
    connectionState: RemoteAgentDefinition["connectionState"] = "connected",
    folders: AgentFolderInfo[] = FOLDERS
  ) {
    const agent = { ...makeAgent(), connectionState };
    seedAgentsRegion({
      remoteAgents: [agent],
      agentDefinitions: { [AGENT_ID]: folders.length > 0 ? DEFINITIONS : [def("d1"), def("d2")] },
      agentFolders: { [AGENT_ID]: folders },
      agentSessions: {},
    });
    await act(async () => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(AgentNode, { agent }),
        })
      );
    });
    await flushAsync();
  }

  const q = (testId: string) =>
    document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
  const folderRow = (id: string) => q(`agent-folder-toggle-${id}`) as HTMLElement;
  const defRow = (id: string) => q(`agent-definition-${id}`) as HTMLElement;
  const isDisabled = (testId: string) => q(testId)?.hasAttribute("data-disabled");

  async function openMenu(el: HTMLElement) {
    await act(async () => {
      el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await flushAsync();
  }

  async function select(testId: string) {
    await act(async () => {
      q(testId)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flushAsync();
  }

  async function openSubmenu(testId: string) {
    const trigger = q(testId) as HTMLElement;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    await flushAsync();
  }

  function press(el: HTMLElement, key: string, mods: KeyboardEventInit = {}) {
    act(() => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...mods }));
    });
  }

  /** Ends a drag of `activeData` over the target registered as `overId`. */
  function dropOn(activeData: Record<string, unknown>, overId: string) {
    const event = {
      active: { id: "dragged", data: { current: activeData } },
      over: { id: overId, data: { current: dnd.droppables.get(overId) } },
    };
    act(() => {
      for (const monitor of dnd.monitors) monitor.onDragEnd?.(event);
    });
  }

  const folderDrag = (folderId: string) =>
    dnd.draggables.get(`folder-drag:agent-folder:${AGENT_ID}:${folderId}`)!;

  describe("drag", () => {
    it("each folder row is a drop target the saved-connection drop reads, scoped per agent", async () => {
      await render();
      expect(dnd.droppables.get(`agent-folder:${AGENT_ID}:prod`)).toEqual({
        type: "agent-folder",
        agentId: AGENT_ID,
        folderId: "prod",
      });
      expect(dnd.droppables.get(`agent-root:${AGENT_ID}`)).toEqual({
        type: "agent-root",
        agentId: AGENT_ID,
      });
    });

    it("each folder row is a drag handle carrying its agent and folder", async () => {
      await render();
      const data = folderDrag("web");
      expect(data.type).toBe("agent-folder-drag");
      expect(data.agentId).toBe(AGENT_ID);
      expect(data.folderId).toBe("web");
      const blocked = (data.blockedFolderIds as () => ReadonlySet<string>)();
      expect([...blocked]).toEqual(["web"]);
    });

    it("a folder dropped on another folder of its agent nests there", async () => {
      await render();
      dropOn(folderDrag("lab"), `agent-folder:${AGENT_ID}:prod`);
      expect(moveAgentFolder).toHaveBeenCalledWith(AGENT_ID, "lab", "prod");
    });

    it("a folder dropped on its agent's own space goes to the top level", async () => {
      await render();
      dropOn(folderDrag("web"), `agent-root:${AGENT_ID}`);
      expect(moveAgentFolder).toHaveBeenCalledWith(AGENT_ID, "web", null);
    });

    it("a drop on the folder's own parent does nothing", async () => {
      await render();
      dropOn(folderDrag("web"), `agent-folder:${AGENT_ID}:prod`);
      expect(moveAgentFolder).not.toHaveBeenCalled();
    });

    it("another agent's folder drag is not this agent's to drop", async () => {
      await render();
      dropOn(
        { type: "agent-folder-drag", agentId: "other", folderId: "x" },
        `agent-folder:${AGENT_ID}:prod`
      );
      expect(moveAgentFolder).not.toHaveBeenCalled();
    });
  });

  describe("folder menu", () => {
    it("is the shared folder menu, with the agent's test hooks", async () => {
      await render();
      await openMenu(folderRow("prod"));
      for (const id of [
        "context-agent-folder-new-connection",
        "context-agent-folder-new-subfolder",
        "context-agent-folder-rename",
        "context-agent-folder-move-folder",
        "context-agent-folder-delete",
      ]) {
        expect(q(id), id).not.toBeNull();
      }
      // The agent keeps its folders in name order (#7496): nothing to reorder.
      expect(q("context-agent-folder-sort-by-name")).toBeNull();
      expect(q("context-agent-folder-move-up")).toBeNull();
      expect(q("context-agent-folder-move-down")).toBeNull();
    });

    it("Move to folder ▸ moves the folder into another folder", async () => {
      await render();
      await openMenu(folderRow("lab"));
      await openSubmenu("context-agent-folder-move-folder");
      await select("context-agent-folder-move-folder-prod");
      expect(moveAgentFolder).toHaveBeenCalledWith(AGENT_ID, "lab", "prod");
    });

    it("Move to folder ▸ leaves out the folder itself and its subfolders", async () => {
      await render();
      await openMenu(folderRow("prod"));
      await openSubmenu("context-agent-folder-move-folder");
      expect(q("context-agent-folder-move-folder-lab")).not.toBeNull();
      expect(q("context-agent-folder-move-folder-prod")).toBeNull();
      expect(q("context-agent-folder-move-folder-web")).toBeNull();
      expect(isDisabled("context-agent-folder-move-folder-root")).toBe(true);
    });

    it("disables its change items while the agent reconnects", async () => {
      await render("reconnecting");
      await openMenu(folderRow("prod"));
      expect(q("agent-reconnecting-menu-note")).not.toBeNull();
      for (const id of [
        "context-agent-folder-new-connection",
        "context-agent-folder-new-subfolder",
        "context-agent-folder-rename",
        "context-agent-folder-move-folder",
        "context-agent-folder-delete",
      ]) {
        expect(isDisabled(id), id).toBe(true);
      }
    });

    it("the delete confirm says the contents move to the top level", async () => {
      await render();
      await openMenu(folderRow("prod"));
      await select("context-agent-folder-delete");
      const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]');
      expect(dialog?.textContent).toContain("Its 1 connection and 1 subfolder will move to");
      expect(dialog?.textContent).toContain("the top level");
    });
  });

  describe("collapse state", () => {
    it("a closed folder shows how many saved connections it holds", async () => {
      await render();
      expect(folderRow("lab").textContent).toContain("1");
      expect(folderRow("prod").getAttribute("aria-expanded")).toBe("true");
    });

    it("a click toggles one folder; Alt+click sets its whole subtree", async () => {
      await render();
      act(() => folderRow("web").click());
      expect(toggleAgentFolder).toHaveBeenCalledWith(AGENT_ID, "web");
      act(() => {
        folderRow("prod").dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
      });
      expect(setAgentFoldersExpanded).toHaveBeenCalledWith(AGENT_ID, ["prod", "web"], false);
    });

    it("the agent's … menu collapses and expands every folder", async () => {
      await render();
      const more = q(`agent-more-${AGENT_ID}`) as HTMLElement;
      await act(async () => {
        more.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      });
      await flushAsync();
      await select(`agent-${AGENT_ID}-collapse-all`);
      expect(setAgentFoldersExpanded).toHaveBeenCalledWith(AGENT_ID, ["prod", "web", "lab"], false);
    });

    it("the agent's … menu leaves Collapse / Expand all out without folders (#9894)", async () => {
      await render("connected", []);
      const more = q(`agent-more-${AGENT_ID}`) as HTMLElement;
      await act(async () => {
        more.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      });
      await flushAsync();
      expect(q(`agent-new-folder-${AGENT_ID}`)).not.toBeNull();
      expect(q(`agent-${AGENT_ID}-collapse-all`)).toBeNull();
      expect(q(`agent-${AGENT_ID}-expand-all`)).toBeNull();
    });
  });

  describe("keys and selection", () => {
    it("ArrowLeft on an open folder closes it, through the shared folder keys", async () => {
      await render();
      const row = folderRow("prod");
      act(() => row.focus());
      press(row, "ArrowLeft");
      expect(toggleAgentFolder).toHaveBeenCalledWith(AGENT_ID, "prod");
    });

    it("Shift+ArrowDown extends the selection and shows the selection line", async () => {
      await render();
      const row = defRow("w1");
      act(() => row.focus());
      act(() => row.click());
      press(row, "ArrowDown", { shiftKey: true });
      await flushAsync();
      expect(q(`agent-selection-${AGENT_ID}-count`)?.textContent).toContain("2 selected");
    });

    it("Ctrl+A selects every visible saved connection; Clear empties it", async () => {
      await render();
      const row = defRow("d1");
      act(() => row.focus());
      press(row, "a", { ctrlKey: true });
      await flushAsync();
      expect(q(`agent-selection-${AGENT_ID}-count`)?.textContent).toContain("5 selected");
      await select(`agent-selection-${AGENT_ID}-clear`);
      expect(q(`agent-selection-${AGENT_ID}-count`)).toBeNull();
    });

    it("shows the selection line above the saved connections, as every list does (#10047)", async () => {
      await render();
      const row = defRow("d1");
      act(() => row.focus());
      press(row, "a", { ctrlKey: true });
      await flushAsync();
      const line = q(`agent-selection-${AGENT_ID}-count`)!;
      expect(
        line.compareDocumentPosition(folderRow("prod")) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(
        line.compareDocumentPosition(defRow("d1")) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    });

    it("Ctrl+Space toggles the focused saved connection into the selection", async () => {
      await render();
      act(() => defRow("d1").click());
      const row = defRow("d2");
      act(() => row.focus());
      press(row, " ", { ctrlKey: true });
      await flushAsync();
      expect(q(`agent-selection-${AGENT_ID}-count`)?.textContent).toContain("2 selected");
    });
  });
});
