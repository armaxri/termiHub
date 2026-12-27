/**
 * A shell that exits right after it starts (#8753): the session-end strip is
 * the failed strip — "Couldn't start the shell", the program named, Edit
 * connection first on the Shell setting and Restart secondary — not
 * "Process exited (code 127)" with only a Restart that fails the same way.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn(() => Promise.resolve()),
}));

const uptime = vi.hoisted(() => ({ ms: undefined as number | undefined }));
vi.mock("@/store/sessionUptime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/sessionUptime")>()),
  sessionUptimeAtExit: () => uptime.ms,
}));

import { TerminalDisconnectOverlay } from "./TerminalDisconnectOverlay";
import { withTooltip } from "@/test/tooltip";
import {
  connected,
  flushSessionRegion,
  installSessionLifecycleHarness,
  withExit,
} from "@/test/sessionLifecycleRegionTestHarness";
import type { TerminalTab } from "@/types/terminal";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { useAppStore, type AppState } from "@/store/appStore";
import { EMPTY_AGENTS_VIEW, setAgentsViewForTest } from "@/store/agentsBridge";
import type { RemoteAgentDefinition } from "@/types/connection";

const TAB = "tab-shell-start";
const CONNECTION = "conn-alpine";
const DOCKER = {
  type: "docker",
  config: { image: "alpine:3", shell: "zsh" },
} as const;
const LOCAL = { type: "local", config: { shell: "custom", customShellPath: "/opt/bad.sh" } };

const AGENT = "agent-pi";
const DEFINITION = "def-alpine";
/** A Docker shell saved on an agent, opened from that definition (#9506). */
const AGENT_DOCKER = {
  type: "remote-session",
  config: {
    agentId: AGENT,
    sessionType: "docker",
    image: "alpine:3",
    shell: "zsh",
    definitionId: DEFINITION,
  },
} as unknown as TerminalTab["config"];

/** Put the agent in the agents view, connected or not. */
function seedAgent(connectionState: RemoteAgentDefinition["connectionState"]) {
  setAgentsViewForTest({
    ...EMPTY_AGENTS_VIEW,
    remoteAgents: [{ id: AGENT, name: "Pi", connectionState } as RemoteAgentDefinition],
  });
}

const harness = installSessionLifecycleHarness();
let container: HTMLDivElement;
let root: Root;
let openEditor: ReturnType<typeof vi.fn>;
let reconnect: ReturnType<typeof vi.fn>;
let openSettings: ReturnType<typeof vi.fn>;
let openAgentEditor: ReturnType<typeof vi.fn>;

function seedTab(config: TerminalTab["config"], connectionId?: string) {
  const leafId = layoutState().rootPanel.id;
  const tab: TerminalTab = {
    id: TAB,
    sessionId: "sess-1",
    title: "Alpine",
    connectionType: config.type,
    contentType: "terminal",
    config,
    panelId: leafId,
    isActive: true,
    ...(connectionId ? { connectionId } : {}),
  };
  seedLayoutState({
    rootPanel: { type: "leaf", id: leafId, tabs: [tab], activeTabId: tab.id },
    activePanelId: leafId,
  });
}

function q(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

async function showExit(code: number) {
  harness.transport.setSession(TAB, withExit(connected(), { reason: "clean", code }));
  act(() => root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} isActive />)));
  await flushSessionRegion();
}

describe("a shell that exits at once (#8753)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    openEditor = vi.fn();
    reconnect = vi.fn();
    openSettings = vi.fn();
    openAgentEditor = vi.fn();
    useAppStore.setState({
      openAgentDefinitionEditorTab:
        openAgentEditor as unknown as AppState["openAgentDefinitionEditorTab"],
      openSettingsTab: openSettings as unknown as AppState["openSettingsTab"],
      openConnectionEditorTab: openEditor as unknown as AppState["openConnectionEditorTab"],
      reconnectTerminal: reconnect as unknown as AppState["reconnectTerminal"],
    });
    uptime.ms = undefined;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setAgentsViewForTest(EMPTY_AGENTS_VIEW);
  });

  it("reads Couldn't start the shell for a Docker shell on a connected agent (#9506)", async () => {
    seedAgent("connected");
    seedTab(AGENT_DOCKER);
    uptime.ms = 200;
    await showExit(127);
    const notice = q("terminal-disconnect-overlay");
    expect(notice?.textContent).toContain("Couldn't start the shell");
    expect(notice?.textContent).not.toContain("Process exited (code 127)");
    expect(q("terminal-disconnect-error-box")?.textContent).toContain(
      "“zsh” is not in this container"
    );
    const restart = q("terminal-disconnect-reconnect-btn");
    expect(restart?.textContent).toBe("Restart");
    expect(restart?.getAttribute("data-action")).toBe("restart");
  });

  it("leads with Edit connection on the agent's saved definition (#9506)", async () => {
    seedAgent("connected");
    seedTab(AGENT_DOCKER);
    uptime.ms = 200;
    await showExit(127);
    const edit = q("terminal-disconnect-edit-btn");
    const restart = q("terminal-disconnect-reconnect-btn");
    expect(q("terminal-disconnect-open-settings-btn")).toBeNull();
    const buttons = [...container.querySelectorAll("button")].filter((b) =>
      [edit, restart].includes(b)
    );
    expect(buttons).toEqual([edit, restart]);
    expect(edit?.className).toMatch(/primary/);
    expect(restart?.className).toMatch(/secondary/);

    act(() => edit?.click());
    expect(openAgentEditor).toHaveBeenCalledWith(
      AGENT,
      DEFINITION,
      undefined,
      expect.objectContaining({ field: "shell" })
    );
    expect(openEditor).not.toHaveBeenCalled();
    act(() => restart?.click());
    expect(reconnect).toHaveBeenCalledWith(TAB);
  });

  it("names a WSL distribution and the custom path of a local shell on an agent", async () => {
    seedAgent("connected");
    seedTab({
      type: "remote-session",
      config: { agentId: AGENT, sessionType: "wsl", distribution: "Ubuntu", definitionId: "d" },
    } as unknown as TerminalTab["config"]);
    uptime.ms = 100;
    await showExit(127);
    expect(q("terminal-disconnect-overlay")?.textContent).toContain("Couldn't start the shell");
    expect(q("terminal-disconnect-error-box")?.textContent).toContain("Ubuntu");

    seedTab({
      type: "remote-session",
      config: {
        agentId: AGENT,
        sessionType: "local",
        shell: "custom",
        customShellPath: "/opt/bad.sh",
        definitionId: "d",
      },
    } as unknown as TerminalTab["config"]);
    await showExit(126);
    expect(q("terminal-disconnect-error-box")?.textContent).toContain("“/opt/bad.sh”");
    // Its fix is the definition's Shell, never Settings ▸ Default shell.
    expect(q("terminal-disconnect-open-settings-btn")).toBeNull();
    act(() => q("terminal-disconnect-edit-btn")?.click());
    expect(openAgentEditor).toHaveBeenCalledWith(
      AGENT,
      "d",
      undefined,
      expect.objectContaining({ field: "customShellPath", alternates: ["shell"] })
    );
  });

  it("keeps Restart primary for an ad-hoc agent shell with no definition", async () => {
    seedAgent("connected");
    seedTab({
      type: "remote-session",
      config: { agentId: AGENT, sessionType: "docker", image: "alpine:3", shell: "zsh" },
    } as unknown as TerminalTab["config"]);
    uptime.ms = 200;
    await showExit(127);
    expect(q("terminal-disconnect-overlay")?.textContent).toContain("Couldn't start the shell");
    expect(q("terminal-disconnect-edit-btn")).toBeNull();
    expect(q("terminal-disconnect-reconnect-btn")?.className).toMatch(/primary/);
  });

  it("keeps the plain exit strip when the agent link is not up", async () => {
    seedAgent("reconnecting");
    seedTab(AGENT_DOCKER);
    uptime.ms = 200;
    await showExit(127);
    expect(q("terminal-disconnect-overlay")?.textContent).toContain("Process exited (code 127)");
    expect(q("terminal-disconnect-icon-start-failed")).toBeNull();
    expect(q("terminal-disconnect-reconnect-btn")?.getAttribute("data-action")).toBe("reconnect");
  });

  it("reads Couldn't start the shell and names the Docker Shell", async () => {
    seedTab(DOCKER, CONNECTION);
    uptime.ms = 200;
    await showExit(127);
    const notice = q("terminal-disconnect-overlay");
    expect(notice?.textContent).toContain("Couldn't start the shell");
    expect(notice?.textContent).not.toContain("Process exited (code 127)");
    expect(q("terminal-disconnect-error-box")?.textContent).toContain(
      "“zsh” is not in this container"
    );
    expect(q("terminal-disconnect-icon-start-failed")).not.toBeNull();
  });

  it("leads with Edit connection on the Shell field and keeps Restart secondary", async () => {
    seedTab(DOCKER, CONNECTION);
    uptime.ms = 200;
    await showExit(127);
    const edit = q("terminal-disconnect-edit-btn");
    const restart = q("terminal-disconnect-reconnect-btn");
    expect(edit).not.toBeNull();
    expect(restart?.textContent).toBe("Restart");
    // Edit comes first, so it is the primary action that takes focus.
    const buttons = [...container.querySelectorAll("button")].filter((b) =>
      [edit, restart].includes(b)
    );
    expect(buttons).toEqual([edit, restart]);
    expect(edit?.className).toMatch(/primary/);
    expect(restart?.className).toMatch(/secondary/);

    act(() => edit?.click());
    expect(openEditor).toHaveBeenCalledWith(
      CONNECTION,
      undefined,
      expect.objectContaining({ field: "shell" })
    );
    act(() => restart?.click());
    expect(reconnect).toHaveBeenCalledWith(TAB);
  });

  it("focuses a local connection's custom shell path", async () => {
    seedTab(LOCAL, CONNECTION);
    uptime.ms = 50;
    await showExit(126);
    expect(q("terminal-disconnect-error-box")?.textContent).toContain("“/opt/bad.sh”");
    act(() => q("terminal-disconnect-edit-btn")?.click());
    expect(openEditor).toHaveBeenCalledWith(
      CONNECTION,
      undefined,
      expect.objectContaining({ field: "customShellPath", alternates: ["shell"] })
    );
  });

  it("keeps Restart primary when there is no saved connection to edit", async () => {
    seedTab(DOCKER);
    uptime.ms = 200;
    await showExit(127);
    expect(q("terminal-disconnect-overlay")?.textContent).toContain("Couldn't start the shell");
    expect(q("terminal-disconnect-edit-btn")).toBeNull();
    expect(q("terminal-disconnect-reconnect-btn")?.className).toMatch(/primary/);
  });

  it("keeps Process exited for a late 127 and an early 0", async () => {
    seedTab(DOCKER, CONNECTION);
    uptime.ms = 30_000;
    await showExit(127);
    expect(q("terminal-disconnect-overlay")?.textContent).toContain("Process exited (code 127)");
    expect(q("terminal-disconnect-edit-btn")).toBeNull();

    uptime.ms = 5_000;
    await showExit(0);
    expect(q("terminal-disconnect-overlay")?.textContent).toContain("Process exited (code 0)");
    expect(q("terminal-disconnect-edit-btn")).toBeNull();
  });

  it("offers Change default shell first for an unsaved local tab (#8846)", async () => {
    seedTab(LOCAL);
    uptime.ms = 200;
    await showExit(127);
    const settings = q("terminal-disconnect-open-settings-btn");
    const restart = q("terminal-disconnect-reconnect-btn");
    expect(settings?.textContent).toBe("Change default shell");
    expect(q("terminal-disconnect-edit-btn")).toBeNull();
    const buttons = [...container.querySelectorAll("button")].filter((b) =>
      [settings, restart].includes(b)
    );
    expect(buttons).toEqual([settings, restart]);
    expect(settings?.className).toMatch(/primary/);
    expect(restart?.className).toMatch(/secondary/);

    act(() => settings?.click());
    expect(openSettings).toHaveBeenCalledWith({ category: "general", section: "default-shell" });
  });

  it("offers Change default shell for a saved connection on the default shell", async () => {
    seedTab({ type: "local", config: {} } as TerminalTab["config"], CONNECTION);
    uptime.ms = 200;
    await showExit(127);
    expect(q("terminal-disconnect-open-settings-btn")?.className).toMatch(/primary/);
    expect(q("terminal-disconnect-edit-btn")?.className).toMatch(/secondary/);
  });

  it("does not offer it for a saved connection's own shell or a Docker shell", async () => {
    seedTab(LOCAL, CONNECTION);
    uptime.ms = 200;
    await showExit(127);
    expect(q("terminal-disconnect-open-settings-btn")).toBeNull();

    seedTab(DOCKER);
    await showExit(127);
    expect(q("terminal-disconnect-open-settings-btn")).toBeNull();
  });

  it("keeps a shell that ended 0 at once on the start-failed strip (#8846)", async () => {
    seedTab(LOCAL);
    uptime.ms = 300;
    await showExit(0);
    expect(q("terminal-disconnect-overlay")?.textContent).toContain("Couldn't start the shell");
    expect(q("terminal-disconnect-error-box")?.textContent).toContain(
      "“/opt/bad.sh” ended as soon as it started (code 0). It may not be an interactive shell."
    );
    expect(q("terminal-disconnect-open-settings-btn")).not.toBeNull();
  });
});
