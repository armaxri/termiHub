/**
 * #7018: the root crash screen works after the whole app tree is gone. It uses
 * no store and no toast host: Report a problem opens its own dialog, Export
 * diagnostics saves the bundle directly and shows the result in place.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { exportDiagnosticsBundle } from "@/services/api";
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
  redactDiagnosticText: vi.fn(async (text: string) => text),
}));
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

  it("exports diagnostics directly and shows where the bundle went", async () => {
    mockedSave.mockResolvedValue("/tmp/termihub-diagnostics.zip");
    mockedExport.mockResolvedValue({ path: "/tmp/termihub-diagnostics.zip", fileCount: 4 });
    renderCrashed();
    await act(async () => byId("root-crash-export")!.click());

    expect(mockedExport).toHaveBeenCalledWith("/tmp/termihub-diagnostics.zip");
    expect(byId("root-crash-export-status")!.textContent).toBe(
      "Diagnostics saved (4 files): /tmp/termihub-diagnostics.zip"
    );
    expect(useDiagnosticsDialogStore.getState().exportOpen).toBe(false);
  });

  it("writes nothing when the save dialog is cancelled, and shows a failed export", async () => {
    mockedSave.mockResolvedValue(null);
    renderCrashed();
    await act(async () => byId("root-crash-export")!.click());
    expect(mockedExport).not.toHaveBeenCalled();

    mockedSave.mockResolvedValue("/tmp/x.zip");
    mockedExport.mockRejectedValue(new Error("disk full"));
    await act(async () => byId("root-crash-export")!.click());
    const status = byId("root-crash-export-status")!;
    expect(status.getAttribute("data-kind")).toBe("error");
    expect(status.textContent).toBe("Export failed: disk full");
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
