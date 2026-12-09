/**
 * The editor's Favorite switch (#7230): an existing connection is starred at
 * once, like the star on its sidebar row; a new one when it is saved.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionTypeInfo, SavedConnection } from "@/types/connection";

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

const SSH_TYPE: ConnectionTypeInfo = {
  typeId: "ssh",
  displayName: "SSH",
  icon: "ssh",
  schema: { groups: [] },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

const CONN_ID = "conn-fav-1";
const TAB_ID = "tab-fav-1";
const PANEL_ID = "panel-fav-1";

const EXISTING_CONN: SavedConnection = {
  id: CONN_ID,
  name: "My SSH Server",
  config: { type: "ssh", config: { host: "192.168.1.1", username: "user" } },
  folderId: null,
};

/** rootPanel containing the edited tab so closeThisTab can resolve its leaf. */
const ROOT_PANEL = {
  type: "leaf",
  id: PANEL_ID,
  tabs: [{ id: TAB_ID }],
  activeTabId: TAB_ID,
};

let container: HTMLDivElement;
let root: Root;

function render(connectionId = CONN_ID) {
  act(() => {
    root.render(
      <TooltipProvider>
        <ConnectionEditor tabId={TAB_ID} meta={{ connectionId, folderId: null }} isVisible={true} />
      </TooltipProvider>
    );
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

const favoriteSwitch = () =>
  container.querySelector<HTMLElement>('[data-testid="connection-editor-favorite"]')!;

function click(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

setupConnectionsRegion();

describe("ConnectionEditor — Favorite (#7230)", () => {
  let updateConnection: ReturnType<typeof vi.fn<(c: SavedConnection) => Promise<string | null>>>;
  let addConnection: ReturnType<typeof vi.fn<(c: SavedConnection) => Promise<string | null>>>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    updateConnection = vi.fn((_c: SavedConnection) => Promise.resolve<string | null>(CONN_ID));
    addConnection = vi.fn((c: SavedConnection) => Promise.resolve<string | null>(c.id));
    seedConnectionsRegion({ connections: [{ ...EXISTING_CONN, favorite: true }] });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [SSH_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
      updateConnection,
      addConnection,
      closeTab: vi.fn(),
      setPendingCloseRequest: vi.fn(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    seedLayoutState({ rootPanel: ROOT_PANEL as any });
    mockedInvoke.mockImplementation(() => Promise.resolve(false));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("shows an existing connection's star and unstars it at once", async () => {
    render();
    await flush();
    expect(favoriteSwitch().getAttribute("aria-checked")).toBe("true");
    click(favoriteSwitch());
    await flush();
    expect(updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({ id: CONN_ID, favorite: false })
    );
  });

  it("saves a new connection starred when the switch is on", async () => {
    render("new");
    await flush();
    expect(favoriteSwitch().getAttribute("aria-checked")).toBe("false");
    click(favoriteSwitch());
    await flush();
    expect(favoriteSwitch().getAttribute("aria-checked")).toBe("true");
    const nameInput = container.querySelector<HTMLInputElement>(
      '[data-testid="connection-editor-name-input"]'
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(nameInput, "Starred box");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
    click(container.querySelector<HTMLElement>('[data-testid="connection-editor-save"]')!);
    await flush();
    expect(updateConnection).not.toHaveBeenCalled();
    expect(addConnection).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Starred box", favorite: true })
    );
  });
});
