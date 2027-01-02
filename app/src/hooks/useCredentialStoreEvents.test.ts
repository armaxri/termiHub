import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/services/events", () => ({
  onCredentialStoreLocked: vi.fn(),
  onCredentialStoreUnlocked: vi.fn(),
  onCredentialStoreStatusChanged: vi.fn(),
  onCredentialStoreUnlockNeeded: vi.fn(),
  onRecoveryWarningsAvailable: vi.fn(),
}));

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  getCredentialStoreStatus: vi.fn(() => Promise.resolve({ mode: "none", status: "unlocked" })),
}));

vi.mock("@/hooks/useServiceNextStep", () => ({
  startService: vi.fn(() => Promise.resolve()),
}));

const connectionsView = vi.hoisted(() => ({
  folders: [] as unknown[],
  connections: [] as { id: string; name: string; config: { type: string } }[],
}));
vi.mock("@/store/connectionsBridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/connectionsBridge")>()),
  currentConnectionsView: () => connectionsView,
}));

vi.mock("@/components/ui", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

import {
  onCredentialStoreLocked,
  onCredentialStoreUnlocked,
  onCredentialStoreStatusChanged,
  onCredentialStoreUnlockNeeded,
  onRecoveryWarningsAvailable,
} from "@/services/events";
import { getRecoveryWarnings } from "@/services/storage";
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { useCredentialStoreEvents } from "./useCredentialStoreEvents";
import { startService } from "@/hooks/useServiceNextStep";
import { unlockWaitingText } from "@/components/UnlockDialog/unlockWaitingText";
import type { UnlockNeededRequest } from "@/services/events";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";

const mockedToast = vi.mocked(toast);

const mockOnLocked = vi.mocked(onCredentialStoreLocked);
const mockOnUnlocked = vi.mocked(onCredentialStoreUnlocked);
const mockOnStatusChanged = vi.mocked(onCredentialStoreStatusChanged);
const mockOnUnlockNeeded = vi.mocked(onCredentialStoreUnlockNeeded);
const mockOnRecoveryWarnings = vi.mocked(onRecoveryWarningsAvailable);

function HookConsumer() {
  useCredentialStoreEvents();
  return null;
}

describe("useCredentialStoreEvents", () => {
  let container: HTMLDivElement;
  let root: Root;
  let lockedHandler: ((auto: boolean) => void) | undefined;
  let unlockedHandler: (() => void) | undefined;
  let statusChangedHandler: ((status: unknown) => void) | undefined;
  let unlockNeededHandler: ((request: UnlockNeededRequest | null) => void) | undefined;
  let recoveryWarningsHandler: (() => void) | undefined;
  const unlistenLocked = vi.fn();
  const unlistenUnlocked = vi.fn();
  const unlistenStatusChanged = vi.fn();
  const unlistenUnlockNeeded = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState(useAppStore.getInitialState());
    connectionsView.connections = [{ id: "conn-1", name: "prod-db", config: { type: "ssh" } }];

    mockOnLocked.mockImplementation((cb) => {
      lockedHandler = cb as (auto: boolean) => void;
      return Promise.resolve(unlistenLocked);
    });
    mockOnUnlocked.mockImplementation((cb) => {
      unlockedHandler = cb;
      return Promise.resolve(unlistenUnlocked);
    });
    mockOnStatusChanged.mockImplementation((cb) => {
      statusChangedHandler = cb as (status: unknown) => void;
      return Promise.resolve(unlistenStatusChanged);
    });
    mockOnUnlockNeeded.mockImplementation((cb) => {
      unlockNeededHandler = cb;
      return Promise.resolve(unlistenUnlockNeeded);
    });
    mockOnRecoveryWarnings.mockImplementation((cb) => {
      recoveryWarningsHandler = cb;
      return Promise.resolve(vi.fn());
    });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("registers all four event listeners on mount", async () => {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });

    expect(mockOnLocked).toHaveBeenCalledTimes(1);
    expect(mockOnUnlocked).toHaveBeenCalledTimes(1);
    expect(mockOnStatusChanged).toHaveBeenCalledTimes(1);
    expect(mockOnUnlockNeeded).toHaveBeenCalledTimes(1);
  });

  it("does NOT open unlock dialog when locked event fires (auto-lock is silent)", async () => {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });

    expect(useAppStore.getState().unlockDialogOpen).toBe(false);

    await act(async () => {
      lockedHandler?.(true);
    });

    expect(useAppStore.getState().unlockDialogOpen).toBe(false);
  });

  it("shows an auto-lock toast when the store auto-locks (auto=true)", async () => {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });

    await act(async () => {
      lockedHandler?.(true);
    });

    expect(mockedToast.success).toHaveBeenCalledWith("Saved passwords locked after inactivity");
  });

  it("does NOT toast when the store is manually locked (auto=false)", async () => {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });

    await act(async () => {
      lockedHandler?.(false);
    });

    expect(mockedToast.success).not.toHaveBeenCalled();
  });

  it("records why the store locked, and forgets it once unlocked (#10128)", async () => {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });
    expect(useAppStore.getState().credentialLockReason).toBeNull();

    await act(async () => {
      lockedHandler?.(true);
    });
    expect(useAppStore.getState().credentialLockReason).toBe("idle");

    await act(async () => {
      unlockedHandler?.();
    });
    expect(useAppStore.getState().credentialLockReason).toBeNull();

    await act(async () => {
      lockedHandler?.(false);
    });
    expect(useAppStore.getState().credentialLockReason).toBe("manual");
  });

  it("opens unlock dialog naming the connection whose read needed it (#9318)", async () => {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });

    expect(useAppStore.getState().unlockDialogOpen).toBe(false);

    await act(async () => {
      unlockNeededHandler?.({ ownerId: "conn-1", secret: "password" });
    });

    expect(useAppStore.getState().unlockDialogOpen).toBe(true);
    expect(useAppStore.getState().unlockWaiters).toEqual([
      // The type's display name comes from the backend's type list, empty here.
      { name: "prod-db", secret: "password" },
    ]);
  });

  it.each([
    [{ ownerId: "db.example.com", secret: "password" as const }, "password"],
    [{ ownerId: "agent-graphical:a1:vnc-1", secret: "passphrase" as const }, "passphrase"],
    [null, "password"],
  ])(
    "still opens the dialog with the neutral line for an owner it cannot name: %o (#9318)",
    async (request, secret) => {
      await act(async () => {
        root.render(createElement(HookConsumer));
      });

      await act(async () => {
        unlockNeededHandler?.(request);
      });

      expect(useAppStore.getState().unlockDialogOpen).toBe(true);
      expect(useAppStore.getState().unlockWaiters).toEqual([{ name: "", secret }]);
      expect(unlockWaitingText(useAppStore.getState().unlockWaiters)).toBe(
        `A background task needs a saved ${secret}.`
      );

      await act(async () => {
        unlockedHandler?.();
      });
      expect(startService).not.toHaveBeenCalled();
    }
  );

  it("names a file server whose start needed the unlock and starts it again (#9318)", async () => {
    useAppStore.setState({
      embeddedServers: [{ id: "s1", name: "share" } as EmbeddedServerConfig],
    });
    await act(async () => {
      root.render(createElement(HookConsumer));
    });

    await act(async () => {
      // An FTP server reads its login and HTTP password: one dialog, one start.
      unlockNeededHandler?.({ ownerId: "embedded-server:s1:ftp", secret: "password" });
      unlockNeededHandler?.({ ownerId: "embedded-server:s1:ftp", secret: "password" });
    });

    expect(useAppStore.getState().unlockDialogOpen).toBe(true);
    expect(useAppStore.getState().unlockWaiters).toEqual([
      { name: "share", secret: "password", service: "fileServer" },
    ]);
    expect(startService).not.toHaveBeenCalled();

    await act(async () => {
      unlockedHandler?.();
    });

    expect(startService).toHaveBeenCalledTimes(1);
    expect(startService).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "fileServer", id: "s1", name: "share" })
    );
  });

  it("does not start the file server again when the dialog is dismissed (#9318)", async () => {
    useAppStore.setState({
      embeddedServers: [{ id: "s1", name: "share" } as EmbeddedServerConfig],
    });
    await act(async () => {
      root.render(createElement(HookConsumer));
    });
    await act(async () => {
      unlockNeededHandler?.({ ownerId: "embedded-server:s1:http", secret: "password" });
    });
    await act(async () => {
      useAppStore.getState().setUnlockDialogOpen(false);
    });

    expect(startService).not.toHaveBeenCalled();
  });

  it("closes unlock dialog when unlocked event fires", async () => {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });

    // Open it via the unlock-needed event (demand-driven)
    await act(async () => {
      unlockNeededHandler?.({ ownerId: "conn-1", secret: "password" });
    });
    expect(useAppStore.getState().unlockDialogOpen).toBe(true);

    // Then close it when the store is unlocked
    await act(async () => {
      unlockedHandler?.();
    });

    expect(useAppStore.getState().unlockDialogOpen).toBe(false);
  });

  it("shows warnings produced by the unlock, like the per-file credential notice (#3591)", async () => {
    const warning = {
      fileName: "team.json",
      message: "copied",
      details: null,
      kind: "recovered" as const,
    };
    vi.mocked(getRecoveryWarnings).mockResolvedValueOnce([warning]);
    useAppStore.setState({ recoveryWarnings: [], recoveryDialogOpen: false });
    await act(async () => {
      root.render(createElement(HookConsumer));
    });

    await act(async () => {
      unlockedHandler?.();
    });

    expect(useAppStore.getState().recoveryWarnings).toEqual([warning]);
    expect(useAppStore.getState().recoveryDialogOpen).toBe(true);
  });

  it("shows a store recovered while the app runs as soon as it is announced (#7336)", async () => {
    const warning = {
      fileName: "connections.json",
      message: "recovered",
      details: null,
      kind: "recovered" as const,
    };
    useAppStore.setState({ recoveryWarnings: [], recoveryDialogOpen: false });
    await act(async () => {
      root.render(createElement(HookConsumer));
    });
    // Nothing is fetched until the backend says there is something.
    expect(getRecoveryWarnings).not.toHaveBeenCalled();

    vi.mocked(getRecoveryWarnings).mockResolvedValueOnce([warning]);
    await act(async () => {
      recoveryWarningsHandler?.();
    });

    expect(useAppStore.getState().recoveryWarnings).toEqual([warning]);
    expect(useAppStore.getState().recoveryDialogOpen).toBe(true);
  });

  it("opens no dialog when another window fetched the announced warnings first (#7336)", async () => {
    useAppStore.setState({ recoveryWarnings: [], recoveryDialogOpen: false });
    await act(async () => {
      root.render(createElement(HookConsumer));
    });
    await act(async () => {
      recoveryWarningsHandler?.();
    });
    expect(getRecoveryWarnings).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().recoveryDialogOpen).toBe(false);
  });

  it("resolves requestUnlock() with true when unlocked event fires", async () => {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });

    // Capture the promise without awaiting — it will resolve once the unlock event fires
    const unlockPromise = useAppStore.getState().requestUnlock();

    // Simulate successful unlock from backend
    await act(async () => {
      unlockedHandler?.();
    });

    const result = await unlockPromise;
    expect(result).toBe(true);
    expect(useAppStore.getState().unlockDialogOpen).toBe(false);
    expect(useAppStore.getState().unlockResolvers).toHaveLength(0);
  });

  it("resolves requestUnlock() with false when dialog is closed without unlock", async () => {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });

    // Capture the promise without awaiting
    const unlockPromise = useAppStore.getState().requestUnlock();

    // Simulate the user closing the dialog without unlocking
    await act(async () => {
      useAppStore.getState().setUnlockDialogOpen(false);
    });

    const result = await unlockPromise;
    expect(result).toBe(false);
    expect(useAppStore.getState().unlockResolvers).toHaveLength(0);
  });

  it("updates credential store status when status-changed event fires", async () => {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });

    const newStatus = { mode: "master_password", status: "locked" };
    await act(async () => {
      statusChangedHandler?.(newStatus);
    });

    expect(useAppStore.getState().credentialStoreStatus).toEqual(newStatus);
  });

  it("unsubscribes all listeners on unmount", async () => {
    await act(async () => {
      root.render(createElement(HookConsumer));
    });

    act(() => root.unmount());
    // Create a fresh root to avoid afterEach double-unmount
    root = createRoot(container);

    expect(unlistenLocked).toHaveBeenCalledTimes(1);
    expect(unlistenUnlocked).toHaveBeenCalledTimes(1);
    expect(unlistenStatusChanged).toHaveBeenCalledTimes(1);
    expect(unlistenUnlockNeeded).toHaveBeenCalledTimes(1);
  });
});
