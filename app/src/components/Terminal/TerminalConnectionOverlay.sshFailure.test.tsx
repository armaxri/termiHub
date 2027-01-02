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

const KEY_MISSING = "SSH key file not found: ~/.ssh/id_work";
const KEY_UNREADABLE = "Failed to load key ~/.ssh/id_work: unsupported key format";
const NO_DEFAULT_KEY =
  "No SSH key found: the Key path is empty, and none of ~/.ssh/id_rsa, ~/.ssh/id_ecdsa and ~/.ssh/id_ed25519 exists. Choose your private key in Key path.";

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
      tabContent: {},
      openConnectionEditorTab,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("names an unusable key, offers a copyable ssh-keygen command and edits the key path", async () => {
    renderFailure("key-unusable", KEY_UNREADABLE, {
      connectionId: "conn-1",
      keyPath: "~/.ssh/id_work",
    });
    expect(heading()).toBe("The SSH key file can't be read");
    // The hint names the file, not only Details (#7900).
    expect(container.textContent).toContain("termiHub can't load ~/.ssh/id_work");
    expect(container.textContent).toContain("ssh-keygen -p -f ~/.ssh/id_work");
    // The raw text is behind Details, not the prominent error box.
    expect(details()).toContain(KEY_UNREADABLE);
    expect(document.querySelector(".ui-connect-progress__error")).toBeNull();

    act(() => query("terminal-connection-key-copy-btn")!.click());
    await act(async () => {
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith("ssh-keygen -p -f ~/.ssh/id_work");

    expect(editRequest().field).toBe("keyPath");
  });

  // #7900: a missing key file is not told to re-encrypt it. The screen names
  // the path it tried and makes Edit connection the primary, focused action.
  it("names a missing key file, suggests no ssh-keygen and leads with Edit connection", () => {
    renderFailure("key-missing", KEY_MISSING, {
      connectionId: "conn-1",
      keyPath: "~/.ssh/id_work",
    });
    expect(heading()).toBe("SSH key file not found");
    expect(container.textContent).toContain("termiHub looked for ~/.ssh/id_work.");
    expect(container.textContent).not.toContain("ssh-keygen");
    expect(query("terminal-connection-key-copy-btn")).toBeNull();
    expect(details()).toContain(KEY_MISSING);
    expect(document.querySelector(".ui-connect-progress__error")).toBeNull();

    const edit = query("terminal-connection-edit-btn")!;
    const retry = query("terminal-connection-retry-btn")!;
    expect(edit.className).toContain("primary");
    expect(retry.className).not.toContain("primary");
    expect(document.activeElement).toBe(edit);
    // One Edit connection button, before Retry.
    expect(document.querySelectorAll('[data-testid="terminal-connection-edit-btn"]')).toHaveLength(
      1
    );
    expect(edit.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(editRequest().field).toBe("keyPath");
  });

  it("names the default keys tried for a blank key path", () => {
    renderFailure("key-missing", NO_DEFAULT_KEY, { connectionId: "conn-1" });
    expect(heading()).toBe("SSH key file not found");
    expect(container.textContent).toContain(
      "termiHub looked for ~/.ssh/id_rsa, ~/.ssh/id_ecdsa and ~/.ssh/id_ed25519"
    );
    expect(container.textContent).not.toContain("ssh-keygen");
    expect(document.activeElement).toBe(query("terminal-connection-edit-btn"));
  });

  it("keeps Retry primary for a missing key when there is no connection to edit", () => {
    renderFailure("key-missing", KEY_MISSING, { keyPath: "~/.ssh/id_work" });
    expect(query("terminal-connection-edit-btn")).toBeNull();
    expect(query("terminal-connection-retry-btn")!.className).toContain("primary");
  });

  // #10235: a failed quick connect is fixed in the real editor, prefilled.
  it("offers Edit as connection… for an unsaved session, opening the editor prefilled", () => {
    const config = {
      type: "ssh",
      config: { host: "db.internal", port: 22, authMethod: "key", keyPath: "~/.ssh/id_work" },
    };
    useAppStore.setState({
      tabContent: {
        [TAB_ID]: {
          id: TAB_ID,
          sessionId: null,
          title: "db.internal",
          connectionType: "ssh",
          contentType: "terminal",
          config: { ...config, config: { ...config.config, password: "typed" } },
        },
      },
    });
    renderFailure("key-missing", KEY_MISSING, { keyPath: "~/.ssh/id_work" });
    const edit = query("terminal-connection-edit-btn")!;
    expect(edit.textContent).toBe("Edit as connection…");
    // The key path is the fix, so it leads, as Edit connection does (#7900).
    expect(edit.className).toContain("primary");
    act(() => edit.click());
    expect(openConnectionEditorTab).toHaveBeenCalledTimes(1);
    const [id, folderId, focus, prefill] = openConnectionEditorTab.mock.calls[0];
    expect(id).toBe("new");
    expect(folderId).toBeNull();
    expect(focus.field).toBe("keyPath");
    expect(prefill).toEqual(config);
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
      renderFailure(kind, "Serial port “/dev/ttyUSB0”", {
        connectionId: "conn-1",
        sessionType: "serial",
      });
      expect(editRequest().field).toBe("port");
    }
  });

  it("edits the container for a missing Docker container", () => {
    renderFailure("not-found", "Container “web” was not found", {
      connectionId: "conn-1",
      sessionType: "docker",
    });
    const request = editRequest();
    expect(request.field).toBe("existingContainer");
    expect(request.alternates).toEqual(["composeService", "image"]);
  });
});
