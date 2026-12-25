import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend } from "@/test/fakeBackend";
import { CONNECTION_EDITOR_MOUNT } from "@/test/connectionEditorBackend";
import { useAppStore } from "@/store/appStore";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionTypeInfo, SavedConnection } from "@/types/connection";
import type { SettingsField } from "@/types/generated/SettingsField";

// ---------------------------------------------------------------------------
// #8888: a new SSH connection's tunnels section offers "Save and add tunnel".
// It saves once through the normal Save gate, keeps the editor open as the
// saved connection's own editor ("Edit: <name>", clean), and opens the tunnel
// editor with that connection chosen. A form that cannot save refuses the
// click the way Save does.
// ---------------------------------------------------------------------------

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function text(key: string): SettingsField {
  return { key, label: key, fieldType: { type: "text" }, required: false };
}

const SSH: ConnectionTypeInfo = {
  typeId: "ssh",
  displayName: "SSH",
  icon: "ssh",
  schema: { groups: [{ key: "g", label: "Connection", fields: [text("host"), text("username")] }] },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

const TAB = "tab-save-and-add";
const SAVED_ID = "Bastion";

let container: HTMLDivElement;
let root: Root;
let addConnection: ReturnType<typeof vi.fn<(c: SavedConnection) => Promise<string | null>>>;
const openTunnelEditorTab = vi.fn();
const closeTab = vi.fn();

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function setInput(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }
}

/** The editor as SplitView renders it: its meta comes from the tab's content. */
function EditorFromStore() {
  const meta = useAppStore((s) => s.tabContent[TAB]?.connectionEditorMeta);
  if (!meta) return null;
  return <ConnectionEditor tabId={TAB} meta={meta} isVisible={true} />;
}

function renderEditor(): void {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <EditorFromStore />
      </TooltipProvider>
    );
  });
}

async function chooseSsh(): Promise<void> {
  const trigger = q("connection-editor-type-select");
  if (!trigger) throw new Error("type select trigger not found");
  for (let i = 0; i < 3 && document.querySelectorAll(".ui-select__item").length === 0; i++) {
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
      );
    });
  }
  const option = Array.from(document.querySelectorAll<HTMLElement>(".ui-select__item")).find(
    (o) => o.getAttribute("data-value") === "ssh"
  );
  if (!option) throw new Error("ssh option not found");
  act(() => option.click());
  await flush();
}

async function newSshConnection(name: string): Promise<void> {
  renderEditor();
  await flush();
  await chooseSsh();
  setInput(q("connection-editor-name-input") as HTMLInputElement, name);
  setInput(q("field-host") as HTMLInputElement, "bastion.example");
  setInput(q("field-username") as HTMLInputElement, "ops");
  await flush();
}

async function clickSaveAndAdd(): Promise<void> {
  const button = q("connection-port-forwarding-save-and-add");
  expect(button).not.toBeNull();
  await act(async () => {
    button!.click();
  });
  await flush();
}

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  resetRuntimeCache();
  // The persist stores the connection under its name-derived id.
  addConnection = vi.fn((c: SavedConnection) => {
    seedConnectionsRegion({ connections: [{ ...c, id: SAVED_ID }] });
    return Promise.resolve<string | null>(SAVED_ID);
  });
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    connectionTypes: [SSH],
    credentialStoreStatus: { mode: "none", status: "unlocked" },
    addConnection,
    openTunnelEditorTab,
    closeTab,
    tabContent: {
      [TAB]: {
        id: TAB,
        title: "New connection",
        contentType: "connection-editor",
        connectionEditorMeta: { connectionId: "new", folderId: null },
      } as never,
    },
  });
  seedConnectionsRegion({
    connections: [
      {
        id: "Taken",
        name: "Taken",
        folderId: null,
        config: { type: "ssh", config: { host: "taken.example", username: "u" } },
      } as SavedConnection,
    ],
  });
  fakeBackend({ ...CONNECTION_EDITOR_MOUNT, resolve_credential: () => null });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("ConnectionEditor — Save and add tunnel (#8888)", () => {
  it("a new SSH connection's tunnels section offers Save and add tunnel", async () => {
    await newSshConnection("Bastion");
    const button = q("connection-port-forwarding-save-and-add");
    expect(button?.textContent).toBe("Save and add tunnel");
    expect(q("connection-port-forwarding-add")).toBeNull();
  });

  it("saves once, stays open as the saved connection's editor and opens the tunnel editor", async () => {
    await newSshConnection("Bastion");
    await clickSaveAndAdd();

    expect(addConnection).toHaveBeenCalledTimes(1);
    expect(addConnection.mock.calls[0][0].name).toBe("Bastion");
    expect(closeTab).not.toHaveBeenCalled();

    const content = useAppStore.getState().tabContent[TAB];
    expect(content.connectionEditorMeta?.connectionId).toBe(SAVED_ID);
    expect(content.title).toBe("Edit: Bastion");
    expect(useAppStore.getState().editorDirtyTabs[TAB]).toBe(false);

    expect(openTunnelEditorTab).toHaveBeenCalledTimes(1);
    expect(openTunnelEditorTab).toHaveBeenCalledWith(null, { sshConnectionId: SAVED_ID });

    // The editor is still there, now with the saved connection's tunnels.
    expect(q("connection-editor-name-input")).not.toBeNull();
    expect(q("connection-port-forwarding-add")).not.toBeNull();
    expect(q("connection-port-forwarding-save-and-add")).toBeNull();
  });

  it("refuses the click like Save when the form cannot save", async () => {
    await newSshConnection("Taken");
    const button = q("connection-port-forwarding-save-and-add");
    expect(button?.getAttribute("aria-disabled")).toBe("true");
    expect(button?.getAttribute("data-invalid")).toBe("true");
    expect(container.textContent).not.toContain("Not saved");

    await clickSaveAndAdd();

    expect(addConnection).not.toHaveBeenCalled();
    expect(openTunnelEditorTab).not.toHaveBeenCalled();
    expect(useAppStore.getState().tabContent[TAB].connectionEditorMeta?.connectionId).toBe("new");
    // The same refused-save answer as Save: the footer starts with "Not saved".
    expect(container.textContent).toContain("Not saved");
  });
});
