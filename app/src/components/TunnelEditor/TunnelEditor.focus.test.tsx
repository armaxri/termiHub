/**
 * A step that opens the tunnel editor at one part (#10161): Choose who can
 * open it lands on the chosen option of the Who-can-open-it group, scrolled
 * to, once.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { useEditorViews } from "@/components/ServiceEditor/editorView";
import { TunnelEditor } from "./TunnelEditor";
import { TooltipProvider } from "@/components/ui";
import type { SavedConnection } from "@/types/connection";
import type { TunnelConfig } from "@/types/tunnel";

vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const TAB_ID = "tab-tun-focus";
const PANEL_ID = "panel-tun-focus";

const SSH_CONN: SavedConnection = {
  id: "ssh-1",
  name: "bastion",
  config: { type: "ssh", config: { host: "h", username: "u" } },
  folderId: null,
};

const TUNNEL: TunnelConfig = {
  id: "tun-1",
  name: "db",
  sshConnectionId: "ssh-1",
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 5432, remoteHost: "db", remotePort: 5432 },
  },
  autoStart: false,
  reconnectOnDisconnect: false,
};

let container: HTMLDivElement;
let root: Root;
const scrolled = vi.fn();

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <TunnelEditor tabId={TAB_ID} meta={{ tunnelId: TUNNEL.id }} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

const group = () =>
  container.querySelector<HTMLElement>('[data-testid="tunnel-editor-bind-host"]')!;
const inGroup = () => group().contains(document.activeElement);

setupConnectionsRegion();

describe("TunnelEditor — opened at who can open it (#10161)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    Element.prototype.scrollIntoView = scrolled;
    seedConnectionsRegion({ connections: [SSH_CONN] });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      tunnels: [TUNNEL],
      saveTunnel: vi.fn(() => Promise.resolve()),
      startTunnel: vi.fn(() => Promise.resolve()),
      closeTab: vi.fn(),
    });
    seedLayoutState({
      rootPanel: {
        type: "leaf",
        id: PANEL_ID,
        tabs: [{ id: TAB_ID }],
        activeTabId: TAB_ID,
      } as never,
    });
    useEditorViews.setState({ views: {}, focus: {} });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    useEditorViews.setState({ views: {}, focus: {} });
  });

  it("lands on the chosen option of the group when opened at it", async () => {
    act(() => useEditorViews.getState().show(TUNNEL.id, "settings", "who"));
    await render();
    expect(inGroup()).toBe(true);
    expect(document.activeElement?.getAttribute("role")).toBe("radio");
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
    expect(scrolled).toHaveBeenCalledWith({ block: "center" });
    // Done: not asked again.
    expect(useEditorViews.getState().focus).toEqual({});
  });

  it("goes there from its Activity, and again when asked again", async () => {
    act(() => useEditorViews.getState().show(TUNNEL.id, "activity"));
    await render();
    expect(inGroup()).toBe(false);
    act(() => useEditorViews.getState().show(TUNNEL.id, "settings", "who"));
    await flushAsync();
    expect(inGroup()).toBe(true);
    act(() => container.querySelector<HTMLElement>('[data-testid="tunnel-editor-name"]')!.focus());
    expect(inGroup()).toBe(false);
    act(() => useEditorViews.getState().show(TUNNEL.id, "settings", "who"));
    await flushAsync();
    expect(inGroup()).toBe(true);
  });

  it("opened plainly starts where it always does", async () => {
    act(() => useEditorViews.getState().show(TUNNEL.id, "settings"));
    await render();
    expect(inGroup()).toBe(false);
  });
});
