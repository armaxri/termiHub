import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

import { ConnectionOverrideNotice } from "./ConnectionOverrideNotice";
import { setConnectionsViewForTest } from "@/store/connectionsBridge";
import { EMPTY_AGENTS_VIEW, setAgentsViewForTest, type AgentsView } from "@/store/agentsBridge";
import { useAppStore } from "@/store/appStore";
import type { SavedConnection } from "@/types/connection";
import type { TerminalOptions } from "@/types/terminal";

function saved(id: string, name: string, terminalOptions?: TerminalOptions): SavedConnection {
  return {
    id,
    name,
    config: { type: "local", config: {} },
    folderId: null,
    terminalOptions,
  } as SavedConnection;
}

const LAB_AGENTS: AgentsView = {
  ...EMPTY_AGENTS_VIEW,
  remoteAgents: [{ id: "agent-lab", name: "Lab" } as AgentsView["remoteAgents"][number]],
  agentDefinitions: {
    "agent-lab": [
      {
        id: "def-1",
        name: "Bench",
        sessionType: "shell",
        config: {},
        persistent: false,
        folderId: null,
        terminalOptions: { fontSize: 20 },
      },
    ],
  },
};

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => {
    root.render(<ConnectionOverrideNotice optionKey="fontSize" />);
  });
}

const notice = () => container.querySelector('[data-testid="connection-override-fontSize"]');
const toggle = () =>
  container.querySelector<HTMLButtonElement>('[data-testid="connection-override-toggle-fontSize"]');

beforeEach(() => {
  setConnectionsViewForTest({ folders: [], connections: [] });
  setAgentsViewForTest(EMPTY_AGENTS_VIEW);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setConnectionsViewForTest({ folders: [], connections: [] });
  setAgentsViewForTest(EMPTY_AGENTS_VIEW);
  vi.restoreAllMocks();
});

describe("ConnectionOverrideNotice", () => {
  it("renders nothing while no connection sets its own value", () => {
    setConnectionsViewForTest({
      folders: [],
      connections: [saved("a", "Alpha"), saved("b", "Beta", { cursorBlink: false })],
    });
    render();
    expect(notice()).toBeNull();
  });

  it("says one connection keeps its own font size", () => {
    setConnectionsViewForTest({
      folders: [],
      connections: [saved("a", "Prod DB", { fontSize: 18 }), saved("b", "Beta")],
    });
    render();
    expect(notice()?.textContent).toContain("1 connection uses its own font size and keeps it.");
  });

  it("counts saved and agent-hosted connections and lists their names", () => {
    setConnectionsViewForTest({
      folders: [],
      connections: [saved("a", "Prod DB", { fontSize: 18 })],
    });
    setAgentsViewForTest(LAB_AGENTS);
    render();
    expect(notice()?.textContent).toContain("2 connections use their own font size and keep it.");
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-testid="connection-override-list-fontSize"]')).toBeNull();

    act(() => toggle()!.click());

    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    const items = Array.from(
      container.querySelectorAll('[data-testid="connection-override-list-fontSize"] button')
    ).map((b) => b.textContent);
    expect(items).toEqual(["Prod DB", "Bench on Lab"]);
  });

  it("opens the connection's editor from the list", () => {
    const openConnectionEditorTab = vi.fn();
    const openAgentDefinitionEditorTab = vi.fn();
    useAppStore.setState({ openConnectionEditorTab, openAgentDefinitionEditorTab });
    setConnectionsViewForTest({
      folders: [],
      connections: [saved("a", "Prod DB", { fontSize: 18 })],
    });
    setAgentsViewForTest(LAB_AGENTS);
    render();
    act(() => toggle()!.click());

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="connection-override-open-a"]')!
        .click()
    );
    expect(openConnectionEditorTab).toHaveBeenCalledWith("a");

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="connection-override-open-def-1"]')!
        .click()
    );
    expect(openAgentDefinitionEditorTab).toHaveBeenCalledWith("agent-lab", "def-1");
  });
  it("lists the opened names one per row as link buttons (#8453)", () => {
    setConnectionsViewForTest({
      folders: [],
      connections: [saved("a", "Prod DB", { fontSize: 18 })],
    });
    setAgentsViewForTest(LAB_AGENTS);
    render();
    act(() => toggle()!.click());

    const list = container.querySelector('[data-testid="connection-override-list-fontSize"]')!;
    expect(list.tagName).toBe("UL");
    const rows = Array.from(list.children);
    expect(rows.map((r) => r.tagName)).toEqual(["LI", "LI"]);
    for (const row of rows) {
      const button = row.querySelector("button")!;
      expect(button.classList.contains("ui-btn--link")).toBe(true);
    }
  });
});
