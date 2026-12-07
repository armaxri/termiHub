/**
 * SSH failures with their own screen (#6589) — an unusable key, no shared
 * algorithm, a refusing proxy and a refused shell — and **Edit connection**
 * landing on the field that failed, for every connection type.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const toastSuccess = vi.fn();

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      success: (...args: unknown[]) => toastSuccess(...args),
      error: vi.fn(),
      info: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});

const writeText = vi.fn((_text?: string) => Promise.resolve());
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: (text: string) => writeText(text),
}));

import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { useAppStore } from "@/store/appStore";
import type { ConnectionErrorKind } from "@/utils/connectionErrorHints";

const TAB_ID = "tab-ssh";
const PANEL_ID = "panel-ssh";

let container: HTMLDivElement;
let root: Root;
const openConnectionEditorTab = vi.fn();

function renderFailure(
  kind: ConnectionErrorKind,
  error: string,
  props: { connectionId?: string; sessionType?: string; keyPath?: string } = {}
) {
  useAppStore.setState({
    terminalSpawnErrors: { [TAB_ID]: error },
    terminalSpawnErrorKinds: { [TAB_ID]: kind },
  });
  act(() => {
    root.render(
      <TerminalConnectionOverlay
        tabId={TAB_ID}
        panelId={PANEL_ID}
        tabTitle="prod-db"
        isVisible={true}
        sessionType="ssh"
        target="db.internal"
        {...props}
      />
    );
  });
}

function query(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

function heading(): string {
  return document.querySelector(".ui-content-overlay__heading")?.textContent ?? "";
}

const KEY_MISSING =
  "Failed to load key: cannot read ~/.ssh/id_work: No such file or directory (os error 2)";

function editRequest() {
  act(() => query("terminal-connection-edit-btn")!.click());
  expect(openConnectionEditorTab).toHaveBeenCalledTimes(1);
  return openConnectionEditorTab.mock.calls[0][2] as { field: string; alternates?: string[] };
}

function details(): string {
  return query("terminal-connection-error-details")?.textContent ?? "";
}

describe("TerminalConnectionOverlay — SSH failures (#6589)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useAppStore.setState({
      terminalSpawnErrors: {},
      terminalSpawnErrorKinds: {},
      terminalAutoRetryCount: {},
      terminalWaitingForAgent: {},
      terminalRetryCounters: {},
      terminalReattaching: {},
      openConnectionEditorTab,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("names an unusable key, offers a copyable ssh-keygen command and edits the key path", async () => {
    renderFailure("key-unusable", KEY_MISSING, {
      connectionId: "conn-1",
      keyPath: "~/.ssh/id_work",
    });
    expect(heading()).toBe("The SSH key file can't be read");
    expect(container.textContent).toContain("ssh-keygen -p -f ~/.ssh/id_work");
    // The raw text is behind Details, not the prominent error box.
    expect(details()).toContain(KEY_MISSING);
    expect(document.querySelector(".ui-connect-progress__error")).toBeNull();

    act(() => query("terminal-connection-key-copy-btn")!.click());
    await act(async () => {
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith("ssh-keygen -p -f ~/.ssh/id_work");

    expect(editRequest().field).toBe("keyPath");
  });

  it("says no SSH algorithm is shared and keeps russh's lists behind Details", () => {
    const raw = "SSH handshake with switch.lan:22 failed: No common Kex algorithm";
    renderFailure("no-common-algorithm", raw, { connectionId: "conn-1" });
    expect(heading()).toBe("termiHub and the server share no SSH algorithm");
    expect(container.textContent).toMatch(/too old or locked down/);
    expect(details()).toContain(raw);
    expect(editRequest().field).toBe("host");
  });

  it("names a refusing proxy and opens its host field", () => {
    const raw = "SOCKS5 proxy p.corp:1080: authentication failed";
    renderFailure("proxy-failed", raw, { connectionId: "conn-1" });
    expect(heading()).toBe("The proxy refused the connection");
    expect(details()).toContain(raw);
    expect(editRequest().field).toBe("proxyHost");
  });

  it("says the server did not start a shell, with its words behind Details", () => {
    const raw = "Shell request failed: channel closed";
    renderFailure("shell-refused", raw);
    expect(heading()).toBe("Signed in, but the server did not start a shell");
    expect(details()).toContain(raw);
  });

  it("asks for the user name after a rejected sign-in", () => {
    renderFailure("auth", "Authentication failed", { connectionId: "conn-1" });
    expect(editRequest().field).toBe("username");
  });

  it("edits the serial port for a missing, denied or busy port", () => {
    for (const kind of ["not-found", "permission", "busy"] as const) {
      openConnectionEditorTab.mockClear();
      renderFailure(kind, "Serial port '/dev/ttyUSB0'", {
        connectionId: "conn-1",
        sessionType: "serial",
      });
      expect(editRequest().field).toBe("port");
    }
  });

  it("edits the container for a missing Docker container", () => {
    renderFailure("not-found", "Container 'web' was not found", {
      connectionId: "conn-1",
      sessionType: "docker",
    });
    const request = editRequest();
    expect(request.field).toBe("existingContainer");
    expect(request.alternates).toEqual(["composeService", "image"]);
  });
});
