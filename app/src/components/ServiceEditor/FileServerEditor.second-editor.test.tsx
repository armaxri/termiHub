/**
 * A second file server editor while the first one's tab stays open (#6319).
 *
 * Saving a file server keeps its editor tab open; the next New service ▸ File
 * server opens another editor beside it. Both carry the same field testids, and
 * the saved one, in a background tab, comes first in the document. Typing into
 * the name must reach the editor on screen, not the hidden one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/nativeDialog", () => ({ open: vi.fn() }));
vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([{ name: "Loopback", addr: "127.0.0.1" }])),
  listAgentAddresses: vi.fn(() => Promise.resolve({ supported: true, addresses: [] })),
}));
vi.mock("@/components/RunLocationSelect", () => ({
  RunLocationSelect: (props: { "data-testid"?: string }) => (
    <div data-testid={props["data-testid"]} />
  ),
}));

import { dispatchCommand, type BridgeDeps } from "@/testbridge/dispatcher";
import { useAppStore } from "@/store/appStore";
import { seedAgentsRegion, setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { seedLayoutState } from "@/test/layoutState";
import { withTooltip } from "@/test/tooltip";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import { clearEditorBuffers } from "@/utils/editorBufferRegistry";
import { FileServerEditor } from "./FileServerEditor";

const PANEL = "panel-1";
const SAVED_TAB = "tab-saved";
const NEW_TAB = "tab-new";
const SAVED: EmbeddedServerConfig = {
  id: "srv-1",
  name: "Docs",
  serverType: "http",
  rootDirectory: "/srv/docs",
  bindHost: "127.0.0.1",
  port: 8080,
  autoStart: false,
  readOnly: true,
  directoryListing: true,
};

let container: HTMLDivElement;
let root: Root;

/** Deps of the test bridge over the whole document, as the app wires them. */
function bridgeDeps(): BridgeDeps {
  return {
    root: document,
    readTerminal: () => undefined,
    scrollTerminal: () => false,
    getTerminalViewport: () => undefined,
    getActiveTabId: () => NEW_TAB,
    getState: () => ({}),
    sendTerminalInput: async () => false,
    resizeWindow: async () => {},
    screenshot: async () => "data:image/png;base64,AAAA",
    emitEvent: async () => {},
  };
}

/** The saved server's editor in a background tab, then a new one on screen. */
async function renderBoth() {
  await act(async () =>
    root.render(
      withTooltip(
        <>
          <FileServerEditor tabId={SAVED_TAB} meta={{ serverId: SAVED.id }} isVisible={false} />
          <FileServerEditor
            tabId={NEW_TAB}
            meta={{ serverId: null, serverType: "http" }}
            isVisible={true}
          />
        </>
      )
    )
  );
  await flushAsync();
}

const editors = () => Array.from(document.querySelectorAll('[data-testid="server-editor"]'));
const nameIn = (editor: Element) =>
  editor.querySelector<HTMLInputElement>('[data-testid="server-dialog-name"]')!;

setupAgentsRegion();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  clearEditorBuffers();
  useAppStore.setState({ ...useAppStore.getInitialState(), embeddedServers: [SAVED] });
  seedAgentsRegion({ remoteAgents: [] });
  seedLayoutState({
    rootPanel: {
      type: "leaf",
      id: PANEL,
      tabs: [{ id: SAVED_TAB }, { id: NEW_TAB }],
      activeTabId: NEW_TAB,
    } as never,
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState(useAppStore.getInitialState());
});

describe("a new file server editor beside a saved one's tab", () => {
  it("hides the background editor from the document, not only by its look", async () => {
    await renderBoth();
    const [saved, fresh] = editors();
    expect(saved.hasAttribute("hidden")).toBe(true);
    expect(fresh.hasAttribute("hidden")).toBe(false);
  });

  it("takes what the bridge types into the name of the editor on screen", async () => {
    await renderBoth();
    const [saved, fresh] = editors();

    const res = await act(() =>
      dispatchCommand(
        { action: "type", testId: "server-dialog-name", text: "agent-files" },
        bridgeDeps()
      )
    );

    expect(res).toEqual({ ok: true, action: "type" });
    expect(document.activeElement).toBe(nameIn(fresh));
    expect(nameIn(fresh).value).toBe("agent-files");
    expect(nameIn(saved).value).toBe("Docs");
  });
});
