/**
 * What a reconnecting agent's tree offers (#7346).
 *
 * While the agent's link is down the backend refuses, at once, every change to
 * its saved connections and folders (#7318). The rows therefore disable those
 * actions and say why in the menu's first line; the keys that reach them
 * anyway (F2, Delete) show the same sentence instead of opening an editor or a
 * confirmation the agent would refuse.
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
import { offReasonOf } from "@/test/offReason";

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

const toastInfo = vi.fn();
vi.mock("@/components/ui/Toast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/Toast")>();
  return {
    ...actual,
    toast: { ...actual.toast, info: (...args: unknown[]) => toastInfo(...args) },
  };
});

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
  };
});

vi.mock("@/utils/frontendLog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/frontendLog")>()),
  frontendLog: vi.fn(),
  frontendError: vi.fn(),
}));
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));

const AGENT_ID = "agent-reconnecting-changes";
const REASON = "The agent is reconnecting. Changes are available again once it is connected.";

function makeAgent(
  connectionState: RemoteAgentDefinition["connectionState"]
): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Build box",
    config: { host: "host.example.com", port: 22, username: "user", authMethod: "password" },
    connectionState,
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

const DEFS: AgentDefinitionInfo[] = [
  {
    id: "db",
    name: "postgres",
    sessionType: "shell",
    config: {},
    persistent: false,
    folderId: null,
  },
];
const FOLDERS: AgentFolderInfo[] = [{ id: "prod", name: "Prod", parentId: null, isExpanded: true }];

let container: HTMLDivElement;
let root: Root;

async function render(connectionState: RemoteAgentDefinition["connectionState"]) {
  const agent = makeAgent(connectionState);
  seedAgentsRegion({
    remoteAgents: [agent],
    agentDefinitions: { [AGENT_ID]: DEFS },
    agentFolders: { [AGENT_ID]: FOLDERS },
    agentSessions: {},
  });
  await act(async () => {
    root.render(React.createElement(AgentNode, { agent }));
  });
  await flushAsync();
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const isDisabled = (testId: string) => q(testId)?.getAttribute("aria-disabled") === "true";

async function openMenu(rowTestId: string) {
  await act(async () => {
    (q(rowTestId) as HTMLElement).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await flushAsync();
}

async function press(rowTestId: string, key: string) {
  await act(async () => {
    (q(rowTestId) as HTMLElement).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true })
    );
  });
  await flushAsync();
}

/**
 * Press ArrowDown on the focused menu row and wait until focus reaches
 * `next`: Radix moves it on a timer.
 */
async function arrowDownTo(next: HTMLElement | null) {
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
  });
  await act(async () => {
    await vi.waitFor(() => expect(document.activeElement).toBe(next));
  });
}

setupAgentsRegion();

describe("AgentNode — changes while the agent reconnects (#7346)", () => {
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

  const DEF_CHANGES = [
    "context-agent-def-edit",
    "context-agent-def-duplicate",
    "context-agent-def-move-folder",
    "context-agent-def-delete",
  ];
  const FOLDER_CHANGES = [
    "context-agent-folder-new-connection",
    "context-agent-folder-new-subfolder",
    "context-agent-folder-rename",
    "context-agent-folder-delete",
  ];

  it("disables a saved connection's change actions and says why", async () => {
    await render("reconnecting");
    await openMenu("agent-definition-db");

    expect(q("agent-reconnecting-menu-note")?.textContent).toBe(REASON);
    for (const id of DEF_CHANGES) expect(isDisabled(id), id).toBe(true);
    // Starring is stored on this computer, not on the agent: it stays.
    expect(isDisabled("context-agent-def-favorite")).toBe(false);
  });

  it("disables a folder's change actions and says why", async () => {
    await render("reconnecting");
    await openMenu("agent-folder-toggle-prod");

    expect(q("agent-reconnecting-menu-note")?.textContent).toBe(REASON);
    for (const id of FOLDER_CHANGES) expect(isDisabled(id), id).toBe(true);
  });

  it("keeps a saved connection's off changes reachable by the arrows, each saying why (#9283)", async () => {
    await render("reconnecting");
    await openMenu("agent-definition-db");

    // Favorite, then Duplicate: the arrows no longer skip the off row.
    await act(async () => q("context-agent-def-favorite")!.focus());
    await arrowDownTo(q("context-agent-def-duplicate"));
    expect(offReasonOf(q("context-agent-def-duplicate"))).toBe(REASON);
    await arrowDownTo(q("context-agent-def-move-folder"));
    expect(offReasonOf(q("context-agent-def-move-folder"))).toBe(REASON);
    for (const id of DEF_CHANGES) expect(offReasonOf(q(id)), id).toBe(REASON);
  });

  it("keeps a folder's off changes reachable by the arrows, each saying why (#9283)", async () => {
    await render("reconnecting");
    await openMenu("agent-folder-toggle-prod");

    await act(async () => q("context-agent-folder-new-connection")!.focus());
    await arrowDownTo(q("context-agent-folder-new-subfolder"));
    expect(offReasonOf(q("context-agent-folder-new-subfolder"))).toBe(REASON);
    for (const id of FOLDER_CHANGES) expect(offReasonOf(q(id)), id).toBe(REASON);
  });

  it("offers every change, without the note, once the agent is connected", async () => {
    await render("connected");
    await openMenu("agent-definition-db");
    expect(q("agent-reconnecting-menu-note")).toBeNull();
    for (const id of DEF_CHANGES) expect(isDisabled(id), id).toBe(false);

    await press("context-agent-def-edit", "Escape");
    await openMenu("agent-folder-toggle-prod");
    expect(q("agent-reconnecting-menu-note")).toBeNull();
    for (const id of FOLDER_CHANGES) expect(isDisabled(id), id).toBe(false);
  });

  it("stops Delete and F2 on a row with the same sentence instead of a confirmation", async () => {
    await render("reconnecting");

    await press("agent-definition-db", "Delete");
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull();
    await press("agent-folder-toggle-prod", "Delete");
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull();
    await press("agent-folder-toggle-prod", "F2");
    // No inline rename field replaced the folder row.
    expect(q("agent-folder-toggle-prod")).not.toBeNull();

    expect(toastInfo).toHaveBeenCalledTimes(3);
    for (const call of toastInfo.mock.calls) {
      expect(call).toEqual([REASON, { id: "agent-reconnecting-changes-unavailable" }]);
    }
  });

  it("opens the delete confirmation from the key once the agent is connected", async () => {
    await render("connected");
    await press("agent-definition-db", "Delete");
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).not.toBeNull();
    expect(toastInfo).not.toHaveBeenCalled();
  });
});
