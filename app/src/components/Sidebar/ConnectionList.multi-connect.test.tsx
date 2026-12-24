/**
 * Connect on a multi-selection (#8464): the row menu's connect entries name
 * the count and open every selected connection, "in new panel" splits once,
 * Enter on a selected row connects all of it, and the plain-FTP warnings of a
 * selection are asked in turn.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { TooltipProvider } from "@/components/ui";
import type { SavedConnection, RemoteAgentDefinition } from "@/types/connection";
import { __trustAllSavedConnectionsForTest } from "@/services/savedConnectionTrust";
import { flushAsync } from "@/test/flushAsync";

__trustAllSavedConnectionsForTest(true);

type AppState = ReturnType<typeof useAppStore.getState>;

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(() => Promise.resolve()),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

vi.mock("./AgentNode", () => ({
  AgentNode: ({ agent }: { agent: RemoteAgentDefinition }) =>
    React.createElement("div", { "data-testid": `agent-node-${agent.id}` }),
}));

function local(id: string): SavedConnection {
  return { id, name: `Local ${id}`, folderId: null, config: { type: "local", config: {} } };
}

function plainFtp(id: string): SavedConnection {
  return {
    id,
    name: `FTP ${id}`,
    folderId: null,
    config: { type: "ftp", config: { host: "ftp.example.com", tlsMode: "none" } },
  };
}

let container: HTMLDivElement;
let root: Root;
let addTab: ReturnType<typeof vi.fn<AppState["addTab"]>>;
let splitPanel: ReturnType<typeof vi.fn<AppState["splitPanel"]>>;

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

async function render(connections: SavedConnection[]) {
  addTab = vi.fn<AppState["addTab"]>(() => "tab");
  splitPanel = vi.fn<AppState["splitPanel"]>();
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    addTab,
    splitPanel,
    credentialStoreStatus: { mode: "master_password", status: "unlocked" },
  });
  seedConnectionsRegion({ connections });
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionList />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

/** Select the rows: a click on the first, Ctrl+Click on the rest. */
function select(ids: string[]) {
  ids.forEach((id, i) => {
    act(() => {
      q(`connection-item-${id}`)!.dispatchEvent(
        new MouseEvent("click", { ctrlKey: i > 0, bubbles: true })
      );
    });
  });
}

function openMenu(id: string) {
  act(() => {
    q(`connection-item-${id}`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
}

async function click(testId: string) {
  const el = q(testId);
  if (!el) throw new Error(`${testId} not found`);
  await act(async () => {
    el.click();
  });
  await flushAsync();
}

/** The names of the tabs opened, in order. */
function openedNames(): string[] {
  return addTab.mock.calls.map((call) => call[0]);
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

setupConnectionsRegion();

describe("ConnectionList — connect a multi-selection (#8464)", () => {
  it("a single row keeps the single-row words and opens that row", async () => {
    await render([local("a"), local("b")]);
    openMenu("b");
    expect(q("context-connection-connect")!.textContent).toMatch(/^Connect(?! \d)/);
    expect(q("context-connection-connect-new-panel")!.textContent).toBe("Connect in new panel");
    await click("context-connection-connect");
    expect(openedNames()).toEqual(["Local b"]);
  });

  it("with three selected the entries name the count", async () => {
    await render([local("a"), local("b"), local("c")]);
    select(["a", "b", "c"]);
    openMenu("b");
    expect(q("context-connection-connect")!.textContent).toMatch(/^Connect 3(?! in)/);
    expect(q("context-connection-connect-new-panel")!.textContent).toBe("Connect 3 in new panel");
  });

  it("Connect 3 opens every selected connection in tree order", async () => {
    await render([local("a"), local("b"), local("c"), local("d")]);
    select(["c", "a", "b"]);
    openMenu("b");
    await click("context-connection-connect");
    expect(openedNames()).toEqual(["Local a", "Local b", "Local c"]);
    expect(splitPanel).not.toHaveBeenCalled();
  });

  it("Connect 3 in new panel splits once and opens all three there", async () => {
    await render([local("a"), local("b"), local("c")]);
    select(["a", "b", "c"]);
    openMenu("a");
    await click("context-connection-connect-new-panel");
    expect(splitPanel).toHaveBeenCalledTimes(1);
    expect(splitPanel.mock.invocationCallOrder[0]).toBeLessThan(addTab.mock.invocationCallOrder[0]);
    expect(openedNames()).toEqual(["Local a", "Local b", "Local c"]);
  });

  it("Enter on a selected row connects the whole selection", async () => {
    await render([local("a"), local("b"), local("c")]);
    select(["a", "c"]);
    const row = q("connection-item-c")!;
    await act(async () => {
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();
    expect(openedNames()).toEqual(["Local a", "Local c"]);
  });

  it("asks the plain-FTP warning once per FTP connection of the selection", async () => {
    await render([plainFtp("f1"), plainFtp("f2"), local("l")]);
    select(["f1", "f2", "l"]);
    openMenu("l");
    await click("context-connection-connect");
    expect(openedNames()).toEqual(["Local l"]);
    expect(q("insecure-ftp-warning")).not.toBeNull();
    await click("confirm-dialog-confirm");
    expect(openedNames()).toEqual(["Local l", "FTP f1"]);
    expect(q("insecure-ftp-warning")).not.toBeNull();
    await click("confirm-dialog-cancel");
    expect(q("insecure-ftp-warning")).toBeNull();
    expect(openedNames()).toEqual(["Local l", "FTP f1"]);
  });
});
