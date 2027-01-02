/**
 * Blank-port-policy tests for the TunnelEditor (#1444): a cleared port field
 * stays blank (`""`) — surfacing as an invalid/required field that blocks Save —
 * instead of the old `parseInt(...) || 0` coercion that snapped it back to "0".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { TunnelEditor } from "./TunnelEditor";
import { TooltipProvider } from "@/components/ui";
import type { SavedConnection } from "@/types/connection";

vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([])),
}));

const platform = vi.hoisted(() => ({ current: "linux" as "linux" | "macos" | "windows" }));
vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  getPlatform: () => platform.current,
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const TAB_ID = "tab-tun-port";
const PANEL_ID = "panel-tun-port";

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

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <TunnelEditor tabId={TAB_ID} meta={{ tunnelId: null }} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

function localPortInput(): HTMLInputElement {
  return container.querySelector<HTMLInputElement>('[data-testid="tunnel-editor-local-port"]')!;
}

function saveButton(): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>('[data-testid="tunnel-editor-save"]')!;
}

/** Set a value on a React-controlled <input> and fire the native input event. */
function setValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

setupConnectionsRegion();

describe("TunnelEditor — blank port policy (#1444)", () => {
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

  it("renders the local port as a number input", async () => {
    await render();
    const input = localPortInput();
    expect(input.type).toBe("number");
    expect(input.value).toBe("8080");
  });

  it("keeps a cleared port blank instead of snapping it back to 0", async () => {
    await render();
    setValue(localPortInput(), "");
    expect(localPortInput().value).toBe("");
  });

  it("marks Save aria-disabled while a port is blank", async () => {
    await render();
    setValue(localPortInput(), "");
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
  });
});

describe("TunnelEditor — a port below 1024 on Linux (#10149)", () => {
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
    platform.current = "linux";
    vi.clearAllMocks();
  });

  const note = () => container.querySelector('[data-testid="tunnel-editor-port-privileged"]');

  it("warns under the port on Linux and still allows Save", async () => {
    await render();
    expect(note()).toBeNull();
    const saveable = saveButton().getAttribute("aria-disabled");
    setValue(localPortInput(), "80");
    expect(note()?.textContent).toContain(
      "On Linux, only an administrator may open a port below 1024"
    );
    // A warning, never a refusal: Save is as it was with 8080.
    expect(saveButton().getAttribute("aria-disabled")).toBe(saveable);
    expect(localPortInput().getAttribute("aria-invalid")).not.toBe("true");
    setValue(localPortInput(), "1024");
    expect(note()).toBeNull();
  });

  it("says nothing on macOS or Windows", async () => {
    for (const other of ["macos", "windows"] as const) {
      platform.current = other;
      await render();
      setValue(localPortInput(), "80");
      expect(note(), other).toBeNull();
    }
  });
});
