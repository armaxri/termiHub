/**
 * Settings ▸ Import & migration ▸ Import / export workspaces (#8178): the one
 * place to move workspaces to and from a file, beside the automations. The
 * flows moved here from the Workspaces toolbar unchanged, imported-command
 * confirmation included (#4434).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { WorkspaceFileSettings } from "./WorkspaceFileSettings";
import { IMPORT_WORKSPACES_ANCHOR } from "./settingsAnchors";
import { withTooltip } from "@/test/tooltip";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(vi.fn()),
}));

// Stub the native file dialogs and fs so import/export can be driven from tests.
const dialogSave = vi.fn();
const dialogOpen = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: (...args: unknown[]) => dialogSave(...args),
  open: (...args: unknown[]) => dialogOpen(...args),
}));

const fsReadTextFile = vi.fn();
vi.mock("@tauri-apps/plugin-fs", () => ({
  readTextFile: (...args: unknown[]) => fsReadTextFile(...args),
}));

const apiSaveExportFile = vi.fn();
vi.mock("@/services/api", async (orig) => ({
  ...(await orig<typeof import("@/services/api")>()),
  saveExportFile: (...args: unknown[]) => apiSaveExportFile(...args),
}));

const apiExportWorkspaces = vi.fn();
const apiImportWorkspaces = vi.fn();
vi.mock("@/services/workspaceApi", () => ({
  exportWorkspaces: (...args: unknown[]) => apiExportWorkspaces(...args),
  importWorkspaces: (...args: unknown[]) => apiImportWorkspaces(...args),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(),
}));

const toastSuccess = vi.fn();
const toastInfo = vi.fn();
const toastError = vi.fn();
const toastWarning = vi.fn();

// Keep the real UI primitives, but spy on the toast helper to assert feedback.
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      success: (...args: unknown[]) => toastSuccess(...args),
      info: (...args: unknown[]) => toastInfo(...args),
      error: (...args: unknown[]) => toastError(...args),
      warning: (...args: unknown[]) => toastWarning(...args),
      failure: (f: ToastFailure) => failureTo(toastError, f),
    },
  };
});

import { useAppStore } from "@/store/appStore";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

/** Flush a microtask queue turn so awaited promises settle inside act(). */
async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

const WORKSPACES = [
  { id: "ws-1", name: "Team", connectionCount: 2 },
  { id: "ws-2", name: "Solo", description: "Just me", connectionCount: 1 },
];

/** Open the export picker and press Export with what is ticked (#8203). */
async function exportVia(untick: string[] = []): Promise<void> {
  act(() => (query("import-migration-workspaces-export-btn") as HTMLButtonElement).click());
  for (const id of untick) {
    act(() => (query(`workspace-export-picker-check-${id}`) as HTMLButtonElement).click());
  }
  act(() => (query("workspace-export-submit") as HTMLButtonElement).click());
  await flush();
}

describe("WorkspaceFileSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("sits at its own anchor on the page", () => {
    act(() => {
      root.render(withTooltip(<WorkspaceFileSettings />));
    });
    expect(query("import-migration-workspaces")!.getAttribute("data-settings-anchor")).toBe(
      IMPORT_WORKSPACES_ANCHOR
    );
    expect(query("import-migration-workspaces-import-btn")!.textContent).toBe("Import workspaces…");
    expect(query("import-migration-workspaces-export-btn")!.textContent).toBe("Export workspaces…");
  });

  it("surfaces an error toast when import fails", async () => {
    const loadWorkspaces = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ workspaces: [], loadWorkspaces });
    dialogOpen.mockResolvedValue("/tmp/workspaces.json");
    fsReadTextFile.mockResolvedValue("not json");
    apiImportWorkspaces.mockRejectedValue(new Error("invalid JSON"));

    act(() => {
      root.render(withTooltip(<WorkspaceFileSettings />));
    });

    act(() => (query("import-migration-workspaces-import-btn") as HTMLButtonElement).click());
    await flush();

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("shows no toast when the import file dialog is cancelled", async () => {
    const loadWorkspaces = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ workspaces: [], loadWorkspaces });
    dialogOpen.mockResolvedValue(null);

    act(() => {
      root.render(withTooltip(<WorkspaceFileSettings />));
    });

    act(() => (query("import-migration-workspaces-import-btn") as HTMLButtonElement).click());
    await flush();

    expect(apiImportWorkspaces).not.toHaveBeenCalled();
    expect(loadWorkspaces).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("surfaces a success toast when export succeeds", async () => {
    useAppStore.setState({ workspaces: WORKSPACES });
    apiExportWorkspaces.mockResolvedValue({ json: "{}", warnings: [], untrustedTabs: [] });
    dialogSave.mockResolvedValue("/tmp/out.json");
    apiSaveExportFile.mockResolvedValue(undefined);

    act(() => {
      root.render(withTooltip(<WorkspaceFileSettings />));
    });

    await exportVia();

    expect(apiSaveExportFile).toHaveBeenCalledWith("/tmp/out.json", "{}", { private: false });
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("surfaces export warnings after the file is written", async () => {
    useAppStore.setState({ workspaces: WORKSPACES });
    apiExportWorkspaces.mockResolvedValue({
      json: "{}",
      warnings: ["Workspace “Team”: connection “Web” exists in two files"],
    });
    dialogSave.mockResolvedValue("/tmp/out.json");
    apiSaveExportFile.mockResolvedValue(undefined);

    act(() => {
      root.render(withTooltip(<WorkspaceFileSettings />));
    });

    await exportVia();

    expect(apiSaveExportFile).toHaveBeenCalledWith("/tmp/out.json", "{}", { private: false });
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    // One warning, not a red error: the file was written fine (#8954).
    expect(toastError).not.toHaveBeenCalled();
    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(toastWarning).toHaveBeenCalledWith("A connection reference will not travel", {
      description: "They were exported by id: their names are not unique here.",
      details: ["Workspace “Team”: connection “Web” exists in two files"],
    });
  });

  it("shows no export warnings when the export file dialog is cancelled", async () => {
    useAppStore.setState({ workspaces: WORKSPACES });
    apiExportWorkspaces.mockResolvedValue({ json: "{}", warnings: ["ambiguous"] });
    dialogSave.mockResolvedValue(null);

    act(() => {
      root.render(withTooltip(<WorkspaceFileSettings />));
    });

    await exportVia();

    expect(toastError).not.toHaveBeenCalled();
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it("surfaces an error toast when export fails", async () => {
    useAppStore.setState({ workspaces: WORKSPACES });
    apiExportWorkspaces.mockResolvedValue({ json: "{}", warnings: [], untrustedTabs: [] });
    dialogSave.mockResolvedValue("/tmp/out.json");
    apiSaveExportFile.mockRejectedValue(new Error("permission denied"));

    act(() => {
      root.render(withTooltip(<WorkspaceFileSettings />));
    });

    await exportVia();

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("shows no toast when the export file dialog is cancelled", async () => {
    useAppStore.setState({ workspaces: WORKSPACES });
    apiExportWorkspaces.mockResolvedValue({ json: "{}", warnings: [], untrustedTabs: [] });
    dialogSave.mockResolvedValue(null);

    act(() => {
      root.render(withTooltip(<WorkspaceFileSettings />));
    });

    await exportVia();

    expect(apiSaveExportFile).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });
  it("exports every workspace by default (#8203)", async () => {
    useAppStore.setState({ workspaces: WORKSPACES });
    apiExportWorkspaces.mockResolvedValue({ json: "{}", warnings: [] });
    dialogSave.mockResolvedValue("/tmp/out.json");
    apiSaveExportFile.mockResolvedValue(undefined);
    act(() => {
      root.render(withTooltip(<WorkspaceFileSettings />));
    });
    act(() => (query("import-migration-workspaces-export-btn") as HTMLButtonElement).click());
    expect(query("workspace-export-picker-count")!.textContent).toBe("2 of 2 workspaces selected");
    act(() => (query("workspace-export-submit") as HTMLButtonElement).click());
    await flush();
    expect(apiExportWorkspaces).toHaveBeenCalledWith(null);
    expect(toastSuccess).toHaveBeenCalledWith("Exported workspaces");
  });

  it("exports only the ticked workspaces (#8203)", async () => {
    useAppStore.setState({ workspaces: WORKSPACES });
    apiExportWorkspaces.mockResolvedValue({ json: "{}", warnings: [] });
    dialogSave.mockResolvedValue("/tmp/out.json");
    apiSaveExportFile.mockResolvedValue(undefined);
    act(() => {
      root.render(withTooltip(<WorkspaceFileSettings />));
    });
    await exportVia(["ws-1"]);
    expect(apiExportWorkspaces).toHaveBeenCalledWith(["ws-2"]);
    expect(toastSuccess).toHaveBeenCalledWith("Exported 1 workspace");
  });

  it("is off without workspaces", () => {
    useAppStore.setState({ workspaces: [] });
    act(() => {
      root.render(withTooltip(<WorkspaceFileSettings />));
    });
    expect((query("import-migration-workspaces-export-btn") as HTMLButtonElement).disabled).toBe(
      true
    );
  });
});
