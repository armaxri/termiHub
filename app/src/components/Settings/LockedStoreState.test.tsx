import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { RecoveryWarning } from "@/types/connection";
import { useAppStore } from "@/store/appStore";
import { getConfigDir, localOpenFolder } from "@/services/api";
import { ConnectionsEmptyState } from "@/components/Sidebar/ConnectionsEmptyState";
import { WorkspacesEmptyState } from "@/components/WorkspaceSidebar/WorkspacesEmptyState";
import { LockedStoreState } from "./LockedStoreState";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  getConfigDir: vi.fn(() => Promise.resolve("/home/me/.config/termihub")),
  localOpenFolder: vi.fn(() => Promise.resolve()),
}));

function newer(fileName: string): RecoveryWarning {
  return { fileName, message: "Saved by a newer termiHub.", details: null, kind: "newerVersion" };
}

let container: HTMLDivElement;
let root: Root;
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const labels = (el: HTMLElement) =>
  Array.from(el.querySelectorAll("button")).map((b) => b.textContent?.trim());

describe("LockedStoreState (#9368)", () => {
  beforeEach(() => {
    useAppStore.setState({ recoveryWarnings: [], recoveryDialogOpen: false });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState({ recoveryWarnings: [], recoveryDialogOpen: false });
  });

  it("offers the recovery dialog's two ways forward and reopens it", async () => {
    const checkForUpdates = vi.fn(() => Promise.resolve());
    const openSettingsTab = vi.fn();
    useAppStore.setState({ checkForUpdates, openSettingsTab });
    act(() => root.render(<LockedStoreState stores={["workspaces"]} />));
    const state = q("locked-store-state")!;
    expect(state.textContent).toContain("Your workspaces were saved by a newer termiHub");
    expect(labels(state)[0]).toBe("Get the latest version");
    expect(labels(state)[2]).toBe("What happened?");

    act(() => q("locked-store-state-get-latest")!.click());
    expect(checkForUpdates).toHaveBeenCalledWith(true);
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "updates" });

    await act(async () => q("locked-store-state-show-folder")!.click());
    expect(getConfigDir).toHaveBeenCalled();
    expect(localOpenFolder).toHaveBeenCalledWith("/home/me/.config/termihub");

    act(() => q("locked-store-state-details")!.click());
    expect(useAppStore.getState().recoveryDialogOpen).toBe(true);
  });

  it("replaces the Connections first-use empty, with no create or import", () => {
    useAppStore.setState({ recoveryWarnings: [newer("connections.json")] });
    act(() => root.render(<ConnectionsEmptyState onNewConnection={vi.fn()} onImport={vi.fn()} />));
    expect(q("connections-locked")).not.toBeNull();
    expect(q("connections-empty-state")).toBeNull();
    expect(q("connections-empty-new-connection")).toBeNull();
    expect(q("connections-empty-import")).toBeNull();
  });

  it("replaces the Workspaces first-use empty, with no create", () => {
    useAppStore.setState({ recoveryWarnings: [newer("workspaces.json")] });
    act(() =>
      root.render(<WorkspacesEmptyState hasSavableTabs onNew={vi.fn()} onSaveCurrent={vi.fn()} />)
    );
    expect(q("workspaces-locked")).not.toBeNull();
    expect(q("workspace-empty-new-btn")).toBeNull();
    expect(q("workspace-empty-save-current-btn")).toBeNull();
  });

  it("leaves a list alone while only another store is locked", () => {
    useAppStore.setState({ recoveryWarnings: [newer("tunnels.json")] });
    act(() => root.render(<ConnectionsEmptyState onNewConnection={vi.fn()} />));
    expect(q("connections-locked")).toBeNull();
    expect(q("connections-empty-new-connection")).not.toBeNull();
  });
});
