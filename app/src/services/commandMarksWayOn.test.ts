import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedConnection } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";

const view = vi.hoisted(() => ({ connections: [] as SavedConnection[] }));
const store = vi.hoisted(() => ({
  connectionTypes: [] as Array<{ typeId: string; schema: { groups: unknown[] } }>,
  openSettingsTab: vi.fn(),
  openConnectionEditorTab: vi.fn(),
  openAgentDefinitionEditorTab: vi.fn(),
}));
vi.mock("@/store/connectionsBridge", () => ({
  currentConnectionsView: () => ({ connections: view.connections, folders: [] }),
}));
vi.mock("@/store/appStore", () => ({ useAppStore: { getState: () => store } }));

import { settingAnchor } from "@/components/Settings/settingsAnchors";
import { commandMarksWayOn, SHELL_HOOK_FIELD } from "./commandMarksWayOn";

/** A connection type whose form has `keys`. */
function typeWith(typeId: string, keys: string[]) {
  return { typeId, schema: { groups: [{ fields: keys.map((key) => ({ key })) }] } };
}

function tab(over: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id: "t1",
    title: "Tab",
    contentType: "terminal",
    config: { type: "local", config: {} },
    ...over,
  } as TerminalTab;
}

function saved(id: string, type: string): SavedConnection {
  return { id, name: id, folderId: null, config: { type, config: {} } } as SavedConnection;
}

beforeEach(() => {
  view.connections = [];
  store.connectionTypes = [typeWith("ssh", ["host", SHELL_HOOK_FIELD]), typeWith("serial", [])];
  store.openSettingsTab.mockClear();
  store.openConnectionEditorTab.mockClear();
  store.openAgentDefinitionEditorTab.mockClear();
});

describe("commandMarksWayOn (#10258)", () => {
  it("opens Settings ▸ Terminal at the shell-hook default without a saved connection", () => {
    for (const t of [null, tab()]) {
      const way = commandMarksWayOn(t);
      expect(way.label).toBe("Open settings");
      way.run();
      expect(store.openSettingsTab).toHaveBeenLastCalledWith({
        category: "terminal",
        section: settingAnchor("defaultShellIntegration"),
      });
    }
    expect(store.openConnectionEditorTab).not.toHaveBeenCalled();
  });

  it("opens the saved connection's editor on its shell-hook switch", () => {
    view.connections = [saved("c1", "ssh")];
    const way = commandMarksWayOn(tab({ connectionId: "c1", config: { type: "ssh", config: {} } }));
    expect(way.label).toBe("Edit connection");
    way.run();
    expect(store.openConnectionEditorTab).toHaveBeenCalledWith(
      "c1",
      undefined,
      expect.objectContaining({ field: SHELL_HOOK_FIELD })
    );
    expect(store.openSettingsTab).not.toHaveBeenCalled();
  });

  it("falls back to Settings when the saved connection is gone", () => {
    const way = commandMarksWayOn(tab({ connectionId: "gone" }));
    expect(way.label).toBe("Open settings");
  });

  it("falls back to Settings when the connection's type has no shell hook", () => {
    view.connections = [saved("s1", "serial")];
    const way = commandMarksWayOn(tab({ connectionId: "s1" }));
    expect(way.label).toBe("Open settings");
  });

  it("opens an agent session's definition on its shell-hook switch", () => {
    const way = commandMarksWayOn(
      tab({
        config: { type: "remote-session", config: { agentId: "a1", definitionId: "d1" } },
      } as Partial<TerminalTab>)
    );
    expect(way.label).toBe("Edit connection");
    way.run();
    expect(store.openAgentDefinitionEditorTab).toHaveBeenCalledWith(
      "a1",
      "d1",
      undefined,
      expect.objectContaining({ field: SHELL_HOOK_FIELD })
    );
  });
});
