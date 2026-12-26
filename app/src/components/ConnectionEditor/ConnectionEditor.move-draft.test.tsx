/**
 * "Move tabs" carries a dirty connection editor's unsaved values to another
 * window (#4500): the editor mounted for the moved tab shows them and is
 * dirty, nothing is saved on the way, and a secret typed into the form never
 * leaves it: the field reopens empty.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import {
  expectSecretStaysInMemory,
  hydrateInDestination,
  moveTabs,
  seedSingleTab,
} from "@/test/formDraftMove";
import { clearEditorBuffers } from "@/utils/editorBufferRegistry";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionTypeInfo, SavedConnection } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";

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

const TOKEN_TYPE: ConnectionTypeInfo = {
  typeId: "tokenized",
  displayName: "Tokenized",
  icon: "terminal",
  schema: {
    groups: [
      {
        key: "conn",
        label: "Connection",
        fields: [
          { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
          { key: "apiToken", label: "API Token", fieldType: { type: "password" }, required: false },
        ],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

const CONN: SavedConnection = {
  id: "tok-1",
  name: "Token Server",
  config: { type: "tokenized", config: { host: "10.0.0.9" } },
  folderId: null,
};

let container: HTMLDivElement;
let root: Root;

function editorTab(): TerminalTab {
  return {
    id: "tab-src",
    sessionId: null,
    title: "Edit: Token Server",
    connectionType: "local",
    contentType: "connection-editor",
    config: { type: "local", config: {} },
    panelId: "panel-src",
    isActive: true,
    connectionEditorMeta: { connectionId: CONN.id, folderId: null },
  };
}

/** `parent` is the element the editor renders under: a new one re-mounts it (#9227). */
function render(tabId: string, parent = "panel-1") {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <div key={parent}>
          <ConnectionEditor
            key={tabId}
            tabId={tabId}
            meta={{ connectionId: CONN.id, folderId: null }}
            isVisible={true}
          />
        </div>
      </TooltipProvider>
    );
  });
}

/**
 * The in-panel editor, plus the zoom overlay's editor of the same tab while
 * `zoomed` (#9250): maximizing mounts a second editor, Restore unmounts it.
 */
function renderZoom(tabId: string, zoomed: boolean) {
  const editor = (
    <ConnectionEditor
      key={tabId}
      tabId={tabId}
      meta={{ connectionId: CONN.id, folderId: null }}
      isVisible={true}
    />
  );
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <div key="panel-1" data-testid="in-panel">
          {editor}
        </div>
        {zoomed && (
          <div key="zoom" data-testid="zoom-overlay">
            {editor}
          </div>
        )}
      </TooltipProvider>
    );
  });
}

async function flush() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const input = (selector: string) => container.querySelector<HTMLInputElement>(selector)!;

function setInput(selector: string, value: string) {
  const el = input(selector);
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function setInputIn(scope: string, selector: string, value: string) {
  setInput(`[data-testid="${scope}"] ${selector}`, value);
}

const NAME = '[data-testid="connection-editor-name-input"]';
const HOST = '[data-testid="field-host"]';
const TOKEN = '[data-testid="field-apiToken"]';

setupConnectionsRegion();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  resetRuntimeCache();
  clearEditorBuffers();
  seedConnectionsRegion({ connections: [CONN] });
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    connectionTypes: [TOKEN_TYPE],
    credentialStoreStatus: { mode: "none", status: "unlocked" },
    updateConnection: vi.fn(),
    addConnection: vi.fn(),
  });
  mockedInvoke.mockImplementation(() => Promise.resolve(false));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("ConnectionEditor — Move tabs carries the unsaved draft (#4500)", () => {
  it("a dirty connection editor reappears dirty with its values, its typed secret empty", async () => {
    seedSingleTab(editorTab());
    render("tab-src");
    await flush();
    setInput(NAME, "Token Server (edited)");
    setInput(HOST, "10.0.0.10");
    setInput(TOKEN, "s3cret-token");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);

    await useAppStore.getState().prepareWindowClose([{ label: "win-1" }]);
    expect(useAppStore.getState().pendingWindowClose?.dirtyEditors).toEqual([
      {
        tabId: "tab-src",
        title: "Edit: Token Server",
        movable: true,
        clearedSecrets: ["API Token"],
      },
    ]);

    const record = await moveTabs();
    expect(JSON.stringify(record)).not.toContain("s3cret-token");
    expectSecretStaysInMemory("s3cret-token");
    expect(record.tab.editorDirty).toBe(true);

    act(() => root.unmount());
    root = createRoot(container);
    const newTabId = hydrateInDestination(record, "panel-dst");
    render(newTabId);
    await flush();

    expect(input(NAME).value).toBe("Token Server (edited)");
    expect(input(HOST).value).toBe("10.0.0.10");
    expect(input(TOKEN).value).toBe("");
    expect(useAppStore.getState().editorDirtyTabs[newTabId]).toBe(true);
    expect(useAppStore.getState().updateConnection).not.toHaveBeenCalled();
    expect(useAppStore.getState().addConnection).not.toHaveBeenCalled();
  });

  it("a moved draft compares against the saved connection: reverting it is clean", async () => {
    seedSingleTab(editorTab());
    render("tab-src");
    await flush();
    setInput(NAME, "Renamed");

    const record = await moveTabs();
    act(() => root.unmount());
    root = createRoot(container);
    const newTabId = hydrateInDestination(record, "panel-dst");
    render(newTabId);
    await flush();
    expect(useAppStore.getState().editorDirtyTabs[newTabId]).toBe(true);

    setInput(NAME, "Token Server");
    await flush();
    expect(useAppStore.getState().editorDirtyTabs[newTabId]).toBe(false);
  });

  it("a clean connection editor moves without a draft", async () => {
    seedSingleTab(editorTab());
    render("tab-src");
    await flush();

    const record = await moveTabs();
    expect(record.tab.formDraft).toBeUndefined();
    expect(record.tab.editorDirty).toBeUndefined();
  });
});

describe("ConnectionEditor — a re-mount in the same window keeps the draft (#9227)", () => {
  it("keeps the unsaved values and the unsaved mark when the tab is split or moved", async () => {
    seedSingleTab(editorTab());
    render("tab-src");
    await flush();
    setInput(NAME, "Token Server (edited)");
    setInput(HOST, "10.0.0.10");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);

    render("tab-src", "panel-2");
    await flush();

    expect(input(NAME).value).toBe("Token Server (edited)");
    expect(input(HOST).value).toBe("10.0.0.10");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);
    expect(useAppStore.getState().updateConnection).not.toHaveBeenCalled();
  });

  it("a clean editor re-mounts clean", async () => {
    seedSingleTab(editorTab());
    render("tab-src");
    await flush();

    render("tab-src", "panel-2");
    await flush();

    expect(input(NAME).value).toBe("Token Server");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBeFalsy();
  });
});

describe("ConnectionEditor — maximize and typed secrets (#9250)", () => {
  it("keeps the edits made while maximized after Restore, with the right unsaved mark", async () => {
    seedSingleTab(editorTab());
    renderZoom("tab-src", false);
    await flush();

    renderZoom("tab-src", true);
    await flush();
    setInputIn("zoom-overlay", NAME, "Edited while maximized");
    setInputIn("zoom-overlay", HOST, "10.0.0.42");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);

    renderZoom("tab-src", false);
    await flush();

    expect(input(`[data-testid="in-panel"] ${NAME}`).value).toBe("Edited while maximized");
    expect(input(`[data-testid="in-panel"] ${HOST}`).value).toBe("10.0.0.42");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);
    // The in-panel editor owns the edits now: reverting them there is clean.
    setInput(NAME, "Token Server");
    setInput(HOST, "10.0.0.9");
    await flush();
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(false);
    expect(useAppStore.getState().updateConnection).not.toHaveBeenCalled();
  });

  it("keeps a typed secret through maximize and Restore", async () => {
    seedSingleTab(editorTab());
    renderZoom("tab-src", false);
    await flush();
    setInput(TOKEN, "s3cret-token");

    renderZoom("tab-src", true);
    await flush();
    expect(input(`[data-testid="zoom-overlay"] ${TOKEN}`).value).toBe("s3cret-token");
    setInputIn("zoom-overlay", TOKEN, "n3w-token");

    renderZoom("tab-src", false);
    await flush();
    expect(input(`[data-testid="in-panel"] ${TOKEN}`).value).toBe("n3w-token");
    expectSecretStaysInMemory("s3cret-token");
    expectSecretStaysInMemory("n3w-token");
  });

  it("keeps a typed secret when the tab is split or moved in the window, in memory only", async () => {
    seedSingleTab(editorTab());
    render("tab-src");
    await flush();
    setInput(HOST, "10.0.0.10");
    setInput(TOKEN, "s3cret-token");

    render("tab-src", "panel-2");
    await flush();

    expect(input(HOST).value).toBe("10.0.0.10");
    expect(input(TOKEN).value).toBe("s3cret-token");
    expect(useAppStore.getState().editorDirtyTabs["tab-src"]).toBe(true);
    expectSecretStaysInMemory("s3cret-token");
  });

  it("keeps it when the editor unmounts first and mounts again later", async () => {
    seedSingleTab(editorTab());
    render("tab-src");
    await flush();
    setInput(TOKEN, "s3cret-token");

    act(() => root.render(<></>));
    render("tab-src", "panel-2");
    await flush();

    expect(input(TOKEN).value).toBe("s3cret-token");
    expectSecretStaysInMemory("s3cret-token");
  });

  it("still clears it from a draft moved to another window after an in-window split", async () => {
    seedSingleTab(editorTab());
    render("tab-src");
    await flush();
    setInput(TOKEN, "s3cret-token");
    render("tab-src", "panel-2");
    await flush();
    expect(input(TOKEN).value).toBe("s3cret-token");

    const record = await moveTabs();
    expect(record.tab.editorDirty).toBe(true);
    expect(JSON.stringify(record)).not.toContain("s3cret-token");
    expectSecretStaysInMemory("s3cret-token");
  });
});
