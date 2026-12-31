/**
 * ConnectionPicker (WorkspaceEditor): the "Add connection" overlay that offers an
 * inline Local Shell, saved connections (grouped by folder), and per-agent
 * connection definitions. These tests pin the rendered groupings, search filtering,
 * the empty state, the offline/empty-agent branches, and that each choice fires
 * onSelect with the right WorkspaceTabDef. Part of #2934.
 *
 * The picker is built on the shared ui/Modal (#4332): it
 * renders into a portal as a labelled dialog that traps focus and closes on
 * Escape, and its search box is a combobox driving an accessible listbox.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SavedConnection, ConnectionFolder, RemoteAgentDefinition } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/services/api";
import type { WorkspaceTabDef } from "@/types/workspace";

let mockConnections: SavedConnection[] = [];
let mockFolders: ConnectionFolder[] = [];
let mockRemoteAgents: RemoteAgentDefinition[] = [];
let mockAgentDefinitions: Record<string, AgentDefinitionInfo[]> = {};

vi.mock("@/store/useProjectedConnections", () => ({
  useProjectedConnections: () => ({ connections: mockConnections, folders: mockFolders }),
}));

vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({
    remoteAgents: mockRemoteAgents,
    agentDefinitions: mockAgentDefinitions,
    agentSessions: {},
    agentFolders: {},
  }),
}));

const requestAgentRowAction = vi.fn();
vi.mock("@/components/Sidebar/AgentNode/agentRowRequest", () => ({
  requestAgentRowAction: (...args: unknown[]) => requestAgentRowAction(...args),
}));

import { ConnectionPicker } from "./ConnectionPicker";

let container: HTMLDivElement;
let root: Root;

/** The picker renders into a Radix portal, so look it up from the document. */
function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function dialog(): HTMLElement {
  return query("connection-picker")!;
}

function searchBox(): HTMLInputElement {
  return query("connection-picker-search") as HTMLInputElement;
}

/** Dispatch a keydown on `el` the way a real keystroke would. */
function press(el: HTMLElement, key: string, init: KeyboardEventInit = {}): void {
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })
    );
  });
}

/** The option the combobox currently points at via aria-activedescendant. */
function activeOption(): HTMLElement | null {
  const id = searchBox().getAttribute("aria-activedescendant");
  return id ? document.getElementById(id) : null;
}

function conn(
  id: string,
  name: string,
  type = "ssh",
  folderId?: string,
  config: Record<string, unknown> = {}
): SavedConnection {
  return { id, name, folderId, config: { type, config } } as unknown as SavedConnection;
}

function folder(id: string, name: string): ConnectionFolder {
  return { id, name, parentId: null, isExpanded: false } as unknown as ConnectionFolder;
}

function agent(id: string, name: string, connectionState: string): RemoteAgentDefinition {
  return { id, name, connectionState } as unknown as RemoteAgentDefinition;
}

function def(id: string, name: string, sessionType = "ssh"): AgentDefinitionInfo {
  return { id, name, sessionType } as unknown as AgentDefinitionInfo;
}

function render(onSelect = vi.fn(), onCancel = vi.fn()) {
  act(() => {
    root.render(<ConnectionPicker onSelect={onSelect} onCancel={onCancel} />);
  });
  return { onSelect, onCancel };
}

/** Type into the controlled search box, driving the native onChange → setSearch. */
function typeSearch(value: string): void {
  const input = query("connection-picker-search") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ConnectionPicker", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockConnections = [];
    mockFolders = [];
    mockRemoteAgents = [];
    mockAgentDefinitions = {};
    requestAgentRowAction.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers Local shell with its glyph and no raw type word, and picks an inline config", () => {
    const h = render();
    const inline = query("connection-picker-inline");
    expect(inline).not.toBeNull();
    expect(inline!.textContent).toContain("Local shell");
    // #9946: never the storage words "inline" / "local".
    expect(inline!.textContent).not.toMatch(/inline|local\b/);
    expect(inline!.querySelector(".ui-pick-row__icon [data-icon]")).not.toBeNull();
    act(() => inline!.click());
    const tab = h.onSelect.mock.calls[0][0] as WorkspaceTabDef;
    expect(tab.title).toBe("Local shell");
    expect(tab.inlineConfig).toEqual({ type: "local", config: {} });
  });

  it("renders ungrouped saved connections and selects one by reference", () => {
    mockConnections = [
      conn("c1", "prod-box", "ssh", undefined, { host: "prod.example.com" }),
      conn("c2", "serial-1", "serial"),
    ];
    const h = render();
    const row = query("connection-picker-item-c1")!;
    expect(row.querySelector(".ui-pick-row__name")?.textContent).toBe("prod-box");
    // The kind's display name (#9945 helper), the host as details, the type's glyph.
    expect(row.querySelector(".ui-pick-row__kind")?.textContent).toBe("SSH");
    expect(row.querySelector(".ui-pick-row__details")?.textContent).toBe("prod.example.com");
    expect(query("connection-picker-item-c1-glyph")?.getAttribute("data-icon")).toBeTruthy();
    expect(
      query("connection-picker-item-c2")!.querySelector(".ui-pick-row__kind")?.textContent
    ).toBe("Serial port");
    act(() => query("connection-picker-item-c2")!.click());
    expect(h.onSelect).toHaveBeenCalledWith({ connectionRef: "c2", title: "serial-1" });
  });

  it("groups connections under the shared folder row: folder icon, rows indented (#9946)", () => {
    mockFolders = [folder("f1", "Datacenter")];
    mockConnections = [conn("c1", "grouped-box", "ssh", "f1")];
    render();
    const group = query("connection-picker-folder-f1")!;
    expect(group.classList.contains("ui-pick-folder")).toBe(true);
    expect(group.querySelector(".ui-pick-folder__head [data-testid='folder-icon']")).not.toBeNull();
    expect(group.querySelector(".ui-pick-folder__label")?.textContent).toBe("Datacenter");
    const children = group.querySelector(".ui-pick-folder__children")!;
    expect(children.contains(query("connection-picker-item-c1"))).toBe(true);
  });

  it("filters Local shell with the search like any other row (#9946)", () => {
    mockConnections = [conn("c1", "alpha", "ssh")];
    render();
    typeSearch("alph");
    expect(query("connection-picker-inline")).toBeNull();
    typeSearch("local");
    expect(query("connection-picker-inline")).not.toBeNull();
    typeSearch("shell");
    expect(query("connection-picker-inline")).not.toBeNull();
  });

  it("filters connections by the search term", () => {
    mockConnections = [conn("c1", "alpha", "ssh"), conn("c2", "beta", "ssh")];
    render();
    typeSearch("alph");
    expect(query("connection-picker-item-c1")).not.toBeNull();
    expect(query("connection-picker-item-c2")).toBeNull();
  });

  it("filters diacritic-insensitively, like the sidebar search (#4372)", () => {
    mockConnections = [conn("c1", "Müller-Server", "ssh"), conn("c2", "beta", "ssh")];
    render();
    typeSearch("muller");
    expect(query("connection-picker-item-c1")).not.toBeNull();
    expect(query("connection-picker-item-c2")).toBeNull();
  });

  it("shows the empty state when nothing matches", () => {
    mockConnections = [conn("c1", "alpha", "ssh")];
    render();
    typeSearch("zzz-no-match");
    expect(query("connection-picker-item-c1")).toBeNull();
    expect(query("connection-picker-inline")).toBeNull();
    expect(dialog().textContent).toContain("No connections match “zzz-no-match”.");
  });

  it("lists connected-agent definitions and selects one by agent+definition ref", () => {
    mockRemoteAgents = [agent("a1", "edge-agent", "connected")];
    mockAgentDefinitions = { a1: [def("d1", "web-ssh", "ssh")] };
    const h = render();
    expect(dialog().textContent).toContain("Remote agents");
    const defBtn = query("connection-picker-agent-def-d1");
    expect(defBtn?.querySelector(".ui-pick-row__name")?.textContent).toBe("web-ssh");
    expect(defBtn?.querySelector(".ui-pick-row__kind")?.textContent).toBe("SSH");
    expect(defBtn?.querySelector(".ui-pick-row__icon [data-icon]")).not.toBeNull();
    act(() => defBtn!.click());
    expect(h.onSelect).toHaveBeenCalledWith({
      agentRef: { agentId: "a1", definitionId: "d1" },
      title: "web-ssh",
    });
  });

  it("offers Connect on an offline agent and an empty notice for one with no defs", () => {
    mockRemoteAgents = [
      agent("a1", "down-agent", "disconnected"),
      agent("a2", "bare-agent", "connected"),
    ];
    mockAgentDefinitions = { a2: [] };
    render();
    const group = query("connection-picker-agent-a1")!;
    expect(group.textContent).toContain("Not connected");
    const connect = query("connection-picker-agent-connect-a1")!;
    expect(group.contains(connect)).toBe(true);
    expect(connect.textContent).toContain("Connect");
    expect(connect.getAttribute("aria-disabled")).toBeNull();
    expect(query("connection-picker-agent-empty-a2")).not.toBeNull();
    expect(dialog().textContent).toContain("No connections saved on this agent");
  });

  it("connects an offline agent in place, the sidebar's way, without closing (#9946)", () => {
    mockRemoteAgents = [agent("a1", "down-agent", "disconnected")];
    const h = render();
    act(() => query("connection-picker-agent-connect-a1")!.click());
    expect(requestAgentRowAction).toHaveBeenCalledWith("a1", "connect");
    expect(h.onSelect).not.toHaveBeenCalled();
    expect(h.onCancel).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
  });

  it("connects an offline agent with Enter", () => {
    mockRemoteAgents = [agent("a1", "down-agent", "disconnected")];
    const h = render();
    press(searchBox(), "ArrowUp");
    expect(activeOption()).toBe(query("connection-picker-agent-connect-a1"));
    press(searchBox(), "Enter");
    expect(requestAgentRowAction).toHaveBeenCalledWith("a1", "connect");
    expect(h.onSelect).not.toHaveBeenCalled();
  });

  it("says Connecting while the agent comes up, then lists its definitions", () => {
    mockRemoteAgents = [agent("a1", "edge", "connecting")];
    const h = render();
    const pending = query("connection-picker-agent-connecting-a1")!;
    expect(pending.textContent).toContain("Connecting");
    expect(pending.getAttribute("aria-disabled")).toBe("true");
    expect(query("connection-picker-agent-connect-a1")).toBeNull();
    mockRemoteAgents = [agent("a1", "edge", "connected")];
    mockAgentDefinitions = { a1: [def("d1", "web-ssh")] };
    render(h.onSelect, h.onCancel);
    expect(query("connection-picker-agent-connecting-a1")).toBeNull();
    act(() => query("connection-picker-agent-def-d1")!.click());
    expect(h.onSelect).toHaveBeenCalledWith({
      agentRef: { agentId: "a1", definitionId: "d1" },
      title: "web-ssh",
    });
  });

  it("finds an agent's definition by its own name", () => {
    mockRemoteAgents = [agent("a1", "edge", "connected")];
    mockAgentDefinitions = { a1: [def("d1", "web-ssh"), def("d2", "db-console")] };
    render();
    typeSearch("console");
    expect(query("connection-picker-agent-def-d2")).not.toBeNull();
    expect(query("connection-picker-agent-def-d1")).toBeNull();
    // The agent's own name brings all of its definitions.
    typeSearch("edge");
    expect(query("connection-picker-agent-def-d1")).not.toBeNull();
    expect(query("connection-picker-agent-def-d2")).not.toBeNull();
  });

  it("invokes onCancel from the named close button", () => {
    const h = render();
    const close = dialog().querySelector<HTMLButtonElement>('[data-testid="modal-close"]')!;
    expect(close.getAttribute("aria-label")).toBe("Close");
    act(() => close.click());
    expect(h.onCancel).toHaveBeenCalledTimes(1);
  });

  describe("dialog semantics", () => {
    it("opens as a modal dialog labelled by its 'Add connection' title", () => {
      render();
      const el = dialog();
      expect(el.getAttribute("role")).toBe("dialog");
      const labelId = el.getAttribute("aria-labelledby");
      expect(labelId).toBeTruthy();
      expect(document.getElementById(labelId!)?.textContent).toBe("Add connection");
      // Rendered into a portal, not inline in the editor that opened it.
      expect(container.contains(el)).toBe(false);
    });

    it("focuses the search box on open", () => {
      render();
      expect(document.activeElement).toBe(searchBox());
    });

    it("traps focus inside the dialog: Tab wraps between its first and last stops", () => {
      render();
      const close = dialog().querySelector<HTMLButtonElement>('[data-testid="modal-close"]')!;
      // The search box is the last tabbable stop; Tab wraps back to the X.
      press(searchBox(), "Tab");
      expect(document.activeElement).toBe(close);
      press(close, "Tab", { shiftKey: true });
      expect(document.activeElement).toBe(searchBox());
    });

    it("closes on Escape", () => {
      const h = render();
      press(searchBox(), "Escape");
      expect(h.onCancel).toHaveBeenCalledTimes(1);
    });

    it("keeps the bespoke overlay and unnamed close button out of the DOM", () => {
      render();
      expect(document.querySelector(".connection-picker__overlay")).toBeNull();
      expect(query("connection-picker-close")).toBeNull();
    });
  });

  describe("searchable listbox (combobox pattern)", () => {
    it("wires the search box as a combobox controlling the listbox", () => {
      render();
      const input = searchBox();
      expect(input.getAttribute("role")).toBe("combobox");
      expect(input.getAttribute("aria-expanded")).toBe("true");
      expect(input.getAttribute("aria-autocomplete")).toBe("list");
      expect(input.getAttribute("aria-label")).toBeTruthy();
      const list = document.getElementById(input.getAttribute("aria-controls")!);
      expect(list?.getAttribute("role")).toBe("listbox");
      expect(list?.getAttribute("aria-label")).toBeTruthy();
    });

    it("exposes every choice as an option and groups folders and agents", () => {
      mockFolders = [folder("f1", "Datacenter")];
      mockConnections = [conn("c1", "loose", "ssh"), conn("c2", "racked", "ssh", "f1")];
      mockRemoteAgents = [agent("a1", "edge-agent", "connected")];
      mockAgentDefinitions = { a1: [def("d1", "web-ssh")] };
      render();
      for (const id of [
        "connection-picker-inline",
        "connection-picker-item-c1",
        "connection-picker-item-c2",
        "connection-picker-agent-def-d1",
      ]) {
        expect(query(id)?.getAttribute("role")).toBe("option");
      }
      const folderGroup = query("connection-picker-item-c2")!.closest('[role="group"]')!;
      const folderLabel = document.getElementById(folderGroup.getAttribute("aria-labelledby")!);
      expect(folderLabel?.textContent).toBe("Datacenter");
      const agentGroup = query("connection-picker-agent-def-d1")!.closest('[role="group"]')!;
      const agentLabel = document.getElementById(agentGroup.getAttribute("aria-labelledby")!);
      expect(agentLabel?.textContent).toContain("edge-agent");
    });

    it("marks the connecting / empty agent notices as disabled options", () => {
      mockRemoteAgents = [agent("a1", "down", "connecting"), agent("a2", "bare", "connected")];
      mockAgentDefinitions = { a2: [] };
      render();
      for (const id of [
        "connection-picker-agent-connecting-a1",
        "connection-picker-agent-empty-a2",
      ]) {
        expect(query(id)?.getAttribute("role")).toBe("option");
        expect(query(id)?.getAttribute("aria-disabled")).toBe("true");
      }
    });

    it("starts on the first option and moves the active option with the arrow keys", () => {
      mockConnections = [conn("c1", "alpha"), conn("c2", "beta")];
      render();
      expect(activeOption()).toBe(query("connection-picker-inline"));
      expect(activeOption()?.getAttribute("aria-selected")).toBe("true");
      press(searchBox(), "ArrowDown");
      expect(activeOption()).toBe(query("connection-picker-item-c1"));
      press(searchBox(), "ArrowDown");
      expect(activeOption()).toBe(query("connection-picker-item-c2"));
      // Wraps at the end, and ArrowUp wraps back to the bottom.
      press(searchBox(), "ArrowDown");
      expect(activeOption()).toBe(query("connection-picker-inline"));
      press(searchBox(), "ArrowUp");
      expect(activeOption()).toBe(query("connection-picker-item-c2"));
      expect(query("connection-picker-inline")?.getAttribute("aria-selected")).toBe("false");
    });

    it("pages through the connections with Page Up / Page Down, stopping at the ends (#9918)", () => {
      mockConnections = Array.from({ length: 15 }, (_, i) => conn(`c${i + 1}`, `host${i + 1}`));
      render();
      // jsdom lays nothing out, so a page is the fallback of ten rows:
      // Local shell, then c1 … c10.
      press(searchBox(), "PageDown");
      expect(activeOption()).toBe(query("connection-picker-item-c10"));
      press(searchBox(), "PageDown");
      expect(activeOption()).toBe(query("connection-picker-item-c15"));
      press(searchBox(), "PageDown");
      expect(activeOption()).toBe(query("connection-picker-item-c15"));
      press(searchBox(), "PageUp");
      expect(activeOption()).toBe(query("connection-picker-item-c5"));
      press(searchBox(), "PageUp");
      expect(activeOption()).toBe(query("connection-picker-inline"));
    });

    it("skips the disabled agent notices during keyboard navigation", () => {
      mockConnections = [conn("c1", "alpha")];
      mockRemoteAgents = [agent("a1", "down", "connecting")];
      render();
      press(searchBox(), "ArrowDown");
      press(searchBox(), "ArrowDown");
      expect(activeOption()).toBe(query("connection-picker-inline"));
    });

    it("selects the active option with Enter after searching by keyboard", () => {
      mockConnections = [conn("c1", "alpha"), conn("c2", "beta"), conn("c3", "betamax")];
      const h = render();
      typeSearch("beta");
      // The search narrows the list (Local shell too), and the top hit becomes active.
      expect(query("connection-picker-item-c1")).toBeNull();
      expect(query("connection-picker-inline")).toBeNull();
      expect(activeOption()).toBe(query("connection-picker-item-c2"));
      press(searchBox(), "ArrowDown");
      expect(activeOption()).toBe(query("connection-picker-item-c3"));
      press(searchBox(), "Enter");
      expect(h.onSelect).toHaveBeenCalledWith({ connectionRef: "c3", title: "betamax" });
    });

    it("selects an agent definition with Enter", () => {
      mockRemoteAgents = [agent("a1", "edge", "connected")];
      mockAgentDefinitions = { a1: [def("d1", "web-ssh")] };
      const h = render();
      press(searchBox(), "ArrowUp");
      expect(activeOption()).toBe(query("connection-picker-agent-def-d1"));
      press(searchBox(), "Enter");
      expect(h.onSelect).toHaveBeenCalledWith({
        agentRef: { agentId: "a1", definitionId: "d1" },
        title: "web-ssh",
      });
    });

    it("ignores Enter while an IME is composing", () => {
      const h = render();
      press(searchBox(), "Enter", { isComposing: true });
      expect(h.onSelect).not.toHaveBeenCalled();
    });

    it("follows the pointer so a click and the active option agree", () => {
      mockConnections = [conn("c1", "alpha")];
      render();
      act(() => {
        query("connection-picker-item-c1")!.dispatchEvent(
          new MouseEvent("mousemove", { bubbles: true })
        );
      });
      expect(activeOption()).toBe(query("connection-picker-item-c1"));
    });

    it("announces an empty search result as a status", () => {
      mockConnections = [conn("c1", "alpha")];
      render();
      typeSearch("zzz-no-match");
      const empty = query("connection-picker-empty");
      expect(empty?.getAttribute("role")).toBe("status");
    });
  });
});
