/**
 * #7018: the root crash screen works after the whole app tree is gone. It uses
 * no store and no toast host: Report a problem opens its own dialog with the
 * crash's redacted error (#9372), Export diagnostics opens its own file review
 * (#9372) and shows the result in place.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  exportDiagnosticsBundle,
  listAgentCrashReports,
  listAgentLogs,
  localOpenFolder,
  previewDiagnosticsBundle,
  previewDiagnosticsEntry,
} from "@/services/api";
import { openHelpUrl } from "@/services/helpActions";
import { save } from "@/services/nativeDialog";
import { ErrorBoundary } from "@/components/ui";
import { useReportProblemStore } from "@/components/Help/reportProblemStore";
import { useDiagnosticsDialogStore } from "@/components/Diagnostics/diagnosticsDialogStore";
import { ROOT_CRASH_RELOAD_KEY, resetRootCrashReloadForTests } from "@/utils/rootCrashReload";
import {
  renderRootCrash,
  ROOT_KEEPS_FAILING_HINT,
  ROOT_RELOAD_NOTE,
  ROOT_SKIP_RESTORE_NOTE,
} from "./RootCrashScreen";

vi.mock("@/services/api", () => ({
  exportDiagnosticsBundle: vi.fn(),
  previewDiagnosticsBundle: vi.fn(),
  previewDiagnosticsEntry: vi.fn(),
  listAgentCrashReports: vi.fn(),
  listAgentLogs: vi.fn(),
  localOpenFolder: vi.fn(),
  redactDiagnosticText: vi.fn(async (text: string) => text),
}));
vi.mock("@/services/helpActions", () => ({ openHelpUrl: vi.fn() }));
vi.mock("@/services/nativeDialog", () => ({ save: vi.fn() }));
vi.mock("@/hooks/useAppInfo", () => {
  const info = {
    version: "0.1.0",
    gitHash: "abc1234",
    isDev: false,
    buildBranch: "main",
    buildCommitTime: null,
  };
  return { useAppInfo: () => info, loadAppInfo: () => Promise.resolve(info) };
});
vi.mock("@/utils/frontendLog", () => ({ frontendError: vi.fn(), frontendLog: vi.fn() }));

const mockedSave = vi.mocked(save);
const mockedExport = vi.mocked(exportDiagnosticsBundle);
const mockedPreview = vi.mocked(previewDiagnosticsBundle);
const mockedPreviewEntry = vi.mocked(previewDiagnosticsEntry);
const mockedOpenHelpUrl = vi.mocked(openHelpUrl);

const ENTRIES = [
  { name: "system-info.txt", size: 200, description: "App version, build and platform" },
  { name: "logs/termihub.log", size: 2048, description: "Application log" },
];

let container: HTMLDivElement;
let root: Root;
let errorSpy: ReturnType<typeof vi.spyOn>;
const reload = vi.fn();
const realLocation = window.location;

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function Boom(): never {
  throw new Error("store exploded");
}

function renderCrashed(): void {
  act(() => {
    root.render(
      <ErrorBoundary fallback={renderRootCrash}>
        <Boom />
      </ErrorBoundary>
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mockedSave.mockReset();
  mockedExport.mockReset();
  mockedPreview.mockReset();
  mockedPreview.mockResolvedValue(ENTRIES);
  mockedPreviewEntry.mockReset();
  mockedPreviewEntry.mockResolvedValue("termiHub log, redacted");
  mockedOpenHelpUrl.mockReset();
  mockedOpenHelpUrl.mockResolvedValue(undefined);
  vi.mocked(listAgentCrashReports).mockReset();
  vi.mocked(listAgentLogs).mockReset();
  useReportProblemStore.setState({ open: false });
  useDiagnosticsDialogStore.setState({ exportOpen: false });
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  window.sessionStorage.clear();
  resetRootCrashReloadForTests();
  reload.mockReset();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...realLocation, reload },
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  errorSpy.mockRestore();
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

/** Click Reload window (or the skip variant), then start the next load and crash again. */
function reloadAndCrashAgain(testId = "root-crash-action"): void {
  act(() => byId(testId)!.click());
  act(() => root.unmount());
  resetRootCrashReloadForTests();
  root = createRoot(container);
  renderCrashed();
}

/** The record the last reload left for the next load. */
function storedRecord(): unknown {
  const raw = window.sessionStorage.getItem(ROOT_CRASH_RELOAD_KEY);
  return raw ? JSON.parse(raw) : null;
}

describe("RootCrashScreen", () => {
  it("offers Reload window, copy, report and export, and says what a reload keeps", () => {
    renderCrashed();
    const screen = byId("root-crash")!;
    expect(screen.textContent).toContain("termiHub's window crashed");
    expect(screen.textContent).toContain(ROOT_RELOAD_NOTE);
    expect(byId("root-crash-action")!.textContent).toBe("Reload window");
    expect(byId("root-crash-copy")).not.toBeNull();
    expect(byId("root-crash-report")).not.toBeNull();
    expect(byId("root-crash-export")).not.toBeNull();
  });

  it("opens its own Report a problem dialog without the app's store", async () => {
    renderCrashed();
    await act(async () => byId("root-crash-report")!.click());

    expect(byId("report-problem-dialog")).not.toBeNull();
    expect(byId("report-problem-preview")!.textContent).toContain("0.1.0");
    // The store-backed dialog stays closed: it is gone with the app tree.
    expect(useReportProblemStore.getState().open).toBe(false);
  });

  it("includes the crash's redacted error in the report (#9372)", async () => {
    renderCrashed();
    await act(async () => byId("root-crash-report")!.click());

    const crashText = byId("report-problem-crash-text")!.textContent ?? "";
    expect(crashText).toContain("termiHub's window crashed");
    expect(crashText).toContain("Error: store exploded");

    await act(async () => byId("report-problem-open-issue")!.click());
    const url = new URL(mockedOpenHelpUrl.mock.calls[0][0]);
    expect(url.searchParams.get("what-happened")).toContain("Error: store exploded");
  });

  it("shows every file for review before it saves anything (#9372)", async () => {
    mockedSave.mockResolvedValue("/tmp/termihub-diagnostics.zip");
    mockedExport.mockResolvedValue({ path: "/tmp/termihub-diagnostics.zip", fileCount: 4 });
    renderCrashed();
    await act(async () => byId("root-crash-export")!.click());

    // The same review as Help ▸ Export diagnostics, for this computer only.
    expect(byId("diagnostics-export-dialog")).not.toBeNull();
    expect(byId("diagnostics-export-entry-logs/termihub.log")).not.toBeNull();
    expect(byId("diagnostics-export-local-only")).not.toBeNull();
    expect(listAgentCrashReports).not.toHaveBeenCalled();
    expect(listAgentLogs).not.toHaveBeenCalled();
    expect(mockedSave).not.toHaveBeenCalled();

    await act(async () => byId("diagnostics-export-entry-logs/termihub.log")!.click());
    expect(byId("diagnostics-export-preview-text")!.textContent).toBe("termiHub log, redacted");

    await act(async () => byId("diagnostics-export-save")!.click());
    expect(mockedExport).toHaveBeenCalledWith("/tmp/termihub-diagnostics.zip");
    expect(byId("diagnostics-export-dialog")).toBeNull();
    // Worded and laid out as in Report a problem (#10270): the file name, not the path.
    const saved = byId("root-crash-saved-export")!;
    expect(saved.textContent).toContain("Saved termihub-diagnostics.zip (4 files)");
    expect(saved.textContent).not.toContain("/tmp/");
    expect(byId("root-crash-export-status")!.textContent).toBe("");
    expect(useDiagnosticsDialogStore.getState().exportOpen).toBe(false);
  });

  it("shows the exported zip in the file manager in one click (#10270)", async () => {
    mockedSave.mockResolvedValue("/tmp/diag/termihub-diagnostics.zip");
    mockedExport.mockResolvedValue({ path: "/tmp/diag/termihub-diagnostics.zip", fileCount: 4 });
    vi.mocked(localOpenFolder).mockReset();
    vi.mocked(localOpenFolder).mockResolvedValue(undefined);
    renderCrashed();
    await act(async () => byId("root-crash-export")!.click());
    await act(async () => byId("diagnostics-export-save")!.click());

    await act(async () => byId("root-crash-reveal-export")!.click());
    expect(localOpenFolder).toHaveBeenCalledWith("/tmp/diag");
    expect(byId("root-crash-export-status")!.textContent).toBe("");
  });

  it("keeps the saved zip and says why when the folder can't be opened (#10270)", async () => {
    mockedSave.mockResolvedValue("/tmp/diag/termihub-diagnostics.zip");
    mockedExport.mockResolvedValue({ path: "/tmp/diag/termihub-diagnostics.zip", fileCount: 4 });
    vi.mocked(localOpenFolder).mockReset();
    vi.mocked(localOpenFolder).mockRejectedValue(new Error("folder is gone"));
    renderCrashed();
    await act(async () => byId("root-crash-export")!.click());
    await act(async () => byId("diagnostics-export-save")!.click());

    await act(async () => byId("root-crash-reveal-export")!.click());
    expect(byId("root-crash-saved-export")).not.toBeNull();
    expect(byId("root-crash-export-status")!.textContent).toBe(
      "Couldn't open the folder: folder is gone"
    );
  });

  it("writes nothing when the save dialog is cancelled, and shows a failed export", async () => {
    mockedSave.mockResolvedValue(null);
    renderCrashed();
    await act(async () => byId("root-crash-export")!.click());
    await act(async () => byId("diagnostics-export-save")!.click());
    expect(mockedExport).not.toHaveBeenCalled();
    expect(byId("diagnostics-export-dialog")).not.toBeNull();

    mockedSave.mockResolvedValue("/tmp/x.zip");
    mockedExport.mockRejectedValue(new Error("disk full"));
    await act(async () => byId("diagnostics-export-save")!.click());
    expect(byId("diagnostics-export-error")!.textContent).toBe("Export failed: disk full");
  });

  it("exports from the report through the review the report promises (#9372)", async () => {
    mockedSave.mockResolvedValue("/tmp/termihub-diagnostics.zip");
    mockedExport.mockResolvedValue({ path: "/tmp/termihub-diagnostics.zip", fileCount: 4 });
    renderCrashed();
    await act(async () => byId("root-crash-report")!.click());
    expect(byId("report-problem-dialog")!.textContent).toContain(
      "you can check every file before you save it"
    );

    await act(async () => byId("report-problem-export-diagnostics")!.click());
    expect(byId("report-problem-dialog")).toBeNull();
    expect(byId("diagnostics-export-dialog")).not.toBeNull();
    expect(mockedSave).not.toHaveBeenCalled();

    await act(async () => byId("diagnostics-export-save")!.click());
    expect(byId("diagnostics-export-dialog")).toBeNull();
    expect(byId("report-problem-saved-export")!.textContent).toContain("termihub-diagnostics.zip");
  });

  it("returns to the report when its review is cancelled", async () => {
    renderCrashed();
    await act(async () => byId("root-crash-report")!.click());
    await act(async () => byId("report-problem-export-diagnostics")!.click());
    const cancel = [...byId("diagnostics-export-dialog")!.querySelectorAll("button")].find(
      (b) => b.textContent === "Cancel"
    )!;
    await act(async () => cancel.click());
    expect(byId("diagnostics-export-dialog")).toBeNull();
    expect(byId("report-problem-dialog")).not.toBeNull();
    expect(byId("report-problem-saved-export")).toBeNull();
  });

  it("counts crashes across reloads and switches the hint after two (#9371)", () => {
    renderCrashed();
    expect(byId("root-crash-hint")!.textContent).not.toBe(ROOT_KEEPS_FAILING_HINT);
    expect(byId("root-crash-keeps-failing-action")).toBeNull();

    reloadAndCrashAgain();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(byId("root-crash-hint")!.textContent).toBe(ROOT_KEEPS_FAILING_HINT);
    expect(byId("root-crash")!.textContent).toContain(ROOT_SKIP_RESTORE_NOTE);
    expect(byId("root-crash-keeps-failing-action")!.textContent).toBe(
      "Reload without reopening tabs"
    );
  });

  it("Reload window keeps the restore; Reload without reopening tabs skips it (#9371)", () => {
    renderCrashed();
    reloadAndCrashAgain();
    act(() => byId("root-crash-action")!.click());
    expect(storedRecord()).toEqual({ crashes: 2, skipRestore: false });

    act(() => byId("root-crash-keeps-failing-action")!.click());
    expect(storedRecord()).toEqual({ crashes: 2, skipRestore: true });
    expect(reload).toHaveBeenCalledTimes(3);
  });
});
