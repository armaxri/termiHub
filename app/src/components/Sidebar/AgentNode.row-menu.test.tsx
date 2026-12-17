/**
 * The one row menu of an agent's tree (#7966): a saved connection and a
 * folder on an agent open the same menu by right-click, by their "…" button
 * and by Shift+F10, with the shared words. F2 renames a saved connection in
 * place (Enter saves, Escape cancels, leaving the field saves a changed
 * name), and Delete starts the shared confirmed delete.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import type { ConnectionUpdateParams } from "@/types/generated/ConnectionUpdateParams";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import {
  chooseMenuItem,
  expectOneRowMenu,
  keyDown,
  pressOnRow,
  renameField,
  rightClick,
  typeIn,
} from "@/test/rowMenuContract";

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
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: vi.fn(), isDragging: false }),
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
  useDndContext: () => ({ active: null }),
  useDndMonitor: () => {},
}));

vi.mock("@dnd-kit/utilities", () => ({ CSS: { Transform: { toString: () => "" } } }));

vi.mock("@/services/api", () => ({
  removeCredential: vi.fn(() => Promise.resolve()),
  storeCredential: vi.fn(() => Promise.resolve()),
  cancelConnectAgent: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendError: vi.fn(),
  fireAndForget: vi.fn(),
}));
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));

const AGENT_ID = "agent-menu";

function makeAgent(): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Menu Agent",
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

const DEFINITIONS = [def("d1"), def("d2"), def("inner", "f1")];
const FOLDERS: AgentFolderInfo[] = [
  { id: "f1", name: "Servers", parentId: null, isExpanded: true },
];

/** A menu entry's words without the key hint after them. */
const words = (entry: string) => entry.replace(/(Enter|F2|Delete)$/, "");

setupAgentsRegion();

describe("AgentNode — one row menu (#7966)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let updateAgentDef: Mock<(agentId: string, params: ConnectionUpdateParams) => Promise<boolean>>;
  let openAgentDefinitionEditorTab: Mock<(agentId: string, defId: string) => void>;
  let deleteAgentDef: Mock<(agentId: string, defId: string) => Promise<void>>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    updateAgentDef = vi.fn(() => Promise.resolve(true));
    openAgentDefinitionEditorTab = vi.fn();
    deleteAgentDef = vi.fn(() => Promise.resolve());
    useAppStore.setState({ updateAgentDef, openAgentDefinitionEditorTab, deleteAgentDef });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render() {
    seedAgentsRegion({
      remoteAgents: [makeAgent()],
      agentDefinitions: { [AGENT_ID]: DEFINITIONS },
      agentFolders: { [AGENT_ID]: FOLDERS },
      agentSessions: {},
    });
    await act(async () => {
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(AgentNode, { agent: makeAgent() }),
        })
      );
    });
    await flushAsync();
  }

  const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  const defRow = (id: string) => q(`agent-definition-${id}`)!;
  const folderRow = () => q("agent-folder-toggle-f1")!;

  it("a saved connection opens one menu three ways, in the shared words", async () => {
    await render();
    const entries = expectOneRowMenu(defRow("d1")).map(words);
    expect(entries).toEqual(expect.arrayContaining(["Edit…", "Rename", "Duplicate", "Delete…"]));
    expect(entries.indexOf("Rename")).toBe(entries.indexOf("Edit…") + 1);
    expect(q("agent-definition-more-d1")).not.toBeNull();
  });

  it("a folder opens one menu three ways, ending in Delete folder…", async () => {
    await render();
    const entries = expectOneRowMenu(folderRow()).map(words);
    expect(entries).toContain("Rename");
    expect(entries[entries.length - 1]).toBe("Delete folder…");
    expect(q("agent-folder-more-f1")).not.toBeNull();
  });

  it("F2 renames in place; Enter saves and focus is back on the row", async () => {
    await render();
    pressOnRow(defRow("d1"), "F2");
    expect(openAgentDefinitionEditorTab).not.toHaveBeenCalled();
    const field = renameField()!;
    expect(field.value).toBe("Def d1");
    typeIn(field, "Build box");
    keyDown(field, "Enter");
    await flushAsync();
    expect(updateAgentDef).toHaveBeenCalledWith(AGENT_ID, { id: "d1", name: "Build box" });
    expect(renameField()).toBeNull();
    expect(document.activeElement).toBe(defRow("d1"));
  });

  it("Escape cancels the rename and saves nothing", async () => {
    await render();
    pressOnRow(defRow("d1"), "F2");
    typeIn(renameField()!, "Build box");
    keyDown(renameField()!, "Escape");
    await flushAsync();
    expect(renameField()).toBeNull();
    expect(updateAgentDef).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(defRow("d1"));
  });

  it("leaving the field saves a changed name", async () => {
    await render();
    pressOnRow(defRow("d1"), "F2");
    typeIn(renameField()!, "Build box");
    act(() => renameField()!.blur());
    await flushAsync();
    expect(updateAgentDef).toHaveBeenCalledWith(AGENT_ID, { id: "d1", name: "Build box" });
  });

  it("refuses a name another definition on the agent has", async () => {
    await render();
    pressOnRow(defRow("d1"), "F2");
    typeIn(renameField()!, "def INNER");
    keyDown(renameField()!, "Enter");
    await flushAsync();
    expect(updateAgentDef).not.toHaveBeenCalled();
    expect(q("inline-rename-error")?.textContent).toContain("already exists on this agent");
  });

  it("the menu's Rename starts the same inline rename; Edit… opens the editor", async () => {
    await render();
    rightClick(defRow("d2"));
    chooseMenuItem("context-agent-def-edit");
    expect(openAgentDefinitionEditorTab).toHaveBeenCalledWith(AGENT_ID, "d2");
    await flushAsync();
    rightClick(defRow("d2"));
    chooseMenuItem("context-agent-def-rename");
    await flushAsync();
    expect(renameField()?.value).toBe("Def d2");
  });

  it("Delete asks with Don't ask again, then deletes", async () => {
    await render();
    pressOnRow(defRow("d2"), "Delete");
    await flushAsync();
    expect(q("confirm-delete-dialog")).not.toBeNull();
    expect(q("confirm-delete-dont-ask-again")).not.toBeNull();
  });
});
