/**
 * #7020 — Settings ▸ General ▸ Diagnostics leads to the report flow: Report a
 * problem and the Log viewer replace "Copy debug info" (the build-info block's
 * one Copy is the only copy action left), and past local crash reports stay
 * listed after their notice was shown.
 */
import { inRowActionsSlot } from "@/test/settingsRowActions";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AppSettings } from "@/types/connection";
import { GeneralSettings } from "./GeneralSettings";
import { TooltipProvider } from "@/components/ui";
import { listCrashReports } from "@/services/api";
import { useReportProblemStore } from "@/components/Help/reportProblemStore";
import { useDiagnosticsDialogStore } from "@/components/Diagnostics/diagnosticsDialogStore";

vi.mock("@/utils/shell-detection", () => ({
  detectAvailableShells: vi.fn().mockResolvedValue([]),
  getWslDistroName: vi.fn(() => null),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendError: vi.fn(),
}));

vi.mock("@/services/api", () => ({
  getLogFilePath: vi.fn().mockResolvedValue("/home/u/logs/termihub.log"),
  setFileLogLevel: vi.fn().mockResolvedValue(undefined),
  listCrashReports: vi.fn(),
  readCrashReport: vi
    .fn()
    .mockResolvedValue(
      "termiHub crash report\nversion:   0.1.0\ntime:      2026-12-02T08:15:00Z\n\nmessage:\nboom"
    ),
}));

const BASE_SETTINGS: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
  fileLogLevel: "info",
};

let container: HTMLDivElement;
let root: Root;
const listReports = vi.mocked(listCrashReports);

const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function renderSettings(): Promise<void> {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <GeneralSettings settings={BASE_SETTINGS} onChange={() => {}} />
      </TooltipProvider>
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("GeneralSettings — Diagnostics leads to the report flow (#7020)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useReportProblemStore.setState({ open: false, savedExport: null });
    useDiagnosticsDialogStore.setState({
      viewedReport: null,
      viewedAgentReport: null,
      viewedLocalReports: false,
    });
    listReports.mockReset().mockResolvedValue([]);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("offers Report a problem and the Log viewer instead of Copy debug info", async () => {
    await renderSettings();

    expect(byId("settings-copy-debug-info")).toBeNull();
    expect(container.textContent).not.toContain("Copy debug info");

    await act(async () => byId("settings-report-problem")!.click());
    expect(useReportProblemStore.getState().open).toBe(true);
  });

  it("puts its row buttons in the shared actions slot (#8056)", async () => {
    await renderSettings();
    for (const id of [
      "settings-report-problem",
      "settings-open-log-viewer",
      "settings-export-diagnostics",
    ]) {
      expect(inRowActionsSlot(byId(id)), id).toBe(true);
    }
  });

  it("opens the Log viewer tab", async () => {
    const openLogViewerTab = vi.fn();
    useAppStore.setState({ openLogViewerTab });
    await renderSettings();

    await act(async () => byId("settings-open-log-viewer")!.click());

    expect(openLogViewerTab).toHaveBeenCalledTimes(1);
  });

  it("lists past crash reports, newest first, and opens one in the viewer", async () => {
    listReports.mockResolvedValue([
      { name: "crash-20261202T081500Z-42.txt", size: 2048 },
      { name: "crash-20261120T170000Z-7.txt", size: 1024 },
    ]);
    await renderSettings();

    expect(byId("settings-crash-reports-summary")!.textContent).toBe(
      "2 crash reports on this computer."
    );
    await act(async () =>
      byId("settings-crash-report-view-crash-20261202T081500Z-42.txt")!.click()
    );
    expect(useDiagnosticsDialogStore.getState().viewedReport).toBe("crash-20261202T081500Z-42.txt");
  });

  it("names each report by its date and version, with View report (#8573)", async () => {
    listReports.mockResolvedValue([{ name: "crash-20261202T081500Z-42.txt", size: 2048 }]);
    await renderSettings();
    const name = "crash-20261202T081500Z-42.txt";
    const time = byId(`settings-crash-report-time-${name}`)!.textContent!;
    expect(time).toMatch(/2026/);
    expect(time).not.toContain(name);
    expect(time).toContain("Version 0.1.0");
    expect(byId(`settings-crash-report-view-${name}`)!.textContent).toBe("View report");
  });

  it("offers Show all when it lists fewer reports than it counts (#10198)", async () => {
    const names = Array.from({ length: 7 }, (_, i) => `crash-202612${10 + i}T080000Z-${i}.txt`);
    listReports.mockResolvedValue(names.map((name) => ({ name, size: 1024 })));
    await renderSettings();

    expect(byId("settings-crash-reports-summary")!.textContent).toBe(
      "7 crash reports on this computer."
    );
    expect(container.querySelectorAll("[data-testid^='settings-crash-report-view-']")).toHaveLength(
      5
    );
    const showAll = byId("settings-crash-reports-show-all")!;
    expect(showAll.textContent).toBe("Show all (7)");
    await act(async () => showAll.click());
    expect(useDiagnosticsDialogStore.getState().viewedLocalReports).toBe(true);
  });

  it("offers no Show all while it lists every report (#10198)", async () => {
    listReports.mockResolvedValue([{ name: "crash-20261202T081500Z-42.txt", size: 2048 }]);
    await renderSettings();
    expect(byId("settings-crash-reports-show-all")).toBeNull();
  });

  it("says so when termiHub has not crashed", async () => {
    await renderSettings();

    expect(byId("settings-crash-reports-summary")!.textContent).toContain("No crash reports");
  });

  it("says so when the crash reports cannot be listed", async () => {
    listReports.mockRejectedValue(new Error("no log directory"));
    await renderSettings();

    expect(byId("settings-crash-reports-summary")!.textContent).toBe(
      "Could not list the crash reports."
    );
  });
});
