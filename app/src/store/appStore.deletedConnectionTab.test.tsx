/**
 * #8957: a workspace tab or restored tab whose saved connection was deleted
 * must never open as a local shell and never run its startup command. It
 * becomes the failed-tab placeholder, named after the deleted connection.
 *
 * The spawn boundary is `TerminalHost`: it mounts one `<Terminal>` (which
 * creates the session and sends `initialCommand`) per terminal tab. The mock
 * below records every mount, so "no local shell, no command" is asserted where
 * the session would be spawned.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

interface SpawnProps {
  tabId: string;
  config: unknown;
  initialCommand?: string;
}
const spawned = vi.fn((_props: SpawnProps) => undefined);

vi.mock("@/components/Terminal/Terminal", () => ({
  Terminal: (props: SpawnProps) => {
    spawned(props);
    return null;
  },
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
  getXtermTheme: vi.fn(() => ({})),
}));

vi.mock("@/services/workspaceApi", () => ({
  getWorkspaces: vi.fn(() => Promise.resolve([])),
  loadWorkspace: vi.fn(),
  saveWorkspace: vi.fn(() => Promise.resolve()),
  deleteWorkspace: vi.fn(() => Promise.resolve()),
  duplicateWorkspace: vi.fn(() => Promise.resolve("")),
}));

vi.mock("@/services/lastSessionApi", () => ({
  saveLastSession: vi.fn(() => Promise.resolve()),
  loadLastSession: vi.fn(() => Promise.resolve(null)),
  clearLastSession: vi.fn(() => Promise.resolve()),
}));

import { useAppStore } from "./appStore";
import { loadWorkspace } from "@/services/workspaceApi";
import { loadLastSession } from "@/services/lastSessionApi";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { layoutState } from "@/test/layoutState";
import { getAllLeaves } from "@/utils/panelTree";
import { TerminalHost } from "@/components/Terminal/TerminalView";
import { AgentErrorTab } from "@/components/Terminal/AgentErrorTab";
import { captureAllTabGroups } from "@/utils/workspaceLayout";
import type { SavedConnection } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";
import type { WorkspaceDefinition, WorkspaceTabGroupDef } from "@/types/workspace";
import type { LastSession } from "@/types/lastSession";

setupConnectionsRegion();
setupSettingsRegion();
setupAgentsRegion();

const kept: SavedConnection = {
  id: "kept",
  name: "kept",
  folderId: null,
  config: { type: "ssh", config: { host: "kept.example", username: "me" } },
};

/** One tab on the deleted "Prod/old db", with a startup command, beside a live one. */
const groups: WorkspaceTabGroupDef[] = [
  {
    name: "Main",
    layout: {
      type: "leaf",
      tabs: [
        { connectionRef: "Prod/old db", title: "prod-db", initialCommand: "make deploy" },
        { connectionRef: "kept" },
      ],
    },
  },
];

const allTabs = (): TerminalTab[] =>
  layoutState().tabGroups.flatMap((g) => getAllLeaves(g.rootPanel).flatMap((l) => l.tabs));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ defaultShell: "zsh" });
  seedSettings({ workspaceImportAllowlist: [] });
  seedConnectionsRegion({ connections: [kept] });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** Mount the spawn boundary over the built layout. */
function mountTerminalHost(): void {
  act(() => root.render(<TerminalHost />));
}

function expectPlaceholderAndNoLocalSpawn(): void {
  const placeholder = allTabs().find((t) => t.contentType === "agent-error");
  expect(placeholder).toBeDefined();
  expect(placeholder!.title).toBe("Deleted connection “old db”");
  expect(placeholder!.initialCommand).toBeUndefined();
  expect(placeholder!.agentErrorMeta?.deletedConnection?.connectionRef).toBe("Prod/old db");

  mountTerminalHost();
  // Only the live connection spawns; nothing local, and no command is sent.
  expect(spawned).toHaveBeenCalledTimes(1);
  const props = spawned.mock.calls[0][0];
  expect(props.config).toEqual(kept.config);
  expect(props.initialCommand).toBeUndefined();
  for (const [call] of spawned.mock.calls) {
    expect((call.config as { type: string }).type).not.toBe("local");
    expect(call.initialCommand).not.toBe("make deploy");
  }

  // The placeholder shows the deleted connection and the editor's wording.
  act(() =>
    root.render(
      <AgentErrorTab tabId={placeholder!.id} meta={placeholder!.agentErrorMeta!} isVisible />
    )
  );
  expect(container.querySelector('[data-testid="deleted-connection-tab"]')).not.toBeNull();
  expect(container.textContent).toContain("Deleted connection “old db”");
  expect(container.textContent).toContain("This tab will not open");
  expect(container.querySelector('[data-testid="deleted-connection-pick-btn"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="deleted-connection-close-btn"]')).not.toBeNull();
}

describe("a tab whose saved connection was deleted (#8957)", () => {
  it("launching the workspace opens a placeholder, no local shell, no command", async () => {
    const definition: WorkspaceDefinition = { id: "ws", name: "Release night", tabGroups: groups };
    vi.mocked(loadWorkspace).mockResolvedValue(definition);

    await useAppStore.getState().launchWorkspace("ws");

    expectPlaceholderAndNoLocalSpawn();
  });

  it("restoring the last session opens a placeholder, no local shell, no command", async () => {
    const session: LastSession = { version: "1", activeGroupIndex: 0, tabGroups: groups };
    vi.mocked(loadLastSession).mockResolvedValue(session);

    expect(await useAppStore.getState().restoreLastSession()).toBe(true);

    expectPlaceholderAndNoLocalSpawn();
  });

  it("saves the placeholder back as the tab it was, so it stays a placeholder", async () => {
    vi.mocked(loadWorkspace).mockResolvedValue({ id: "ws", name: "W", tabGroups: groups });
    await useAppStore.getState().launchWorkspace("ws");

    const s = layoutState();
    const captured = captureAllTabGroups(s.tabGroups, s.activeTabGroupId, s.rootPanel, [kept]);
    const layout = captured[0].layout;
    expect(layout.type === "leaf" && layout.tabs[0]).toEqual({
      connectionRef: "Prod/old db",
      title: "prod-db",
      initialCommand: "make deploy",
    });
  });

  it("picking another connection replaces the placeholder without its old command", async () => {
    vi.mocked(loadWorkspace).mockResolvedValue({ id: "ws", name: "W", tabGroups: groups });
    await useAppStore.getState().launchWorkspace("ws");
    const placeholder = allTabs().find((t) => t.contentType === "agent-error")!;

    useAppStore.getState().replaceDeletedConnectionTab(placeholder.id, { connectionRef: "kept" });

    const replaced = allTabs().find((t) => t.id === placeholder.id)!;
    expect(replaced.contentType).toBe("terminal");
    expect(replaced.config).toEqual(kept.config);
    expect(replaced.initialCommand).toBeUndefined();
    expect(replaced.agentErrorMeta).toBeUndefined();
  });
});
