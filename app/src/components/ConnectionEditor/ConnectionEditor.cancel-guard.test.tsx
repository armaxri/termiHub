/**
 * Cancel-button unsaved-changes guard tests: the visible Cancel button
 * must route through the same dirty guard as Escape and tab-close, so a dirty
 * form opens the confirmation dialog instead of silently discarding edits.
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

const CONN_ID = "conn-cancel-1";
const TAB_ID = "tab-cancel-1";
const PANEL_ID = "panel-cancel-1";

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

function render() {
  act(() => {
    root.render(
      <TooltipProvider>
        <ConnectionEditor
          tabId={TAB_ID}
          meta={{ connectionId: CONN_ID, folderId: null }}
          isVisible={true}
        />
      </TooltipProvider>
    );
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

function nameInput(): HTMLInputElement {
  return container.querySelector<HTMLInputElement>('[data-testid="connection-editor-name-input"]')!;
}

function cancelButton(): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>('[data-testid="connection-editor-cancel"]')!;
}

function setName(value: string) {
  const input = nameInput();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function click(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

setupConnectionsRegion();

describe("ConnectionEditor — Cancel button unsaved-changes guard", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    seedConnectionsRegion({ connections: [EXISTING_CONN] });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [SSH_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
      updateConnection: vi.fn(),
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

  it("closes directly when the form is unchanged (not dirty)", async () => {
    render();
    await flush();
    click(cancelButton());
    await flush();
    expect(useAppStore.getState().closeTab).toHaveBeenCalledWith(TAB_ID, PANEL_ID);
    expect(useAppStore.getState().setPendingCloseRequest).not.toHaveBeenCalled();
  });

  it("routes through the unsaved-changes guard when dirty (does not discard)", async () => {
    render();
    await flush();
    setName("My SSH Server — edited");
    await flush();
    click(cancelButton());
    await flush();
    expect(useAppStore.getState().setPendingCloseRequest).toHaveBeenCalledWith({
      tabId: TAB_ID,
      panelId: PANEL_ID,
    });
    expect(useAppStore.getState().closeTab).not.toHaveBeenCalled();
  });
});

/**
 * Dirty and unsaveable (#8886): "Save and close" used to refuse behind the
 * dialog's scrim, so the click looked broken. The dialog now says what is
 * still needed, marks Save and close unavailable, and a click on it closes the
 * dialog and focuses the first blocking field, leaving the tab open.
 */
describe("ConnectionEditor — unsaved-changes dialog when the form cannot be saved", () => {
  /** A type whose host is required, and a saved connection without one. */
  const HOST_TYPE: ConnectionTypeInfo = {
    ...SSH_TYPE,
    schema: {
      groups: [
        {
          key: "connection",
          label: "Connection",
          fields: [{ key: "host", label: "Host", fieldType: { type: "text" }, required: true }],
        },
      ],
    },
  };
  const NO_HOST_CONN: SavedConnection = {
    ...EXISTING_CONN,
    config: { type: "ssh", config: { host: "" } },
  };

  function dialogEl(selector: string): HTMLElement | null {
    return document.querySelector<HTMLElement>(selector);
  }

  /** Frame callbacks, run by {@link settle} once the dialog has closed. */
  let frames: FrameRequestCallback[] = [];

  /** Let the dialog unmount, then run the next frame, where focus moves. */
  async function settle() {
    await flush();
    act(() => {
      const queued = frames;
      frames = [];
      queued.forEach((cb) => cb(0));
    });
    await flush();
  }

  function hostInput(): HTMLElement {
    return container.querySelector<HTMLElement>('[data-testid="field-host"]')!;
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    seedConnectionsRegion({ connections: [NO_HOST_CONN] });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [HOST_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
      updateConnection: vi.fn(),
      closeTab: vi.fn(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    seedLayoutState({ rootPanel: ROOT_PANEL as any });
    mockedInvoke.mockImplementation(() => Promise.resolve(false));
    frames = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  /** Rename the host-less connection (dirty and unsaveable), then ask to close. */
  async function openDialogWithBlankName() {
    render();
    await flush();
    setName("Renamed");
    await flush();
    click(cancelButton());
    await flush();
    expect(dialogEl('[data-testid="unsaved-changes-dialog"]')).not.toBeNull();
  }

  it("names what is still needed and marks Save and close unavailable", async () => {
    await openDialogWithBlankName();
    const blocked = dialogEl('[data-testid="unsaved-changes-save-blocked"]');
    expect(blocked?.textContent).toMatch(/Still needed/);
    expect(dialogEl('[data-testid="unsaved-changes-still-needed-host"]')).not.toBeNull();
    const saveAndClose = dialogEl('[data-testid="unsaved-changes-save-and-close"]')!;
    expect(saveAndClose.getAttribute("aria-disabled")).toBe("true");
    expect(saveAndClose.getAttribute("aria-describedby")).toBe(blocked?.id);
  });

  it("Save and close closes the dialog, focuses the first blocking field and keeps the tab", async () => {
    await openDialogWithBlankName();
    click(dialogEl('[data-testid="unsaved-changes-save-and-close"]')!);
    await settle();
    expect(useAppStore.getState().pendingCloseRequest).toBeNull();
    expect(dialogEl('[data-testid="unsaved-changes-dialog"]')).toBeNull();
    expect(useAppStore.getState().closeTab).not.toHaveBeenCalled();
    expect(useAppStore.getState().updateConnection).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(hostInput());
    expect(
      container.querySelector('[data-testid="connection-editor-blocked"]')?.textContent
    ).toMatch(/Not saved/);
  });

  it("a Still needed link in the dialog closes it and goes to that field", async () => {
    await openDialogWithBlankName();
    click(dialogEl('[data-testid="unsaved-changes-still-needed-host"]')!);
    await settle();
    expect(useAppStore.getState().pendingCloseRequest).toBeNull();
    expect(useAppStore.getState().closeTab).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(hostInput());
  });

  it("a saveable dirty form shows no blocker and Save and close stays available", async () => {
    seedConnectionsRegion({ connections: [EXISTING_CONN] });
    render();
    await flush();
    setName("Renamed");
    await flush();
    click(cancelButton());
    await flush();
    expect(dialogEl('[data-testid="unsaved-changes-save-blocked"]')).toBeNull();
    expect(
      dialogEl('[data-testid="unsaved-changes-save-and-close"]')!.hasAttribute("aria-disabled")
    ).toBe(false);
  });
});
