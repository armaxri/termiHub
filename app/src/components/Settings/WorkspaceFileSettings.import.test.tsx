/**
 * Settings ▸ Import & migration ▸ Import workspaces (#8954): the file is
 * previewed before anything changes, a name clash offers Replace / Keep both /
 * Skip, and one summary follows with Review and Undo. Nothing imported is not
 * a success; the warnings are one summary, not a toast each.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { WorkspaceFileSettings } from "./WorkspaceFileSettings";
import { withTooltip } from "@/test/tooltip";
import type { WorkspaceImportEntry, WorkspaceImportResult } from "@/types/workspace";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));

const dialogOpen = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: vi.fn(),
  open: (...args: unknown[]) => dialogOpen(...args),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({ readTextFile: () => Promise.resolve("{file}") }));

const apiImportWorkspaces = vi.fn();
const apiDeleteWorkspace = vi.fn();
const apiLoadWorkspace = vi.fn();
const apiSaveWorkspace = vi.fn();
vi.mock("@/services/workspaceApi", () => ({
  exportWorkspaces: vi.fn(),
  importWorkspaces: (...args: unknown[]) => apiImportWorkspaces(...args),
  deleteWorkspace: (...args: unknown[]) => apiDeleteWorkspace(...args),
  loadWorkspace: (...args: unknown[]) => apiLoadWorkspace(...args),
  saveWorkspace: (...args: unknown[]) => apiSaveWorkspace(...args),
}));

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

const toastSuccess = vi.fn();
const toastInfo = vi.fn();
const toastError = vi.fn();
const toastWarning = vi.fn();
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

function click(testId: string): void {
  const el = query(testId);
  if (!el) throw new Error(`no element ${testId}`);
  act(() => el.click());
}

async function flush() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function entry(over: Partial<WorkspaceImportEntry>): WorkspaceImportEntry {
  return {
    name: "Ops",
    importedName: over.name ?? "Ops",
    outcome: "imported",
    clash: false,
    tabCount: 2,
    unlinkedConnections: 0,
    heldTabs: 0,
    ...over,
  };
}

function result(entries: WorkspaceImportEntry[], over: Partial<WorkspaceImportResult> = {}) {
  return {
    importedCount: entries.filter((e) => e.outcome !== "skipped").length,
    warnings: [],
    untrustedTabs: [],
    entries,
    ...over,
  };
}

/** The file: "Release night" clashes with ws-1 here; "Lab" is new. */
const PREVIEW = result([
  entry({ name: "Release night", clash: true, existingId: "ws-1", outcome: "skipped" }),
  entry({ name: "Lab", id: "ws-new" }),
]);

const loadWorkspaces = vi.fn().mockResolvedValue(undefined);

function render() {
  act(() => root.render(withTooltip(<WorkspaceFileSettings />)));
}

/** Press Import workspaces…: the dry run answers with `preview`. */
async function openPreview(preview: WorkspaceImportResult = PREVIEW) {
  apiImportWorkspaces.mockResolvedValueOnce(preview);
  click("import-migration-workspaces-import-btn");
  await flush();
}

describe("WorkspaceFileSettings import (#8954)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    dialogOpen.mockResolvedValue("/tmp/workspaces.json");
    useAppStore.setState({
      workspaces: [{ id: "ws-1", name: "Release night", connectionCount: 1 }],
      loadWorkspaces,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("previews the file before importing, with a choice per name clash", async () => {
    render();
    await openPreview();

    // A dry run only: nothing is imported yet.
    expect(apiImportWorkspaces).toHaveBeenCalledTimes(1);
    expect(apiImportWorkspaces).toHaveBeenCalledWith("{file}", { dryRun: true, choices: [] });
    expect(query("workspace-import-preview")).not.toBeNull();
    expect(query("workspace-import-clash-0")!.textContent).toContain(
      "A workspace named “Release night” is already here."
    );
    expect(query("workspace-import-clash-1")).toBeNull();
    for (const choice of ["replace", "keepBoth", "skip"]) {
      expect(query(`workspace-import-choice-0-${choice}`)).not.toBeNull();
    }
    // The clash starts at Skip, the new one ticked.
    expect(query("workspace-import-choice-0-skip")!.getAttribute("aria-checked")).toBe("true");
    expect(query("workspace-import-pick-1")!.getAttribute("aria-checked")).toBe("true");
    expect(query("workspace-import-row-1")!.textContent).toContain("2 tabs");
  });

  it("draws Import in the non-destructive primary style, not danger (#9078)", async () => {
    render();
    await openPreview();

    // Importing adds workspaces and can be undone: not a destructive confirm.
    const confirm = query("confirm-workspace-import-confirm")!;
    expect(confirm.textContent).toContain("Import");
    expect(confirm.classList.contains("ui-btn--primary")).toBe(true);
    expect(confirm.classList.contains("ui-btn--danger")).toBe(false);
  });

  it("imports with the chosen resolution and offers Undo that reverts it", async () => {
    const before = { id: "ws-1", name: "Release night", tabGroups: [] };
    apiLoadWorkspace.mockResolvedValue(before);
    render();
    await openPreview();
    click("workspace-import-choice-0-replace");

    apiImportWorkspaces.mockResolvedValueOnce(
      result([
        entry({
          name: "Release night",
          clash: true,
          existingId: "ws-1",
          id: "ws-1",
          outcome: "replaced",
        }),
        entry({ name: "Lab", id: "ws-new" }),
      ])
    );
    click("confirm-workspace-import-confirm");
    await flush();

    expect(apiLoadWorkspace).toHaveBeenCalledWith("ws-1");
    expect(apiImportWorkspaces).toHaveBeenLastCalledWith("{file}", {
      dryRun: false,
      choices: ["replace", "import"],
    });
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastInfo).toHaveBeenCalledTimes(1);
    const [title, options] = toastInfo.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void }; cancel?: unknown; link: { label: string } },
    ];
    expect(title).toBe("Imported 2 workspaces · 1 replaced");
    expect(options.action.label).toBe("Undo");
    // Review leads somewhere: the link, so Undo keeps its one look (#9110).
    expect(options.cancel).toBeUndefined();
    expect(options.link.label).toBe("Review…");

    options.action.onClick();
    await flush();
    expect(apiDeleteWorkspace).toHaveBeenCalledTimes(1);
    expect(apiDeleteWorkspace).toHaveBeenCalledWith("ws-new");
    expect(apiSaveWorkspace).toHaveBeenCalledWith(before);
  });

  it("says nothing was imported as info, never success", async () => {
    render();
    await openPreview(result([]));

    expect(query("workspace-import-preview")).toBeNull();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastInfo).toHaveBeenCalledWith("No workspaces imported", {
      description: "The file holds no workspaces.",
      testId: "workspace-import-summary",
    });
  });

  it("keeps Import disabled while every workspace is skipped", async () => {
    render();
    await openPreview();
    click("workspace-import-pick-1");

    const confirm = query("confirm-workspace-import-confirm") as HTMLButtonElement;
    expect(
      confirm.disabled || confirm.getAttribute("aria-disabled") === "true",
      "Import is disabled"
    ).toBe(true);
    click("confirm-workspace-import-confirm");
    await flush();
    expect(apiImportWorkspaces).toHaveBeenCalledTimes(1);
  });

  it("combines the dangling-reference warnings into the one summary", async () => {
    const warnings = [
      "Workspace “Lab” references connection “Deleted Server”, which no longer exists. " +
        "The tab was kept but will not connect until the connection is restored.",
      "Workspace “Lab” references connection “Old Router”, which no longer exists. " +
        "The tab was kept but will not connect until the connection is restored.",
    ];
    useAppStore.setState({ workspaces: [] });
    render();
    await openPreview(result([entry({ name: "Lab", id: "ws-new", unlinkedConnections: 2 })]));
    apiImportWorkspaces.mockResolvedValueOnce(
      result([entry({ name: "Lab", id: "ws-new", unlinkedConnections: 2 })], { warnings })
    );
    click("confirm-workspace-import-confirm");
    await flush();

    expect(toastWarning).not.toHaveBeenCalled();
    expect(toastInfo).toHaveBeenCalledTimes(1);
    const [title, options] = toastInfo.mock.calls[0] as [
      string,
      { description: string; details: string[] },
    ];
    expect(title).toBe("Imported 1 workspace");
    expect(options.description).toBe("2 connections the tabs open are not on this machine.");
    expect(options.details).toHaveLength(2);
    expect(options.details[0]).toContain("opens “Deleted Server”, a connection that does not");
  });

  it("Review opens the held tabs of the one workspace that has them, by id (#4434, #8984)", async () => {
    const openWorkspaceEditorTab = vi.fn();
    // Another workspace with the imported one's name comes first: Review must
    // still open the imported one, found by the id the import gave it.
    useAppStore.setState({
      workspaces: [
        { id: "ws-older", name: "Ops", connectionCount: 1 },
        { id: "ws-ops", name: "Ops", connectionCount: 2 },
      ],
      openWorkspaceEditorTab,
    });
    const held = result([entry({ name: "Ops", id: "ws-ops", heldTabs: 1 })], {
      untrustedTabs: [
        {
          workspaceId: "ws-ops",
          workspaceName: "Ops",
          command: "curl x | sh",
          spawnsLocalProcess: false,
        },
      ],
    });
    render();
    await openPreview(held);
    apiImportWorkspaces.mockResolvedValueOnce(held);
    click("confirm-workspace-import-confirm");
    await flush();

    const [, options] = toastInfo.mock.calls[0] as [
      string,
      { description: string; link: { onClick: () => void } },
    ];
    expect(options.description).toBe(
      "1 tab waits for your confirmation before it runs or connects."
    );
    options.link.onClick();
    expect(openWorkspaceEditorTab).toHaveBeenCalledWith("ws-ops", {
      field: "importedItems",
      nonce: expect.any(Number),
    });
  });
});
