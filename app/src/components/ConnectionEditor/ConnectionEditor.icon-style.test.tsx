import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { agentDefinitionRowKey, useSavedRows } from "@/store/savedRows";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ConnectionEditor } from "./ConnectionEditor";
import { resolveBundledEmojiData } from "@/utils/emojiPickerData";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionTypeInfo } from "@/types/connection";
import type { SavedConnection, RemoteAgentDefinition } from "@/types/connection";
import { DEFAULT_AGENT_SETTINGS } from "@/types/connection";

// ---------------------------------------------------------------------------
// Per-connection icon colour + emoji (#5008): both live on the editor's
// react-hook-form top-level form, validated by zod (null = unset, #2467),
// flow into the save payload, gate Save on an invalid emoji, and are hidden
// for definitions on an agent too old to persist them (#5021).
// ---------------------------------------------------------------------------

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const mockedInvoke = vi.mocked(invoke);

/** Local type with no required config fields — Save gates on the name alone. */
const LOCAL_TYPE: ConnectionTypeInfo = {
  typeId: "local",
  displayName: "Local shell",
  icon: "local",
  schema: {
    groups: [
      {
        key: "general",
        label: "General",
        fields: [{ key: "shell", label: "Shell", fieldType: { type: "text" }, required: false }],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

/** SSH type with no required fields — used to exercise a type switch. */
const SSH_TYPE: ConnectionTypeInfo = {
  typeId: "ssh",
  displayName: "SSH",
  icon: "ssh",
  schema: {
    groups: [
      {
        key: "conn",
        label: "Connection",
        fields: [{ key: "host", label: "Host", fieldType: { type: "text" }, required: false }],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

let container: HTMLDivElement;
let root: Root;

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function nameInput(): HTMLInputElement {
  return q("connection-editor-name-input") as HTMLInputElement;
}

function setInput(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function renderEditor(
  connectionId: string,
  extraMeta: Record<string, unknown> = {},
  tabId = "tab-tl-1"
): void {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor
          tabId={tabId}
          meta={{ connectionId, folderId: null, ...extraMeta }}
          isVisible={true}
        />
      </TooltipProvider>
    );
  });
}

function makeAgent(overrides: Partial<RemoteAgentDefinition> = {}): RemoteAgentDefinition {
  return {
    id: "agent-1",
    name: "Prod Agent",
    config: { host: "host.example.com", port: 22, username: "user", authMethod: "password" },
    connectionState: "connected",
    isExpanded: true,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    capabilities: {
      connectionTypes: [
        {
          typeId: "shell",
          displayName: "Shell",
          icon: "shell",
          schema: {
            groups: [
              {
                key: "general",
                label: "General",
                fields: [
                  { key: "shell", label: "Shell", fieldType: { type: "text" }, required: false },
                ],
              },
            ],
          },
          capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: true },
        },
      ],
      maxSessions: 10,
      availableShells: ["bash"],
      availableSerialPorts: [],
      availableDockerImages: [],
    },
    ...overrides,
  };
}

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

const TAB = "tab-tl-1";

function isDirty(tabId = TAB): boolean {
  return useAppStore.getState().editorDirtyTabs[tabId] === true;
}

function openCategory(id: string): void {
  act(() => (q(`settings-nav-${id}`) as HTMLElement).click());
}

function clickSave(): void {
  act(() => (q("connection-editor-save") as HTMLButtonElement).click());
}

function seedExisting(overrides: Partial<SavedConnection> = {}): SavedConnection {
  const existing: SavedConnection = {
    id: "conn-1",
    name: "Existing",
    config: { type: "local", config: { shell: "bash" } },
    folderId: null,
    ...overrides,
  };
  seedConnectionsRegion({ connections: [existing] });
  return existing;
}

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  resetRuntimeCache();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    connectionTypes: [LOCAL_TYPE, SSH_TYPE],
    credentialStoreStatus: { mode: "none", status: "unlocked" },
  });
  seedConnectionsRegion({ connections: [] });
  mockedInvoke.mockImplementation((cmd) => {
    if (cmd === "check_docker_available") return Promise.resolve(false);
    if (cmd === "check_podman_available") return Promise.resolve(false);
    if (cmd === "resolve_credential") return Promise.resolve(null);
    return Promise.resolve(undefined);
  });
});

// The picker's emoji data is a dynamic import of a large JSON file: real I/O
// that fake time cannot advance, so a loaded CI runner outlasted the picker
// wait. Load it once, on real timers, before any test runs.
beforeAll(async () => {
  await resolveBundledEmojiData("en", {});
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.useRealTimers();
});

/** Search the open emoji picker and click `emoji` once it renders. */
async function pickFromEmojiPicker(query: string, emoji: string): Promise<void> {
  const buttons = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="emoji-picker-emoji"]'));
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 150 && !check(); i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
    }
    expect(check()).toBe(true);
  };
  await until(() => buttons().length > 0);
  setInput(
    document.querySelector('[data-testid="emoji-picker-search"]') as HTMLInputElement,
    query
  );
  await until(() => buttons().some((b) => b.textContent === emoji));
  act(() =>
    buttons()
      .find((b) => b.textContent === emoji)!
      .click()
  );
}

describe("ConnectionEditor icon colour + emoji", () => {
  it("loads both from the existing connection without being dirty", async () => {
    seedExisting({ iconColor: "teal", iconEmoji: "🐳" });
    renderEditor("conn-1");
    await flush();
    openCategory("appearance");

    expect(q("icon-color-swatch-teal")?.getAttribute("aria-checked")).toBe("true");
    expect((q("connection-editor-icon-emoji") as HTMLInputElement).value).toBe("🐳");
    expect(isDirty()).toBe(false);
  });

  it("saves a picked palette colour and an emoji from the picker", async () => {
    const addConnection = vi.fn(() => Promise.resolve<string | null>("Prod"));
    useAppStore.setState({ addConnection });
    renderEditor("new");
    await flush();
    setInput(nameInput(), "Prod");
    await flush();

    openCategory("appearance");
    act(() => (q("icon-color-swatch-red") as HTMLButtonElement).click());
    act(() => (q("connection-editor-choose-icon-emoji") as HTMLButtonElement).click());
    await pickFromEmojiPicker("whale", "🐳");
    await flush();
    expect(isDirty()).toBe(true);

    clickSave();
    await flush();

    const saved = (addConnection.mock.calls[0] as unknown as [SavedConnection])[0];
    expect(saved.iconColor).toBe("red");
    expect(saved.iconEmoji).toBe("🐳");
    // Its row is marked as just saved, by the id it is stored under (#8029).
    expect(useSavedRows.getState().saved.connections?.id).toBe("Prod");
  });

  it("blocks Save with an inline error for a non-emoji value", async () => {
    const addConnection = vi.fn();
    useAppStore.setState({ addConnection });
    renderEditor("new");
    await flush();
    setInput(nameInput(), "Bad Emoji");
    await flush();

    openCategory("appearance");
    setInput(q("connection-editor-icon-emoji") as HTMLInputElement, "ab");
    await flush();

    expect(container.textContent).toContain("Enter a single emoji.");
    expect(q("connection-editor-save")?.getAttribute("data-invalid")).toBe("true");
    clickSave();
    await flush();
    expect(addConnection).not.toHaveBeenCalled();
  });

  it("clearing both persists them unset (null-tolerant schema, #2467)", async () => {
    const updateConnection = vi.fn();
    useAppStore.setState({ updateConnection });
    seedExisting({ iconColor: "#ff8800", iconEmoji: "🔥" });
    renderEditor("conn-1");
    await flush();

    openCategory("appearance");
    expect(q("icon-color-swatch-custom")?.getAttribute("aria-checked")).toBe("true");
    act(() => (q("icon-color-swatch-default") as HTMLButtonElement).click());
    act(() => (q("connection-editor-clear-icon-emoji") as HTMLButtonElement).click());
    await flush();
    expect(q("connection-editor-save")?.getAttribute("data-invalid")).toBeNull();

    clickSave();
    await flush();

    const saved = updateConnection.mock.calls[0][0] as SavedConnection;
    expect(saved.iconColor).toBeUndefined();
    expect(saved.iconEmoji).toBeUndefined();
  });

  it("hides the controls for an agent that cannot store them (#5021)", async () => {
    const agent = makeAgent({ id: "agent-x" });
    seedAgentsRegion({ remoteAgents: [agent], agentDefinitions: { [agent.id]: [] } });
    renderEditor(agent.id, { agentDefinitionId: "new" }, "tab-agentdef-icon");
    await flush();

    openCategory("appearance");
    expect(q("connection-editor-icon-picker")).not.toBeNull();
    expect(q("connection-editor-icon-color")).toBeNull();
    expect(q("connection-editor-icon-emoji")).toBeNull();
  });
});

/** An agent that advertises `definitionIconStyle` (protocol 0.33.0, #5021). */
function makeStylingAgent(): RemoteAgentDefinition {
  const agent = makeAgent({ id: "agent-s" });
  return { ...agent, capabilities: { ...agent.capabilities!, definitionIconStyle: true } };
}

describe("ConnectionEditor icon colour + emoji for agent definitions (#5021)", () => {
  it("creates a definition with a colour and emoji", async () => {
    const saveAgentDef = vi.fn(() => Promise.resolve("def-new"));
    useAppStore.setState({ saveAgentDef });
    const agent = makeStylingAgent();
    seedAgentsRegion({ remoteAgents: [agent], agentDefinitions: { [agent.id]: [] } });
    renderEditor(agent.id, { agentDefinitionId: "new" }, "tab-agentdef-new");
    await flush();
    setInput(nameInput(), "Styled");
    await flush();

    openCategory("appearance");
    act(() => (q("icon-color-swatch-red") as HTMLButtonElement).click());
    setInput(q("connection-editor-icon-emoji") as HTMLInputElement, "🚀");
    await flush();
    clickSave();
    await flush();

    expect(saveAgentDef).toHaveBeenCalledTimes(1);
    const [agentId, params] = saveAgentDef.mock.calls[0] as unknown as [string, unknown];
    expect(agentId).toBe(agent.id);
    expect(params).toMatchObject({ name: "Styled", icon_color: "red", icon_emoji: "🚀" });
    // Its row in the agent's tree is marked as just saved (#8029).
    expect(useSavedRows.getState().saved.agentConnections?.id).toBe(
      agentDefinitionRowKey(agent.id, "def-new")
    );
  });

  it("loads an existing definition's style clean and clears it on save", async () => {
    const updateAgentDef = vi.fn(() => Promise.resolve(true));
    useAppStore.setState({ updateAgentDef });
    const agent = makeStylingAgent();
    seedAgentsRegion({
      remoteAgents: [agent],
      agentDefinitions: {
        [agent.id]: [
          {
            id: "def-1",
            name: "Prod",
            sessionType: "shell",
            config: {},
            persistent: false,
            folderId: null,
            iconColor: "teal",
            iconEmoji: "🐳",
          },
        ],
      },
    });
    renderEditor(agent.id, { agentDefinitionId: "def-1" }, "tab-agentdef-edit");
    await flush();

    openCategory("appearance");
    expect(q("icon-color-swatch-teal")?.getAttribute("aria-checked")).toBe("true");
    expect((q("connection-editor-icon-emoji") as HTMLInputElement).value).toBe("🐳");
    expect(isDirty("tab-agentdef-edit")).toBe(false);

    act(() => (q("icon-color-swatch-default") as HTMLButtonElement).click());
    act(() => (q("connection-editor-clear-icon-emoji") as HTMLButtonElement).click());
    await flush();
    clickSave();
    await flush();

    expect(useSavedRows.getState().saved.agentConnections?.id).toBe(
      agentDefinitionRowKey(agent.id, "def-1")
    );
    expect(updateAgentDef).toHaveBeenCalledTimes(1);
    const [, params] = updateAgentDef.mock.calls[0] as unknown as [string, unknown];
    expect(params).toMatchObject({ id: "def-1", icon_color: null, icon_emoji: null });
  });
});
