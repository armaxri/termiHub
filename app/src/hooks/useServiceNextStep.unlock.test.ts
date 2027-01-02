/**
 * A service's "Unlock" next step names the service in the unlock dialog and
 * starts it again once unlocked (#9318).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@/hooks/useConnectAgent", () => ({ useConnectAgent: () => vi.fn() }));
vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: vi.fn() }),
}));
vi.mock("@/store/useProjectedConnections", () => ({
  useProjectedConnections: () => ({
    folders: [],
    connections: [
      { id: "ssh-1", name: "bastion", config: { type: "ssh", config: { authMethod: "key" } } },
    ],
  }),
}));
vi.mock("@/services/embeddedServerApi", () => ({
  startEmbeddedServer: vi.fn(() => Promise.resolve()),
  checkEmbeddedServers: vi.fn(() => Promise.resolve()),
  keepEmbeddedServerRunning: vi.fn(() => Promise.resolve()),
}));

import { startEmbeddedServer } from "@/services/embeddedServerApi";
import { useAppStore } from "@/store/appStore";
import { useServiceStepRunner, type ServiceStepRunner } from "./useServiceNextStep";
import type { ServiceNextStep } from "@/utils/serviceModel";

const unlockStep: ServiceNextStep = { id: "unlock", label: "Unlock", fix: true };
const targets = { edit: vi.fn(), listenOn: vi.fn() };

let run: ServiceStepRunner | undefined;
function Runner() {
  run = useServiceStepRunner();
  return null;
}

describe("the Unlock next step (#9318)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.clearAllMocks();
    useAppStore.setState(useAppStore.getInitialState());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(createElement(Runner)));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("names the file server and starts it once unlocked", async () => {
    let done: void | Promise<void> = undefined;
    await act(async () => {
      done = run?.({ id: "s1", kind: "fileServer", name: "share", where: {} }, unlockStep, targets);
    });

    expect(useAppStore.getState().unlockDialogOpen).toBe(true);
    expect(useAppStore.getState().unlockWaiters).toEqual([
      { name: "share", secret: "password", service: "fileServer" },
    ]);
    expect(startEmbeddedServer).not.toHaveBeenCalled();

    await act(async () => {
      useAppStore.getState().resolveUnlock(true);
      await done;
    });

    expect(startEmbeddedServer).toHaveBeenCalledWith("s1");
  });

  it("names a tunnel with its key passphrase and starts it once unlocked", async () => {
    const startTunnel = vi.fn(() => Promise.resolve());
    useAppStore.setState({ startTunnel });
    let done: void | Promise<void> = undefined;
    await act(async () => {
      done = run?.({ id: "t1", kind: "tunnel", name: "db", where: {} }, unlockStep, {
        ...targets,
        sshConnectionId: "ssh-1",
      });
    });

    expect(useAppStore.getState().unlockWaiters).toEqual([
      { name: "db", secret: "passphrase", service: "tunnel" },
    ]);

    await act(async () => {
      useAppStore.getState().resolveUnlock(true);
      await done;
    });

    expect(startTunnel).toHaveBeenCalledWith("t1");
  });

  it("starts nothing when the dialog is dismissed", async () => {
    let done: void | Promise<void> = undefined;
    await act(async () => {
      done = run?.({ id: "s1", kind: "fileServer", name: "share", where: {} }, unlockStep, targets);
    });
    await act(async () => {
      useAppStore.getState().setUnlockDialogOpen(false);
      await done;
    });

    expect(startEmbeddedServer).not.toHaveBeenCalled();
  });
});

describe("the editing steps (#10161)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(createElement(Runner)));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("opens the settings at who can open it for Choose who can open it", () => {
    for (const kind of ["tunnel", "fileServer"] as const) {
      targets.edit.mockClear();
      run?.({ id: "s1", kind, name: "x", where: {} }, { id: "chooseWho", label: "" }, targets);
      expect(targets.edit).toHaveBeenCalledWith("s1", "who");
    }
    // The other editing steps open it where it always opens.
    for (const id of ["edit", "chooseFolder", "chooseMachine"] as const) {
      targets.edit.mockClear();
      run?.({ id: "s1", kind: "tunnel", name: "x", where: {} }, { id, label: "" }, targets);
      expect(targets.edit).toHaveBeenCalledWith("s1");
    }
  });
});
