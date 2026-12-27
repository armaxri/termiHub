/**
 * The Remote agents tree owns only tree items (axe `aria-required-children`,
 * #9377, after #9338 and #9354). The update strip and the root-service strip
 * under an agent's row, and a background session's Start or Attach beside
 * its row, stay out of the tree's children: hidden from assistive tech and
 * pointer-only. The agent's row says the strips in its description and its
 * menu lists their steps; Enter on a background session's row and its menu
 * start or attach it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentNode } from "./AgentNode";
import {
  AgentSectionRovingContext,
  createAgentSectionRoving,
  type AgentSectionRoving,
} from "./AgentNode/agentSectionRoving";
import {
  DEFAULT_AGENT_SETTINGS,
  type PersistentSessionEntry,
  type RemoteAgentDefinition,
} from "@/types/connection";
import type { AgentDefinitionInfo } from "@/services/api";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { useAppStore } from "@/store/appStore";
import { checkA11y } from "@/test/axe";
import { resetAgentListLoadsForTest } from "@/store/agentListLoad";
import { rightClick } from "@/test/rowMenuContract";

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
  listAgentConnections: vi.fn(() => Promise.resolve({ connections: [], folders: [] })),
  listAgentHostSessions: vi.fn(() => Promise.resolve(null)),
  requestAgentDeferredUpdate: vi.fn(() => Promise.resolve({ applied: false, activeSessions: 0 })),
  requestAgentUpdate: vi.fn(),
  cancelAgentDeferredUpdate: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./AgentSetupDialog", () => ({
  AgentSetupDialog: ({ open, mode }: { open: boolean; mode: string }) =>
    open ? React.createElement("div", { "data-testid": `setup-dialog-${mode}` }) : null,
}));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));
vi.mock("@/components/ui/Tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/Tooltip")>()),
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, Tooltip: ({ children }: { children: React.ReactNode }) => children };
});

import { writeText } from "@tauri-apps/plugin-clipboard-manager";

const COMMAND = "systemctl disable --now termihub-agent";

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: "lab",
    name: "Agent lab",
    config: { host: "lab.example", port: 22, username: "ops", authMethod: "password" },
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
    ...overrides,
  };
}

function def(id: string, name: string, persistent = false): AgentDefinitionInfo {
  return { id, name, sessionType: "shell", config: {}, persistent, folderId: null };
}

let container: HTMLDivElement;
let root: Root;
let roving: AgentSectionRoving;

function render(agent: RemoteAgentDefinition = makeAgent(), defs = [def("d1", "alpha")]) {
  seedAgentsRegion({
    remoteAgents: [agent],
    agentDefinitions: { lab: defs },
    agentFolders: { lab: [] },
    agentSessions: { lab: [] },
  });
  act(() => {
    roving.setAgents([agent.id]);
    root.render(
      React.createElement(
        "div",
        { role: "tree", "data-agent-list": "" },
        React.createElement(
          AgentSectionRovingContext.Provider,
          { value: roving },
          React.createElement(AgentNode, { agent })
        )
      )
    );
  });
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const inDoc = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const header = () => q("agent-row-lab")!;
const tree = () => container.querySelector<HTMLElement>("[data-agent-list]")!;

/** Every button and summary in the element: none of them is a Tab stop. */
function expectPointerOnly(el: HTMLElement) {
  expect(el.getAttribute("aria-hidden")).toBe("true");
  const controls = el.querySelectorAll<HTMLElement>("button, summary, a[href]");
  expect(controls.length).toBeGreaterThan(0);
  for (const control of controls) expect(control.tabIndex).toBe(-1);
}

/** Pick an item of the agent row's menu, opened by right-click. */
function pickFromMenu(testId: string) {
  rightClick(header());
  const item = inDoc(testId);
  expect(item, testId).not.toBeNull();
  act(() => item!.click());
}

setupAgentsRegion();

describe("AgentNode — strips and row actions stay out of the Remote agents tree (#9377)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    roving = createAgentSectionRoving();
    useAgentSetupStatus.setState({ phases: {}, tabs: {} });
    resetAgentListLoadsForTest();
    useAppStore.setState({
      agentUpdates: {},
      agentUpdatesDismissed: {},
      agentUpdatesRefused: {},
      agentUpdatesWaiting: {},
      persistentSessions: {},
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("the update strip passes axe; the row says it and its menu has the steps", async () => {
    useAppStore.setState({
      agentUpdates: { lab: { currentVersion: "0.1.0", availableVersion: "0.2.0", staged: true } },
    });
    render();
    const strip = q("agent-update-banner-lab")!;
    expectPointerOnly(strip);
    expect(header().getAttribute("aria-description")).toContain("Update to v0.2.0 available.");
    expect(await checkA11y(tree())).toHaveNoViolations();

    rightClick(header());
    expect(inDoc("context-agent-step-update-apply")?.textContent).toContain(
      "Restart agent and update"
    );
    expect(inDoc("context-agent-step-update-stop-now")).toBeNull();
    pickFromMenu("context-agent-step-update-later");
    expect(useAppStore.getState().agentUpdatesDismissed.lab).toBe(true);
    expect(q("agent-update-banner-lab")).toBeNull();
  });

  it("a waiting update's strip passes axe; the menu cancels it", async () => {
    useAppStore.setState({
      agentUpdates: { lab: { currentVersion: "0.1.0", availableVersion: "0.2.0", staged: true } },
      agentUpdatesWaiting: {
        lab: { version: "0.2.0", fromVersion: "0.1.0", activeSessions: 2, phase: "waiting" },
      },
    });
    render();
    expectPointerOnly(q("agent-update-banner-lab")!);
    expect(header().getAttribute("aria-description")).toContain(
      "Updates to v0.2.0 when the last session closes."
    );
    expect(await checkA11y(tree())).toHaveNoViolations();

    rightClick(header());
    expect(inDoc("context-agent-step-update-stop-now")).not.toBeNull();
    pickFromMenu("context-agent-step-update-cancel");
    const { cancelAgentDeferredUpdate } = await import("@/services/api");
    expect(cancelAgentDeferredUpdate).toHaveBeenCalledWith("lab");
  });

  it("the root-service strip passes axe; the row says it and its menu copies and sets up", async () => {
    render(makeAgent({ legacyServiceCommand: COMMAND }));
    expectPointerOnly(q("agent-legacy-service-lab")!);
    expect(header().getAttribute("aria-description")).toContain(
      "A root service from an earlier setup is still running."
    );
    expect(await checkA11y(tree())).toHaveNoViolations();

    pickFromMenu("context-agent-step-legacy-copy");
    expect(writeText).toHaveBeenCalledWith(COMMAND);
    pickFromMenu("context-agent-step-legacy-setup");
    expect(inDoc("setup-dialog-setup")).not.toBeNull();
  });

  it("an offline agent's root-service strip adds no second Set up agent… to the menu", async () => {
    render(makeAgent({ legacyServiceCommand: COMMAND, connectionState: "disconnected" }));
    expect(await checkA11y(tree())).toHaveNoViolations();
    rightClick(header());
    expect(inDoc("context-agent-step-legacy-copy")).not.toBeNull();
    expect(inDoc("context-agent-step-legacy-setup")).toBeNull();
    expect(inDoc("context-agent-setup")).not.toBeNull();
  });

  it.each([
    ["stopped", null, "persistent-start-d1"],
    ["running", "running", "persistent-attach-d1"],
  ] as const)(
    "a %s background session's row action passes axe and is pointer-only",
    async (_state, runState, actionId) => {
      if (runState) {
        const entry: PersistentSessionEntry = {
          connectionId: "d1",
          sessionId: "s1",
          state: runState,
          attachedTabIds: [],
        };
        useAppStore.setState({ persistentSessions: { "lab:d1": entry } });
      }
      render(makeAgent(), [def("d1", "build box", true)]);
      const action = q(actionId)!;
      expect(action.getAttribute("aria-hidden")).toBe("true");
      expect(action.tabIndex).toBe(-1);
      expect(await checkA11y(tree())).toHaveNoViolations();

      // Enter on the row starts or attaches it (#8148's keyboard path).
      const startAndAttach = vi.fn();
      useAppStore.setState({ startAndAttachAgentPersistentSession: startAndAttach });
      const row = q("agent-definition-d1")!;
      act(() => row.focus());
      act(() => {
        row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(startAndAttach).toHaveBeenCalledWith("lab", expect.objectContaining({ id: "d1" }));
    }
  );
});
