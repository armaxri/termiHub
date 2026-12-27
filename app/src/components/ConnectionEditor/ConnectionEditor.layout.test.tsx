/**
 * Connection editor layout (#5835) and the inline test result's lifetime (#5879).
 *
 * - Type comes first: it decides every field below it.
 * - "Fill from ~/.ssh/config…" is a compact link beside the Host label, not a
 *   block above the form.
 * - The footer has one layout in create and edit: Test (secondary, #6732) with its result
 *   on the left; Cancel and the saves on the right, primary right-most (#5755).
 * - A type without a terminal has no Terminal page.
 * - The inline test result only describes the settings currently in the form.
 * - The SSH page reads in task order (#8890): Set up SSH agent under Method,
 *   the route after Authentication, both forwarding toggles in Advanced,
 *   Details last, and the jump-host chain fill only while jump hosts are on.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionEditorMeta } from "@/types/terminal";
import type { ConnectionTypeInfo, SavedConnection } from "@/types/connection";

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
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

const HOST_PORT = {
  groups: [
    {
      key: "connection",
      label: "Connection",
      fields: [
        { key: "host", label: "Host", fieldType: { type: "text" as const }, required: false },
        { key: "port", label: "Port", fieldType: { type: "port" as const }, required: false },
      ],
    },
  ],
};

const CAPS = { monitoring: false, fileBrowser: false, resize: true, persistent: false };

const LOCAL_TYPE: ConnectionTypeInfo = {
  typeId: "local",
  displayName: "Local",
  icon: "local",
  schema: HOST_PORT,
  capabilities: CAPS,
};
const SSH_TYPE: ConnectionTypeInfo = { ...LOCAL_TYPE, typeId: "ssh", displayName: "SSH" };
/** A terminal-less type, like VNC / RDP. */
const VNC_TYPE: ConnectionTypeInfo = {
  ...LOCAL_TYPE,
  typeId: "vnc",
  displayName: "VNC",
  capabilities: { ...CAPS, graphical: true, terminal: false },
};

const EXISTING_SSH: SavedConnection = {
  id: "web",
  name: "web",
  config: { type: "ssh", config: { host: "web.example.com", port: 22 } },
  folderId: null,
};
const EXISTING_VNC: SavedConnection = {
  id: "desk",
  name: "desk",
  config: { type: "vnc", config: { host: "desk.example.com", port: 5900 } },
  folderId: null,
};

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

let container: HTMLDivElement;
let root: Root;

async function render(meta: ConnectionEditorMeta) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor tabId="tab-layout" meta={meta} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

function q(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

function precedes(a: Element, b: Element): boolean {
  return !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function setValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  await flushAsync();
}

/** The footer's buttons in DOM (= visual) order. */
function footerOrder(): string[] {
  return Array.from(q("connection-editor-actions")!.querySelectorAll("button")).map(
    (b) => b.getAttribute("data-testid") ?? ""
  );
}

function navLabels(): string[] {
  return Array.from(container.querySelectorAll(".connection-editor__body nav button, [role=tab]"))
    .map((b) => b.textContent?.trim() ?? "")
    .filter(Boolean);
}

describe("ConnectionEditor layout (#5835)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "save_connection") return Promise.resolve("persisted-id");
      if (cmd === "test_connection") return Promise.resolve(undefined);
      if (cmd === "load_connections_and_folders")
        return Promise.resolve({ connections: [EXISTING_SSH, EXISTING_VNC], folders: [] });
      return Promise.resolve(null);
    });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [LOCAL_TYPE, SSH_TYPE, VNC_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    seedConnectionsRegion({ connections: [EXISTING_SSH, EXISTING_VNC] });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("puts Type before Name", async () => {
    await render({ connectionId: "new", folderId: null });
    const type = q("connection-editor-type-select")!;
    const name = q("connection-editor-name-input")!;
    expect(precedes(type, name)).toBe(true);
  });

  it("puts Fill from ~/.ssh/config beside the Host label, not above the form", async () => {
    await render({ connectionId: EXISTING_SSH.id, folderId: null });
    const link = q("ssh-config-import-connection-open")!;
    expect(link).not.toBeNull();
    expect(q("dynamic-field-host")!.contains(link)).toBe(true);
    expect(q("ssh-config-import-section")).toBeNull();
    expect(link.textContent).toBe("Fill from ~/.ssh/config…");
  });

  it("keeps the footer order in create and edit: Test left, primary right-most", async () => {
    await render({ connectionId: "new", folderId: null });
    const created = footerOrder();
    expect(created).toEqual([
      "connection-editor-test",
      "connection-editor-cancel",
      "connection-editor-save",
      "connection-editor-save-connect",
    ]);
    expect(q("connection-editor-test")!.classList.contains("ui-btn--secondary")).toBe(true);
    act(() => root.unmount());
    root = createRoot(container);

    await render({ connectionId: EXISTING_SSH.id, folderId: null });
    expect(footerOrder()).toEqual([
      "connection-editor-test",
      "connection-editor-cancel",
      "connection-editor-save-connect",
      "connection-editor-save",
    ]);
  });

  it("keeps Test and its result in the footer's left group", async () => {
    await render({ connectionId: "new", folderId: null });
    const left = container.querySelector(".connection-editor__actions-test")!;
    expect(left.contains(q("connection-editor-test"))).toBe(true);
    expect(left.contains(q("connection-editor-test-result"))).toBe(true);
    expect(left.contains(q("connection-editor-cancel"))).toBe(false);
  });

  it("hides the Terminal page for a type without a terminal", async () => {
    await render({ connectionId: EXISTING_VNC.id, folderId: null });
    expect(navLabels()).toContain("Appearance");
    expect(navLabels()).not.toContain("Terminal");
    act(() => root.unmount());
    root = createRoot(container);

    await render({ connectionId: EXISTING_SSH.id, folderId: null });
    expect(navLabels()).toContain("Terminal");
  });
});

/** A ResizeObserver stub that records what it observes, so a test can resize it. */
function installRecordingResizeObserver() {
  const original = globalThis.ResizeObserver;
  const observed: Array<{ el: Element; cb: ResizeObserverCallback; ro: ResizeObserver }> = [];
  globalThis.ResizeObserver = class {
    constructor(private cb: ResizeObserverCallback) {}
    observe(el: Element) {
      observed.push({ el, cb: this.cb, ro: this as unknown as ResizeObserver });
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  /** Report `width` (layout px) for every observer on the element with `testId`. */
  function resize(testId: string, width: number) {
    const hits = observed.filter((o) => o.el.getAttribute("data-testid") === testId);
    expect(hits.length).toBeGreaterThan(0);
    act(() => {
      for (const { el, cb, ro } of hits) {
        cb([{ target: el, contentRect: { width } } as unknown as ResizeObserverEntry], ro);
      }
    });
  }
  return { resize, restore: () => (globalThis.ResizeObserver = original) };
}

describe("ConnectionEditor compact layout cut-off (#8765)", () => {
  let recorder: ReturnType<typeof installRecordingResizeObserver>;

  beforeEach(() => {
    recorder = installRecordingResizeObserver();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(() => Promise.resolve(null));
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [LOCAL_TYPE, SSH_TYPE, VNC_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    seedConnectionsRegion({ connections: [EXISTING_SSH, EXISTING_VNC] });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    recorder.restore();
    vi.clearAllMocks();
  });

  function isCompact(): boolean {
    return q("connection-editor-body")!.classList.contains("connection-editor__body--compact");
  }

  it("keeps the side nav before the editor is measured", async () => {
    await render({ connectionId: EXISTING_SSH.id, folderId: null });
    expect(isCompact()).toBe(false);
  });

  it("goes compact at 800x600 with the sidebar open (a 488 px editor)", async () => {
    await render({ connectionId: EXISTING_SSH.id, folderId: null });
    recorder.resize("connection-editor-body", 488);
    expect(isCompact()).toBe(true);
    // Section navigation stays reachable as the category row.
    expect(navLabels()).toEqual(expect.arrayContaining(["Connection", "Appearance"]));
  });

  it("goes compact while the form column would be under the readable width", async () => {
    await render({ connectionId: EXISTING_SSH.id, folderId: null });
    recorder.resize("connection-editor-body", 591);
    expect(isCompact()).toBe(true);
  });

  it("keeps the side nav once the form column is readable beside it", async () => {
    await render({ connectionId: EXISTING_SSH.id, folderId: null });
    recorder.resize("connection-editor-body", 488);
    expect(isCompact()).toBe(true);
    recorder.resize("connection-editor-body", 592);
    expect(isCompact()).toBe(false);
    // 1024x700 with the sidebar open.
    recorder.resize("connection-editor-body", 716);
    expect(isCompact()).toBe(false);
  });
});

describe("ConnectionEditor footer status row (#6702, #9671)", () => {
  let recorder: ReturnType<typeof installRecordingResizeObserver>;

  beforeEach(() => {
    recorder = installRecordingResizeObserver();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(() => Promise.resolve(null));
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [LOCAL_TYPE, SSH_TYPE, VNC_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    seedConnectionsRegion({ connections: [EXISTING_SSH, EXISTING_VNC] });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    recorder.restore();
    vi.clearAllMocks();
  });

  /** Whether the status lines sit on the shared full-width row above the buttons. */
  function onOwnRow(): boolean {
    return q("connection-editor-status")!.classList.contains("ui-modal__foot-status");
  }

  it("draws its status lines through the shared ModalFootStatus", async () => {
    await render({ connectionId: "new", folderId: null });
    const status = q("connection-editor-status")!;
    // Every status line lives in the one shared wrapper, in Test's left group.
    expect(status.classList.contains("connection-editor__status")).toBe(true);
    for (const id of [
      "connection-editor-blocked",
      "connection-editor-still-needed",
      "connection-editor-test-result",
    ]) {
      expect(status.contains(q(id))).toBe(true);
    }
    expect(q("connection-editor-test")!.closest(".connection-editor__actions-test")).toBe(
      status.closest(".connection-editor__actions-test")
    );
  });

  it("gives the status line the shared row in a narrow footer only", async () => {
    await render({ connectionId: EXISTING_SSH.id, folderId: null });
    // Unmeasured or wide: beside Test, on the button row.
    expect(onOwnRow()).toBe(false);
    recorder.resize("connection-editor-actions", 900);
    expect(onOwnRow()).toBe(false);
    // 800x600 with the sidebar open: the footer is narrow.
    recorder.resize("connection-editor-actions", 640);
    expect(onOwnRow()).toBe(true);
    expect(
      q("connection-editor-actions")!.classList.contains("connection-editor__actions--status-row")
    ).toBe(true);
    recorder.resize("connection-editor-actions", 641);
    expect(onOwnRow()).toBe(false);
  });

  it("keeps no status-row layout of its own in the editor's CSS", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "ConnectionEditor.css"),
      "utf8"
    );
    // The row itself (order, full basis) is the shared `.ui-modal__foot-status`
    // rule in ui.css; the editor neither re-draws it nor keeps a container query.
    expect(css).not.toMatch(/order:\s*-1/);
    expect(css).not.toMatch(/flex-basis:\s*100%/);
    expect(css).not.toMatch(/@container/);
    const uiCss = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../ui/ui.css"),
      "utf8"
    );
    expect(uiCss).toMatch(/\n\.ui-modal__foot-status \{[^}]*order:\s*-1;[^}]*flex: 1 1 100%;/);
  });
});

describe("ConnectionEditor inline test result (#5879)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "load_connections_and_folders")
        return Promise.resolve({ connections: [EXISTING_SSH], folders: [] });
      return Promise.resolve(undefined);
    });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [LOCAL_TYPE, SSH_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    seedConnectionsRegion({ connections: [EXISTING_SSH] });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  async function runTest() {
    await render({ connectionId: "new", folderId: null });
    setValue(q("connection-editor-name-input") as HTMLInputElement, "lab");
    setValue(q("field-host") as HTMLInputElement, "lab.example.com");
    await flushAsync();
    await click(q("connection-editor-test")!);
    expect(q("connection-editor-test-result")!.textContent).toContain("Started the default shell");
    expect(q("connection-editor-test")!.getAttribute("data-test-outcome")).toBe("success");
  }

  it("clears the result when the host changes after a test", async () => {
    await runTest();
    setValue(q("field-host") as HTMLInputElement, "other.example.com");
    await flushAsync();
    expect(q("connection-editor-test-result")!.textContent).toBe("");
    expect(q("connection-editor-test")!.getAttribute("data-test-outcome")).toBeNull();
  });

  it("keeps the result while only the name changes", async () => {
    await runTest();
    setValue(q("connection-editor-name-input") as HTMLInputElement, "lab box");
    await flushAsync();
    expect(q("connection-editor-test-result")!.textContent).toContain("Started the default shell");
  });
});

/** The built-in SSH schema, as the backend sends it. */
const REAL_SSH_TYPE: ConnectionTypeInfo = {
  ...SSH_TYPE,
  schema: (
    JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../../tests/visual/harness/builtinConnectionTypes.json"
        ),
        "utf8"
      )
    ) as { typeId: string; schema: ConnectionTypeInfo["schema"] }[]
  ).find((t) => t.typeId === "ssh")!.schema,
};

const AGENT_SSH: SavedConnection = {
  id: "agent-ssh",
  name: "agent-ssh",
  config: {
    type: "ssh",
    config: { host: "web.example.com", port: 22, username: "me", authMethod: "agent" },
  },
  folderId: null,
};

describe("SSH page order (#8890)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "load_connections_and_folders")
        return Promise.resolve({ connections: [AGENT_SSH], folders: [] });
      return Promise.resolve(null);
    });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [REAL_SSH_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    seedConnectionsRegion({ connections: [AGENT_SSH] });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("orders the page by task: auth, route, tunnels, Advanced, Proxy, Details last", async () => {
    await render({ connectionId: AGENT_SSH.id, folderId: null });
    const order = [
      "form-group-connection",
      "form-group-authentication",
      "jump-host-section",
      "connection-port-forwarding-section",
      "form-group-advanced",
      "form-group-proxy",
      "connection-editor-details",
    ].map((testId) => {
      const el = q(testId);
      expect(el, testId).not.toBeNull();
      return el!;
    });
    for (let i = 1; i < order.length; i++) {
      expect(precedes(order[i - 1], order[i]), order[i].dataset.testid).toBe(true);
    }
  });

  it("shows Set up SSH agent inside Authentication, right under Method", async () => {
    await render({ connectionId: AGENT_SSH.id, folderId: null });
    const setup = q("ssh-agent-setup-section")!;
    expect(setup).not.toBeNull();
    expect(q("form-group-authentication")!.contains(setup)).toBe(true);
    expect(q("dynamic-field-authMethod")!.nextElementSibling).toBe(setup);
  });

  it("groups agent forwarding with X11 forwarding in Advanced", async () => {
    await render({ connectionId: AGENT_SSH.id, folderId: null });
    const forwarding = q("ssh-agent-forwarding-section")!;
    expect(forwarding).not.toBeNull();
    expect(q("form-group-advanced")!.contains(forwarding)).toBe(true);
    expect(forwarding.nextElementSibling).toBe(q("dynamic-field-enableX11Forwarding"));
  });

  it("offers the jump-host chain fill only once jump hosts are on", async () => {
    await render({ connectionId: AGENT_SSH.id, folderId: null });
    expect(q("jump-host-import-open")).toBeNull();
    await click(q("jump-host-enabled")!);
    expect(q("jump-host-import-open")?.textContent).toBe("Fill chain from ~/.ssh/config…");
  });
});
