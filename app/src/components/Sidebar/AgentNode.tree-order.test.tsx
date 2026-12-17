/**
 * The agent's saved tree keeps one order and reads its levels clearly (#7496).
 *
 * - Order: folders and connections render by name (case-insensitively, then
 *   id) at every level, whatever order the agent's list arrives in, so the
 *   tree no longer reshuffles between refreshes.
 * - Indent: root connections line up with root folders (the chevron column),
 *   so they no longer read as children of the last expanded folder.
 * - An expanded, empty folder says so instead of showing nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";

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
  createAgentFolder: vi.fn(),
  updateAgentFolder: vi.fn(() => Promise.resolve()),
}));

// The row menu's "…" button imports its Tooltip directly (#7966).
vi.mock("@/components/ui/Tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/Tooltip")>()),
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    Tooltip: ({ children }: { children: React.ReactNode }) => children,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
      promise: vi.fn(),
    },
  };
});

vi.mock("@/utils/frontendLog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/frontendLog")>()),
  frontendLog: vi.fn(),
  frontendError: vi.fn(),
}));
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));

const AGENT_ID = "agent-tree-order-test";

function makeAgent(): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Folder Agent",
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

function def(id: string, name: string, folderId: string | null = null): AgentDefinitionInfo {
  return { id, name, sessionType: "shell", config: {}, persistent: false, folderId };
}

function folder(
  id: string,
  name: string,
  parentId: string | null = null,
  isExpanded = true
): AgentFolderInfo {
  return { id, name, parentId, isExpanded };
}

let container: HTMLDivElement;
let root: Root;

function seed(definitions: AgentDefinitionInfo[], folders: AgentFolderInfo[]) {
  seedAgentsRegion({
    remoteAgents: [makeAgent()],
    agentDefinitions: { [AGENT_ID]: definitions },
    agentFolders: { [AGENT_ID]: folders },
    agentSessions: {},
  });
}

async function render(filterQuery?: string) {
  await act(async () => {
    root.render(React.createElement(AgentNode, { agent: makeAgent(), filterQuery }));
  });
  await flushAsync();
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const folderRow = (id: string) => q(`agent-folder-toggle-${id}`) as HTMLElement;
const defRow = (id: string) => q(`agent-definition-${id}`);

setupAgentsRegion();

const FOLDERS = [
  folder("f-test", "test"),
  folder("f-serials", "Serials"),
  folder("f-sub-b", "beta", "f-test"),
  folder("f-sub-a", "Alpha", "f-test"),
];
const DEFS = [
  def("d-persist", "Persisting Shell", "f-test"),
  def("d-copy", "Copy of Default", "f-test"),
  def("d-root-z", "zsh"),
  def("d-root-b2", "build"),
  def("d-root-b1", "Build"),
  def("d-root-a", "agent shell"),
];

const KNOWN_IDS = new Set([...FOLDERS.map((f) => f.id), ...DEFS.map((d) => d.id)]);

/** The ids of the tree's folder and definition rows, top to bottom. */
function rowOrder(): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      '[data-testid^="agent-folder-toggle-"], [data-testid^="agent-definition-"]'
    )
  )
    .map((el) => (el.dataset.testid ?? "").replace(/^agent-(folder-toggle|definition)-/, ""))
    .filter((id) => KNOWN_IDS.has(id));
}

const EXPECTED_ORDER = [
  "f-serials",
  "f-test",
  "f-sub-a",
  "f-sub-b",
  "d-copy",
  "d-persist",
  "d-root-a",
  "d-root-b1",
  "d-root-b2",
  "d-root-z",
];

describe("AgentNode — saved tree order and indent (#7496)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState(useAppStore.getInitialState());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders folders and connections by name at every level", async () => {
    seed(DEFS, FOLDERS);
    await render();
    expect(rowOrder()).toEqual(EXPECTED_ORDER);
  });

  it("renders the same order when the list arrives in another order", async () => {
    seed([...DEFS].reverse(), [...FOLDERS].reverse());
    await render();
    expect(rowOrder()).toEqual(EXPECTED_ORDER);

    // A refresh that hands back a third order keeps the rows where they were.
    seed(
      [DEFS[3], DEFS[0], DEFS[5], DEFS[1], DEFS[4], DEFS[2]],
      [FOLDERS[2], FOLDERS[0], FOLDERS[3], FOLDERS[1]]
    );
    await render();
    expect(rowOrder()).toEqual(EXPECTED_ORDER);
  });

  it("lines root connections up with root folders, not with folder children", async () => {
    seed(DEFS, FOLDERS);
    await render();
    const indent = (el: HTMLElement | null) => parseFloat(el?.style.paddingLeft ?? "NaN");
    const rootFolder = indent(folderRow("f-serials"));
    const rootDef = indent(defRow("d-root-a"));
    const childFolder = indent(folderRow("f-sub-a"));
    const childDef = indent(defRow("d-copy"));

    expect(Number.isFinite(rootFolder)).toBe(true);
    expect(rootDef).toBe(rootFolder);
    expect(defRow("d-root-a")?.getAttribute("aria-level")).toBe(
      folderRow("f-serials").getAttribute("aria-level")
    );
    // Folder children still sit visibly deeper than the root rows.
    expect(childFolder).toBeGreaterThan(rootFolder);
    expect(childDef).toBeGreaterThan(rootDef);
  });

  it("shows a hint in an expanded, empty folder", async () => {
    seed(DEFS, FOLDERS);
    await render();
    expect(q("folder-empty-hint-f-serials")).not.toBeNull();
    // A folder with children, and a collapsed empty one, show no hint.
    expect(q("folder-empty-hint-f-test")).toBeNull();
    seed(DEFS, [
      ...FOLDERS.filter((f) => f.id !== "f-serials"),
      folder("f-serials", "Serials", null, false),
    ]);
    await render();
    expect(q("folder-empty-hint-f-serials")).toBeNull();
  });

  it("shows no empty-folder hint while a search filters the tree", async () => {
    seed(DEFS, FOLDERS);
    await render("serials");
    expect(folderRow("f-serials")).not.toBeNull();
    expect(q("folder-empty-hint-f-serials")).toBeNull();
  });
});
