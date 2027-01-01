/**
 * Keyboard-interaction tests for the TunnelEditor (#1341): Enter from a
 * single-line field runs the primary action (Save and start for a new tunnel,
 * #5810), Escape cancels, and Cmd/Ctrl+S runs Save, never Save and start
 * (#10061).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { TunnelEditor } from "./TunnelEditor";
import { TooltipProvider } from "@/components/ui";
import { tooltipOf } from "@/test/tooltip";
import type { SavedConnection } from "@/types/connection";

vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const TAB_ID = "tab-tun-1";
const PANEL_ID = "panel-tun-1";

const SSH_CONN: SavedConnection = {
  id: "ssh-1",
  name: "My SSH",
  config: { type: "ssh", config: { host: "h", username: "u" } },
  folderId: null,
};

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
        <TunnelEditor tabId={TAB_ID} meta={{ tunnelId: null }} isVisible={true} />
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
  return container.querySelector<HTMLInputElement>('[data-testid="tunnel-editor-name"]')!;
}

function key(el: HTMLElement, k: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
}

/** Set a value on a React-controlled <input> and fire the native input event. */
function setValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Cmd/Ctrl+S as the platform has it; jsdom's user agent is not a Mac's: Ctrl. */
function ctrlS(el: HTMLElement): KeyboardEvent {
  act(() => el.focus());
  const ev = new KeyboardEvent("keydown", {
    key: "s",
    code: "KeyS",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    el.dispatchEvent(ev);
  });
  return ev;
}

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

setupConnectionsRegion();

describe("TunnelEditor — keyboard interaction (#1341)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    seedConnectionsRegion({ connections: [SSH_CONN] });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      tunnels: [],
      saveTunnel: vi.fn(() => Promise.resolve()),
      startTunnel: vi.fn(() => Promise.resolve()),
      closeTab: vi.fn(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    seedLayoutState({ rootPanel: ROOT_PANEL as any });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("saves and starts a new tunnel on Enter from the name field (#5810)", async () => {
    render();
    await flush();
    setValue(nameInput(), "Dev DB");
    key(nameInput(), "Enter");
    await flush();
    expect(useAppStore.getState().saveTunnel).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().startTunnel).toHaveBeenCalledTimes(1);
  });

  it("does not save on Enter while the name is blank", async () => {
    render();
    await flush();
    // Name starts empty — Save is disabled, so Enter is a no-op.
    key(nameInput(), "Enter");
    await flush();
    expect(useAppStore.getState().saveTunnel).not.toHaveBeenCalled();
  });

  it("cancels (closes the tab) on Escape", async () => {
    render();
    await flush();
    key(nameInput(), "Escape");
    await flush();
    expect(useAppStore.getState().closeTab).toHaveBeenCalledWith(TAB_ID, PANEL_ID);
    expect(useAppStore.getState().saveTunnel).not.toHaveBeenCalled();
  });

  it("saves without starting on Ctrl+S, though Save and start is primary (#10061)", async () => {
    render();
    await flush();
    setValue(nameInput(), "Dev DB");
    expect(ctrlS(nameInput()).defaultPrevented).toBe(true);
    await flush();
    expect(useAppStore.getState().saveTunnel).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().startTunnel).not.toHaveBeenCalled();
  });

  it("does not save on Ctrl+S while the name is blank, and says so as a click does", async () => {
    render();
    await flush();
    ctrlS(nameInput());
    await flush();
    expect(useAppStore.getState().saveTunnel).not.toHaveBeenCalled();
    expect(q("tunnel-editor-still-needed")?.textContent).toMatch(/^Not saved/);
  });

  it("shows the key on the Save button's tooltip (#10061)", async () => {
    render();
    await flush();
    expect(tooltipOf(q("tunnel-editor-save"))).toBe("Save (Ctrl+S)");
  });
});
