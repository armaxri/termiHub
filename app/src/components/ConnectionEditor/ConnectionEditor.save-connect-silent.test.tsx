/**
 * Save and connect never does nothing (#6079): a click either saves and
 * connects, or says on screen why it did not.
 */
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { flushAsync, flushMacrotask } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { getAllTabsAcrossGroupTrees } from "@/store/layoutSelectors";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider, toast } from "@/components/ui";
import type { ConnectionTypeInfo, SavedConnection } from "@/types/connection";

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
      failure(f: ToastFailure) {
        return failureTo(this.error, f);
      },
      info: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});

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

const TELNET_TYPE: ConnectionTypeInfo = {
  typeId: "telnet",
  displayName: "Telnet",
  icon: "telnet",
  schema: {
    groups: [
      {
        key: "connection",
        label: "Connection",
        fields: [
          { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
          { key: "port", label: "Port", fieldType: { type: "port" }, required: false },
        ],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

/** The type a new connection's editor starts on. */
const LOCAL_TYPE: ConnectionTypeInfo = {
  ...TELNET_TYPE,
  typeId: "local",
  displayName: "Local",
  icon: "local",
};

const EXISTING: SavedConnection = {
  id: "Lab switch",
  name: "Lab switch",
  config: { type: "telnet", config: { host: "10.0.0.5", port: 23 } },
  folderId: null,
};

/** The id the (mocked) backend stores the saved connection under. */
let persistedId: string;
/** When set, `save_connection` rejects with this message. */
let saveFailure: string | null;

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
    await flushMacrotask();
  });
}

async function render(connectionId: string) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor
          tabId="tab-save-connect-id"
          meta={{ connectionId, folderId: null }}
          isVisible={true}
        />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

function setValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function saveAndConnect() {
  const btn = container.querySelector<HTMLButtonElement>(
    '[data-testid="connection-editor-save-connect"]'
  );
  expect(btn).not.toBeNull();
  await act(async () => {
    btn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  await flush();
  await flushAsync();
}

/** The terminal tabs opened so far (the editor's own tab excluded). */
function terminalTabs() {
  return getAllTabsAcrossGroupTrees().filter((t) => t.contentType === "terminal");
}

const blocked = () =>
  container.querySelector('[data-testid="connection-editor-blocked"]')?.textContent ?? "";

describe("ConnectionEditor — Save and connect never does nothing (#6079)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    persistedId = "Lab switch";
    saveFailure = null;
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "save_connection") {
        return saveFailure === null
          ? Promise.resolve(persistedId)
          : Promise.reject(new Error(saveFailure));
      }
      if (cmd === "load_connections_and_folders")
        return Promise.resolve({ connections: [EXISTING], folders: [] });
      return Promise.resolve(null);
    });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [LOCAL_TYPE, TELNET_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("says why when what blocks it is on another page of the editor", async () => {
    seedConnectionsRegion({ connections: [{ ...EXISTING, iconColor: "not a color" }] });
    await render(EXISTING.id);
    await saveAndConnect();
    expect(terminalTabs()).toHaveLength(0);
    expect(blocked()).toContain("Appearance");
    expect(blocked()).toContain("Choose a palette color");
    // It shows the page that has it.
    expect(container.querySelector('[data-testid="settings-nav-appearance"]')?.className).toContain(
      "active"
    );
  });

  it("says why for a missing field, and the note goes once it is fixed", async () => {
    seedConnectionsRegion({ connections: [EXISTING] });
    await render("new");
    await flush();
    await act(async () =>
      setValue(
        container.querySelector<HTMLInputElement>('[data-testid="connection-editor-name-input"]')!,
        "Core router"
      )
    );
    await flush();
    await saveAndConnect();
    expect(terminalTabs()).toHaveLength(0);
    expect(blocked()).toBe("Not saved. Still needed: host");
    await act(async () =>
      setValue(container.querySelector<HTMLInputElement>('[data-testid="field-host"]')!, "10.0.0.1")
    );
    await flush();
    expect(blocked()).toBe("");
    // Broken again: nothing says so before the next click.
    await act(async () =>
      setValue(container.querySelector<HTMLInputElement>('[data-testid="field-host"]')!, "")
    );
    await flush();
    expect(blocked()).toBe("");
  });

  it("names every missing field once a click was blocked, each a link (#8298)", async () => {
    // A type with two required fields, so a blocked save has two to name.
    act(() =>
      useAppStore.setState({
        connectionTypes: [
          {
            ...LOCAL_TYPE,
            schema: {
              groups: [
                {
                  key: "connection",
                  label: "Connection",
                  fields: [
                    { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
                    {
                      key: "username",
                      label: "Username",
                      fieldType: { type: "text" },
                      required: true,
                    },
                  ],
                },
              ],
            },
          },
          TELNET_TYPE,
        ],
      })
    );
    seedConnectionsRegion({ connections: [EXISTING] });
    await render("new");
    await flush();
    await saveAndConnect();
    expect(terminalTabs()).toHaveLength(0);
    // Not "Not saved: Host: Host is required": every field, named once.
    expect(blocked()).toBe("Not saved. Still needed: host, username");
    const line = container.querySelector('[data-testid="connection-editor-blocked"]')!;
    expect(line.querySelector('[data-testid="connection-editor-still-needed-host"]')?.tagName).toBe(
      "BUTTON"
    );
    expect(
      line.querySelector('[data-testid="connection-editor-still-needed-username"]')?.tagName
    ).toBe("BUTTON");
    // The line takes its own wrapping row in the footer (#8296).
    expect(
      container
        .querySelector('[data-testid="connection-editor-actions"]')
        ?.classList.contains("connection-editor__actions--status-row")
    ).toBe(true);
  });

  it("names a duplicate name beside the fields still needed", async () => {
    seedConnectionsRegion({ connections: [EXISTING] });
    await render("new");
    await flush();
    await act(async () =>
      setValue(
        container.querySelector<HTMLInputElement>('[data-testid="connection-editor-name-input"]')!,
        "Lab switch"
      )
    );
    await flush();
    await saveAndConnect();
    expect(blocked()).toContain("Not saved. Still needed: host");
    expect(blocked()).toContain("already exists");
  });

  it("names a duplicate name", async () => {
    seedConnectionsRegion({ connections: [EXISTING] });
    await render("new");
    await flush();
    await act(async () =>
      setValue(container.querySelector<HTMLInputElement>('[data-testid="field-host"]')!, "10.0.0.1")
    );
    await act(async () =>
      setValue(
        container.querySelector<HTMLInputElement>('[data-testid="connection-editor-name-input"]')!,
        "Lab switch"
      )
    );
    await flush();
    await saveAndConnect();
    expect(blocked()).toContain("already exists");
  });

  it("says what is still needed before any click (#6321)", async () => {
    const stillNeeded = () =>
      container.querySelector('[data-testid="connection-editor-still-needed"]')?.textContent ?? "";
    seedConnectionsRegion({ connections: [EXISTING] });
    await render("new");
    await flush();
    // A new connection: no host yet. The name comes from the target (#6646),
    // so it is not needed.
    expect(stillNeeded()).toBe("Still needed: host");
    await act(async () =>
      setValue(container.querySelector<HTMLInputElement>('[data-testid="field-host"]')!, "10.0.0.1")
    );
    await flush();
    expect(stillNeeded()).toBe("");
  });

  it("links each still-needed field to the field itself (#7912)", async () => {
    seedConnectionsRegion({ connections: [EXISTING] });
    await render("new");
    await flush();
    const host = container.querySelector<HTMLInputElement>('[data-testid="field-host"]')!;
    const link = container.querySelector<HTMLButtonElement>(
      '[data-testid="connection-editor-still-needed-host"]'
    );
    expect(link?.tagName).toBe("BUTTON");
    expect(link?.textContent).toBe("host");
    expect(document.activeElement).not.toBe(host);
    // The editor focuses on the next frame; run frames at once.
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 0;
    });
    await act(async () => link!.click());
    await flushAsync();
    raf.mockRestore();
    expect(document.activeElement).toBe(host);
  });

  it("shows the type's own fields before Description and Favorite (#7912)", async () => {
    seedConnectionsRegion({ connections: [EXISTING] });
    await render("new");
    await flush();
    const host = container.querySelector('[data-testid="field-host"]')!;
    const description = container.querySelector(
      '[data-testid="connection-editor-description-input"]'
    )!;
    const type = container.querySelector('[data-testid="connection-editor-type-select"]')!;
    const name = container.querySelector('[data-testid="connection-editor-name-input"]')!;
    const follows = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    // Type, Name, then the type's fields, then the optional Details block.
    expect(follows(type, name)).toBe(true);
    expect(follows(name, host)).toBe(true);
    expect(follows(host, description)).toBe(true);
    expect(
      container.querySelector('[data-testid="connection-editor-details"]')?.contains(description)
    ).toBe(true);
  });

  it("gives way to the blocked-click line once a click was blocked", async () => {
    const stillNeeded = () =>
      container.querySelector('[data-testid="connection-editor-still-needed"]')?.textContent ?? "";
    seedConnectionsRegion({ connections: [EXISTING] });
    await render("new");
    await flush();
    await saveAndConnect();
    expect(blocked()).not.toBe("");
    expect(stillNeeded()).toBe("");
  });

  it("names a filled-in but wrong value under Fix, not Still needed (#8324)", async () => {
    const stillNeeded = () =>
      container.querySelector('[data-testid="connection-editor-still-needed"]')?.textContent ?? "";
    seedConnectionsRegion({ connections: [EXISTING] });
    await render("new");
    await flush();
    await act(async () =>
      setValue(container.querySelector<HTMLInputElement>('[data-testid="field-port"]')!, "99999")
    );
    await flush();
    // The host is empty: still needed. The port has a value: it needs fixing.
    expect(stillNeeded()).toBe("Still needed: host · Fix: port");
    await saveAndConnect();
    expect(terminalTabs()).toHaveLength(0);
    expect(blocked()).toBe("Not saved. Still needed: host · Fix: port");
    const line = container.querySelector('[data-testid="connection-editor-blocked"]')!;
    expect(line.querySelector('[data-testid="connection-editor-still-needed-port"]')?.tagName).toBe(
      "BUTTON"
    );
    // With the host filled in, only the port is left to fix.
    await act(async () =>
      setValue(container.querySelector<HTMLInputElement>('[data-testid="field-host"]')!, "10.0.0.1")
    );
    await flush();
    expect(blocked()).toBe("Not saved. Fix: port");
  });

  it("never shows success for a refused Save or Save and connect (#8325)", async () => {
    seedConnectionsRegion({ connections: [EXISTING] });
    await render("new");
    await flush();
    const button = (id: string) =>
      container.querySelector<HTMLButtonElement>(`[data-testid="connection-editor-${id}"]`)!;
    await saveAndConnect();
    await act(async () => {
      button("save").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(blocked()).toBe("Not saved. Still needed: host");
    // Filling the last field within the flash's time must not show success.
    await act(async () =>
      setValue(container.querySelector<HTMLInputElement>('[data-testid="field-host"]')!, "10.0.0.1")
    );
    await flush();
    for (const id of ["save", "save-connect", "test"]) {
      expect(button(id).className).not.toContain("ui-btn--success");
    }
  });

  it("still flashes success for a save that happened (#8325)", async () => {
    seedConnectionsRegion({ connections: [EXISTING] });
    await render(EXISTING.id);
    await flush();
    const save = container.querySelector<HTMLButtonElement>(
      '[data-testid="connection-editor-save"]'
    )!;
    await act(async () => {
      save.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(mockedInvoke).toHaveBeenCalledWith("save_connection", expect.anything());
    expect(save.className).toContain("ui-btn--success");
  });

  it("says so when connecting fails in a way nobody expected", async () => {
    seedConnectionsRegion({ connections: [EXISTING] });
    await render(EXISTING.id);
    act(() =>
      useAppStore.setState({
        addTab: () => {
          throw new Error("no room for another tab");
        },
      })
    );
    await saveAndConnect();
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
      expect.stringMatching(/^Couldn't connect to “Lab switch” — .*no room for another tab/)
    );
  });
});
