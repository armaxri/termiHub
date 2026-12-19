/**
 * The delete confirm names the automations and schedules that run on a
 * connection (#7159): their triggers and schedules silently stop once it is
 * gone. Such a delete always confirms, like a jump-host reference.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import React, { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ConnectionList } from "./ConnectionList";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { TooltipProvider } from "@/components/ui";
import type { SavedConnection } from "@/types/connection";
import type { Automation } from "@/types/generated/Automation";
import type { ScheduleView } from "@/types/schedule";

vi.mock("@/services/api", () => ({
  listAvailableShells: vi.fn(() => Promise.resolve([])),
  createTerminal: vi.fn(() => Promise.resolve({ sessionId: "s1" })),
  removeCredential: vi.fn(),
  storeCredential: vi.fn(),
  isSshKeyEncrypted: vi.fn(() => Promise.resolve(false)),
  resolveCredential: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const baseSettings = {
  version: "1",
  externalConnectionFiles: [] as [],
  powerMonitoringEnabled: false,
  fileBrowserEnabled: false,
  experimentalFeaturesEnabled: false,
};

function sshConnection(id: string, settings: Record<string, unknown> = {}): SavedConnection {
  return {
    id,
    name: id,
    folderId: null,
    config: { type: "ssh", config: { host: "target", username: "deploy", ...settings } },
  };
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

setupConnectionsRegion();
setupSettingsRegion();

function onConnect(id: string, name: string, connectionIds: string[]): Automation {
  return {
    id,
    name,
    tags: [],
    steps: [],
    triggers: [{ kind: "on-connect", connectionIds }],
    createdAt: "",
    updatedAt: "",
  };
}

function scheduleOn(id: string, name: string, connectionIds: string[]): ScheduleView {
  return {
    id,
    name,
    running: false,
    action: { kind: "automation", automationId: "x" },
    targets: { kind: "connections", connectionIds },
    rule: { kind: "interval", everyMinutes: 60 },
    missedRuns: "skip",
    enabled: true,
    createdAt: "",
    updatedAt: "",
  };
}

describe("ConnectionList — automation dependents in the delete confirm", () => {
  let container: HTMLDivElement;
  let root: Root;
  let deleteConnectionsWithUndo: Mock<(connectionIds: readonly string[]) => void>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    deleteConnectionsWithUndo = vi.fn<(connectionIds: readonly string[]) => void>();
    useAppStore.setState({ deleteConnectionsWithUndo });
    seedSettings({ ...baseSettings });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderWith(connections: SavedConnection[]) {
    seedConnectionsRegion({ connections });
    await act(async () =>
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(ConnectionList),
        })
      )
    );
    await flushAsync();
  }

  function clickDelete(id: string) {
    const trigger = q(`connection-item-${id}`);
    act(() => trigger.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
    act(() => q("context-connection-delete").click());
  }

  it("names the automation and the schedule that run on it", async () => {
    useAppStore.setState({
      automations: [onConnect("a1", "Nightly cleanup", ["build-box"])],
      schedules: [scheduleOn("s1", "Copy to the archive", ["build-box"])],
    });
    await renderWith([sshConnection("build-box")]);
    clickDelete("build-box");

    const text = q("confirm-delete-dialog").textContent ?? "";
    expect(text).toContain(
      "The automation “Nightly cleanup” and the schedule “Copy to the archive” run on it, and will stop doing so."
    );
    expect(deleteConnectionsWithUndo).not.toHaveBeenCalled();
    act(() => q("confirm-delete-confirm").click());
    expect(deleteConnectionsWithUndo).toHaveBeenCalledWith(["build-box"]);
  });

  it("says nothing of automations that name other connections", async () => {
    useAppStore.setState({ automations: [onConnect("a1", "Elsewhere", ["other"])] });
    await renderWith([sshConnection("build-box"), sshConnection("other")]);
    clickDelete("build-box");
    expect(q("confirm-delete-dialog").textContent).not.toContain("Elsewhere");
  });

  it("always confirms a referenced delete, even after the opt-out", async () => {
    seedSettings({ ...baseSettings, confirmUndoableDelete: false });
    useAppStore.setState({
      schedules: [scheduleOn("s1", "Copy to the archive", ["build-box"])],
    });
    await renderWith([sshConnection("build-box")]);
    clickDelete("build-box");
    expect(q("confirm-delete-dialog")).not.toBeNull();
    expect(q("confirm-delete-dialog").textContent).toContain(
      "The schedule “Copy to the archive” runs on it"
    );
    expect(q("confirm-delete-dont-ask-again")).toBeNull();
    expect(deleteConnectionsWithUndo).not.toHaveBeenCalled();
  });

  it("deletes an unreferenced connection without asking after the opt-out", async () => {
    seedSettings({ ...baseSettings, confirmUndoableDelete: false });
    await renderWith([sshConnection("build-box")]);
    clickDelete("build-box");
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(deleteConnectionsWithUndo).toHaveBeenCalledWith(["build-box"]);
  });

  it("says on the row's tooltip what runs when it connects", async () => {
    useAppStore.setState({
      automations: [onConnect("a1", "Nightly cleanup", ["build-box"])],
    });
    await renderWith([sshConnection("build-box"), sshConnection("other")]);
    expect(q("connection-item-build-box").getAttribute("aria-description")).toBe(
      "Double-click to connect: build-box\nWhen it connects: runs “Nightly cleanup”"
    );
    expect(q("connection-item-other").getAttribute("aria-description")).toBe(
      "Double-click to connect: other"
    );
  });
});
