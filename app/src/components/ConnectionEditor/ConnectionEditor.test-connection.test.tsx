/**
 * Test Connection button tests for the connection editor.
 *
 * The editor exposes a secondary "Test" button beside Save and connect that
 * validates the current form's connection WITHOUT saving it: it invokes the
 * `test_connection` command, shows a pending state, then a success toast or a
 * classified error toast (auth vs. other). These tests pin that behavior and,
 * critically, that a test never persists the form (no `save_connection`, no
 * store mutation).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionTypeInfo } from "@/types/connection";

const toastSuccess = vi.fn();
const toastError = vi.fn();
const toastInfo = vi.fn();

// Mock the Toast module directly: the @/components/ui barrel re-exports `toast`
// from here AND the async Button imports it from "./Toast", so this captures
// both the editor's success/error toasts and the Button's own error path.
vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
  return {
    ...actual,
    toast: {
      success: (...args: unknown[]) => toastSuccess(...args),
      error: (...args: unknown[]) => toastError(...args),
      info: (...args: unknown[]) => toastInfo(...args),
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

/** Minimal local connection type — no credential prompt, no jump hosts. */
const LOCAL_TYPE: ConnectionTypeInfo = {
  typeId: "local",
  displayName: "Local shell",
  icon: "local",
  schema: {
    groups: [
      {
        key: "general",
        label: "General",
        fields: [
          {
            key: "shell",
            label: "Shell",
            fieldType: { type: "text" },
            required: false,
            default: "bash",
          },
        ],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: true, persistent: false },
};

const TAB_ID = "tab-test-conn-1";

let container: HTMLDivElement;
let root: Root;

function renderNew() {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor
          tabId={TAB_ID}
          meta={{ connectionId: "new", folderId: null }}
          isVisible={true}
        />
      </TooltipProvider>
    );
  });
}

function typeName(value: string) {
  const input = container.querySelector<HTMLInputElement>(
    '[data-testid="connection-editor-name-input"]'
  )!;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function clickTest() {
  const btn = container.querySelector<HTMLButtonElement>('[data-testid="connection-editor-test"]')!;
  act(() => {
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

describe("ConnectionEditor — Test Connection", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [LOCAL_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    seedConnectionsRegion({ connections: [] });
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders a Test button beside Save and connect", async () => {
    mockedInvoke.mockImplementation(() => Promise.resolve(undefined));
    renderNew();
    await flush();

    expect(container.querySelector('[data-testid="connection-editor-test"]')).not.toBeNull();
  });

  it("invokes test_connection and shows the result beside Test without saving the form", async () => {
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "test_connection") return Promise.resolve(undefined);
      // Every other command (including save_connection) resolves benignly; we
      // assert below that save_connection was never called.
      return Promise.resolve(undefined);
    });

    renderNew();
    await flush();
    typeName("My Local Shell");
    await flush();

    clickTest();
    await flush();

    const testCalls = mockedInvoke.mock.calls.filter((c) => c[0] === "test_connection");
    expect(testCalls).toHaveLength(1);
    // The test names the connection for any host-key prompt it raises (#5943).
    expect(testCalls[0][1]).toMatchObject({ typeId: "local", connectionName: "My Local Shell" });

    // The result shows beside the Test button, not in a toast (#5859).
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    const result = container.querySelector('[data-testid="connection-editor-test-result"]');
    expect(result?.getAttribute("role")).toBe("status");
    expect(result?.getAttribute("data-kind")).toBe("success");
    // Named by what it reached, not the connection's name (#6645).
    expect(result?.textContent).toContain("Started bash");
    expect(result?.textContent).toContain("Nothing was saved.");

    // The form must NOT have been persisted by a test.
    expect(mockedInvoke.mock.calls.some((c) => c[0] === "save_connection")).toBe(false);
    expect(currentConnectionsView().connections).toHaveLength(0);
  });

  /** The footer's test result line. */
  function resultLine(): HTMLElement {
    return container.querySelector<HTMLElement>('[data-testid="connection-editor-test-result"]')!;
  }

  it("shows a rejected sign-in beside Test, not in a toast (#6645)", async () => {
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "test_connection") {
        // The structured IPC error envelope for a rejected credential.
        return Promise.reject({ code: "auth_failed", message: "Authentication failed" });
      }
      return Promise.resolve(undefined);
    });

    renderNew();
    await flush();
    typeName("My Local Shell");
    await flush();

    clickTest();
    await flush();

    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(resultLine().getAttribute("data-kind")).toBe("error");
    expect(resultLine().textContent).toContain("Authentication failed");
    // The server's own words sit behind Details.
    expect(container.querySelector('[data-testid="connection-editor-test-raw"]')?.textContent).toBe(
      "Authentication failed"
    );
    // Still no persistence on a failed test.
    expect(mockedInvoke.mock.calls.some((c) => c[0] === "save_connection")).toBe(false);
  });

  it("shows a network failure's shared heading and hint beside Test (#6645)", async () => {
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "test_connection") {
        return Promise.reject({ code: "unreachable", message: "no route to host" });
      }
      return Promise.resolve(undefined);
    });

    renderNew();
    await flush();
    typeName("My Local Shell");
    await flush();

    clickTest();
    await flush();

    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(resultLine().getAttribute("data-kind")).toBe("error");
    expect(resultLine().textContent).toContain("Host unreachable");
    const details = container.querySelector('[data-testid="connection-editor-test-details"]');
    expect(details?.textContent).toContain("no route to host");
    // The fix step focuses the field the failure points at: a local
    // connection's target is its shell.
    const fix = container.querySelector<HTMLButtonElement>(
      '[data-testid="connection-editor-test-fix"]'
    )!;
    expect(fix.textContent).toBe("Go to Shell");
    await act(async () => {
      fix.click();
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    });
    expect(document.activeElement?.getAttribute("data-testid")).toBe("field-shell");
  });

  /** Whether the footer gives its status line a full-width, wrapping row. */
  function statusRow(): boolean {
    return container
      .querySelector('[data-testid="connection-editor-actions"]')!
      .classList.contains("connection-editor__actions--status-row");
  }

  it("gives a failure its own wrapping row at any width, a success stays inline (#8296)", async () => {
    let result: Promise<unknown> = Promise.resolve(undefined);
    mockedInvoke.mockImplementation((cmd) =>
      cmd === "test_connection" ? result : Promise.resolve(undefined)
    );

    renderNew();
    await flush();
    typeName("My Local Shell");
    await flush();
    expect(statusRow()).toBe(false);

    clickTest();
    await flush();
    expect(resultLine().getAttribute("data-kind")).toBe("success");
    expect(statusRow()).toBe(false);

    result = Promise.reject({ code: "connection_refused", message: "refused" });
    result.catch(() => undefined);
    clickTest();
    await flush();
    expect(resultLine().getAttribute("data-kind")).toBe("error");
    expect(statusRow()).toBe(true);
  });

  // A local shell's unclassified failure is headed as the connect overlay
  // heads it, a shell that could not start (#6749, #9118).
  it("heads an unclassified failure like the overlay, with its text behind Details", async () => {
    mockedInvoke.mockImplementation((cmd) =>
      cmd === "test_connection"
        ? Promise.reject({ code: "connection_failed", message: "something odd" })
        : Promise.resolve(undefined)
    );

    renderNew();
    await flush();
    typeName("My Local Shell");
    await flush();

    clickTest();
    await flush();

    expect(toastError).not.toHaveBeenCalled();
    expect(resultLine().textContent).toContain("Couldn't start the shell");
    expect(container.querySelector('[data-testid="connection-editor-test-raw"]')?.textContent).toBe(
      "something odd"
    );
  });
  /** The Test button's `data-test-outcome` (#5175), the system harness's hook. */
  function outcome(): string | null {
    return container
      .querySelector('[data-testid="connection-editor-test"]')!
      .getAttribute("data-test-outcome");
  }

  it("marks the Test button with the outcome of the last test (#5175)", async () => {
    let result: Promise<unknown> = Promise.resolve(undefined);
    mockedInvoke.mockImplementation((cmd) =>
      cmd === "test_connection" ? result : Promise.resolve(undefined)
    );

    renderNew();
    await flush();
    typeName("My Local Shell");
    await flush();
    expect(outcome()).toBeNull();

    clickTest();
    await flush();
    expect(outcome()).toBe("success");

    // A new test clears the previous outcome while it runs.
    let reject: (reason: unknown) => void = () => {};
    result = new Promise((_, r) => {
      reject = r;
    });
    clickTest();
    await flush();
    expect(outcome()).toBeNull();

    await act(async () => {
      reject({ code: "unreachable", message: "no route to host" });
      await result.catch(() => undefined);
    });
    await flush();
    expect(outcome()).toBe("failed");
  });
});

/** A minimal RDP type in Auto security mode: host, port and user preset. */
const RDP_TYPE: ConnectionTypeInfo = {
  typeId: "rdp",
  displayName: "RDP",
  icon: "rdp",
  schema: {
    groups: [
      {
        key: "general",
        label: "General",
        fields: [
          {
            key: "host",
            label: "Host",
            fieldType: { type: "text" },
            required: false,
            default: "win",
          },
          {
            key: "port",
            label: "Port",
            fieldType: { type: "text" },
            required: false,
            default: "3389",
          },
          {
            key: "username",
            label: "Username",
            fieldType: { type: "text" },
            required: false,
            default: "builder",
          },
          {
            key: "securityMode",
            label: "Security",
            fieldType: { type: "text" },
            required: false,
            default: "auto",
          },
        ],
      },
    ],
  },
  capabilities: { monitoring: false, fileBrowser: false, resize: false, persistent: false },
};

describe("ConnectionEditor — RDP Test in Auto mode (#9119)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      connectionTypes: [LOCAL_TYPE, RDP_TYPE],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    seedConnectionsRegion({ connections: [] });
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  /** Pick RDP in the Type select. */
  async function chooseRdp(): Promise<void> {
    const trigger = container.querySelector<HTMLElement>(
      '[data-testid="connection-editor-type-select"]'
    )!;
    for (let i = 0; i < 3 && document.querySelectorAll(".ui-select__item").length === 0; i++) {
      act(() => {
        trigger.focus();
        trigger.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
        );
      });
    }
    const option = Array.from(document.querySelectorAll<HTMLElement>(".ui-select__item")).find(
      (o) => o.getAttribute("data-value") === "rdp"
    )!;
    act(() => option.click());
    await flush();
  }

  /** Run a Test whose backend reports `security`; return the result line. */
  async function testWith(security: "tls" | "credSsp"): Promise<string> {
    mockedInvoke.mockImplementation((cmd) =>
      Promise.resolve(cmd === "test_connection" ? { security } : undefined)
    );
    renderNew();
    await flush();
    await chooseRdp();
    typeName("Build box");
    await flush();
    clickTest();
    await flush();
    const result = container.querySelector('[data-testid="connection-editor-test-result"]');
    expect(result?.getAttribute("data-kind")).toBe("success");
    return result?.textContent ?? "";
  }

  it("says the sign-in was not checked when the server negotiated TLS", async () => {
    const line = await testWith("tls");
    expect(line).toContain("Reached win:3389 · sign-in not checked");
    expect(line).not.toMatch(/Signed in/);
  });

  it("says it signed in when the server negotiated CredSSP", async () => {
    expect(await testWith("credSsp")).toContain("Signed in as builder on win:3389");
  });
});
