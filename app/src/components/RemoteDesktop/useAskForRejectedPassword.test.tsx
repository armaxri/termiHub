/**
 * A saved VNC connection reconnected from the sidebar with no password must ask
 * for it when the server rejects the connect, not end on a failure (#6566).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { storeCredential } from "@/services/api";
import { setConnectionsViewForTest } from "@/store/connectionsBridge";
import { useAppStore } from "@/store/appStore";
import { activeTreeTabs } from "@/store/layoutSelectors";
import type { SavedConnection } from "@/types/connection";
import type { ConnectionErrorKind } from "@/utils/connectionErrorHints";
import { graphicalConnectSucceeded } from "@/utils/graphicalSecretOnceConnected";
import { useAskForRejectedPassword } from "./useAskForRejectedPassword";

vi.mock("@/services/api", () => ({
  storeCredential: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: vi.fn(() => Promise.resolve(true)),
}));

const mockedStore = vi.mocked(storeCredential);

const SAVED = {
  id: "vnc-desk",
  name: "Desk",
  config: { type: "vnc", config: {} },
} as unknown as SavedConnection;

function addVncTab(settings: Record<string, unknown>, connectionId = "vnc-desk"): string {
  return useAppStore
    .getState()
    .addTab(
      "Desk",
      "vnc",
      { type: "vnc", config: { host: "desk.lan", port: 5900, ...settings } },
      { contentType: "remote-desktop", connectionId }
    );
}

function tabPassword(tabId: string): unknown {
  const tab = activeTreeTabs(useAppStore.getState()).find((t) => t.id === tabId);
  return (tab?.config.config as Record<string, unknown>).password;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

let container: HTMLDivElement;
let root: Root;

interface HarnessProps {
  tabId: string;
  errorKind: ConnectionErrorKind;
  reconnect: () => void;
}

function Harness({ tabId, errorKind, reconnect }: HarnessProps) {
  useAskForRejectedPassword(tabId, errorKind, reconnect);
  return null;
}

async function render(tabId: string, errorKind: ConnectionErrorKind, reconnect: () => void) {
  await act(async () => {
    root.render(React.createElement(Harness, { tabId, errorKind, reconnect }));
  });
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState(useAppStore.getInitialState());
  setConnectionsViewForTest({ folders: [], connections: [SAVED] });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useAskForRejectedPassword (#6566)", () => {
  it("asks when the server rejects a connect sent without a password", async () => {
    const tabId = addVncTab({});
    const reconnect = vi.fn();
    await render(tabId, "auth", reconnect);

    expect(useAppStore.getState().passwordPromptOpen).toBe(true);

    await act(async () => {
      useAppStore.getState().submitPassword("typed", true);
      await flush();
    });
    expect(tabPassword(tabId)).toBe("typed");
    expect(reconnect).toHaveBeenCalledTimes(1);

    // Save is held until the reconnect succeeds (#5197).
    expect(mockedStore).not.toHaveBeenCalled();
    graphicalConnectSucceeded(tabId);
    await flush();
    expect(mockedStore).toHaveBeenCalledWith("vnc-desk", "password", "typed", null);
  });

  it("does not ask for a password the user already sent", async () => {
    const tabId = addVncTab({ password: "wrong" });
    await render(tabId, "auth", vi.fn());
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
  });

  it("leaves a rejected RDP logon to the failure screen's re-entry (#6481)", async () => {
    const tabId = useAppStore
      .getState()
      .addTab(
        "Desk",
        "rdp",
        { type: "rdp", config: { host: "desk.lan", port: 3389, username: "ana" } },
        { contentType: "remote-desktop", connectionId: "vnc-desk" }
      );
    await render(tabId, "auth", vi.fn());
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
  });

  it("does not ask for a failure that is not an auth rejection", async () => {
    const tabId = addVncTab({});
    await render(tabId, "refused", vi.fn());
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
  });

  it("leaves the failure screen as it is on cancel and asks only once", async () => {
    const tabId = addVncTab({});
    const reconnect = vi.fn();
    await render(tabId, "auth", reconnect);
    await act(async () => {
      useAppStore.getState().dismissPasswordPrompt();
      await flush();
    });
    expect(reconnect).not.toHaveBeenCalled();
    // The failure screen re-renders (a new error, the same tab): no second ask.
    await render(tabId, "other", reconnect);
    await render(tabId, "auth", reconnect);
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
  });

  it("takes the prompt down when the tab unmounts before an answer", async () => {
    const tabId = addVncTab({});
    await render(tabId, "auth", vi.fn());
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);
    act(() => root.unmount());
    await flush();
    expect(useAppStore.getState().passwordPromptOpen).toBe(false);
    root = createRoot(container);
  });
});
