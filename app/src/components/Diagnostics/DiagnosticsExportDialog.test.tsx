import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { save } from "@tauri-apps/plugin-dialog";
import * as api from "@/services/api";
import { DiagnosticsExportDialog, defaultDiagnosticsFileName } from "./DiagnosticsExportDialog";
import { openDiagnosticsExport, useDiagnosticsDialogStore } from "./diagnosticsDialogStore";
import { toast } from "@/components/ui";
import { recordToastCalls } from "@/test/inlineStatusProbe";
import { useAgentRowRequests } from "@/components/Sidebar/AgentNode/agentRowRequest";
import { crashReportLabel, crashReportMeta } from "@/utils/crashReportName";

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    previewDiagnosticsBundle: vi.fn(),
    previewDiagnosticsEntry: vi.fn(),
    exportDiagnosticsBundle: vi.fn(),
    localOpenFolder: vi.fn(),
    listAgentCrashReports: vi.fn(),
    listAgentLogs: vi.fn(),
    readAgentCrashReport: vi.fn(),
  };
});

vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
  (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
);

const BUILD_BOX = { id: "agent-a", name: "Build box", connectionState: "connected" };
let mockAgents: { id: string; name: string; connectionState: string }[] = [BUILD_BOX];

vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({ remoteAgents: mockAgents }),
}));

const mockedApi = vi.mocked(api);
const mockedSave = vi.mocked(save);

const ENTRIES = [
  { name: "README.txt", size: 400, description: "What this bundle contains" },
  { name: "system-info.txt", size: 200, description: "App version, build and platform" },
  { name: "logs/termihub.log", size: 2048, description: "Application log" },
  {
    name: "crash-reports/crash-20260926T120102Z-1.txt",
    size: 900,
    description: "Crash report",
  },
];

let container: HTMLDivElement;
let root: Root;

function byTestId(id: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${id}"]`);
}

async function renderOpen() {
  await act(async () => {
    root.render(<DiagnosticsExportDialog />);
  });
  await act(async () => {
    useDiagnosticsDialogStore.getState().setExportOpen(true);
  });
}

async function clickSave() {
  await act(async () => {
    byTestId("diagnostics-export-save")?.click();
  });
}

describe("DiagnosticsExportDialog", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useDiagnosticsDialogStore.setState({
      exportOpen: false,
      viewedReport: null,
      onExportDone: null,
    });
    mockedApi.previewDiagnosticsBundle.mockResolvedValue(ENTRIES);
    mockedApi.exportDiagnosticsBundle.mockResolvedValue({ path: "/tmp/d.zip", fileCount: 4 });
    mockedApi.listAgentCrashReports.mockResolvedValue([]);
    mockedApi.listAgentLogs.mockResolvedValue([]);
    mockAgents = [BUILD_BOX];
    useAgentRowRequests.setState({ pending: null });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("lists every file the bundle will include before saving", async () => {
    await renderOpen();
    const list = byTestId("diagnostics-export-files");
    expect(list).not.toBeNull();
    for (const e of ENTRIES) expect(list?.textContent).toContain(e.name);
    expect(mockedApi.exportDiagnosticsBundle).not.toHaveBeenCalled();
  });

  it("writes to the destination the user picked", async () => {
    mockedSave.mockResolvedValue("/Users/me/Desktop/diag.zip");
    await renderOpen();
    await clickSave();
    expect(mockedSave).toHaveBeenCalledTimes(1);
    expect(mockedApi.exportDiagnosticsBundle).toHaveBeenCalledWith(
      "/Users/me/Desktop/diag.zip",
      [],
      []
    );
    expect(useDiagnosticsDialogStore.getState().exportOpen).toBe(false);
  });

  it("shows the saved message as a toast after the dialog closed (#6718)", async () => {
    mockedSave.mockResolvedValue("/tmp/d.zip");
    const calls = recordToastCalls(vi.spyOn(toast, "success"));
    await renderOpen();
    await clickSave();
    expect(byTestId("diagnostics-export-save")).toBeNull();
    expect(calls).toEqual([{ message: "Saved diagnostics “d.zip” (4 files)", inline: false }]);
  });

  it("writes nothing when the save dialog is cancelled", async () => {
    mockedSave.mockResolvedValue(null);
    await renderOpen();
    await clickSave();
    expect(mockedApi.exportDiagnosticsBundle).not.toHaveBeenCalled();
    expect(useDiagnosticsDialogStore.getState().exportOpen).toBe(true);
  });

  it("shows an inline error when the export fails", async () => {
    mockedSave.mockResolvedValue("/tmp/d.zip");
    mockedApi.exportDiagnosticsBundle.mockRejectedValue(new Error("disk full"));
    await renderOpen();
    await clickSave();
    expect(byTestId("diagnostics-export-error")?.textContent).toContain("disk full");
    // A failure line through InlineStatus, with the failure glyph (#8577).
    expect(byTestId("diagnostics-export-error")?.getAttribute("data-kind")).toBe("error");
    expect(byTestId("diagnostics-export-error")?.getAttribute("role")).toBe("alert");
    expect(
      byTestId("diagnostics-export-error")
        ?.querySelector("svg.ui-inline-status__icon")
        ?.getAttribute("class")
    ).toContain("octagon");
  });

  describe("remote agent crash reports (#3574)", () => {
    const R1 = "crash-20260926T120102Z-1.txt";
    const R2 = "crash-20260925T080000Z-2.txt";

    beforeEach(() => {
      mockedApi.listAgentCrashReports.mockResolvedValue([
        {
          agentId: "agent-a",
          supported: true,
          reports: [
            { name: R1, size: 900 },
            { name: R2, size: 800 },
          ],
        },
        { agentId: "agent-old", supported: false, reports: [] },
        { agentId: "agent-down", supported: true, reports: [], error: "timed out" },
      ]);
    });

    it("names each connected agent's reports by its name and date, file name second (#9170)", async () => {
      await renderOpen();
      for (const r of [R1, R2]) {
        const when = crashReportLabel(r, crashReportMeta(r, null));
        expect(when).not.toBe(r);
        expect(byTestId(`diagnostics-agent-report-agent-a-time-${r}`)?.textContent).toBe(
          `Build box: ${when}`
        );
        expect(byTestId("diagnostics-agent-reports")?.textContent).toContain(r);
      }
      expect(byTestId(`diagnostics-agent-report-agent-a-${R1}`)?.getAttribute("aria-checked")).toBe(
        "true"
      );
    });

    it("notes agents that are too old or unreachable instead of failing", async () => {
      await renderOpen();
      expect(byTestId("diagnostics-agent-agent-old")?.textContent).toContain(
        "cannot share crash reports"
      );
      expect(byTestId("diagnostics-agent-agent-down")?.textContent).toContain("timed out");
    });

    it("exports the included reports and leaves out excluded ones", async () => {
      mockedSave.mockResolvedValue("/tmp/d.zip");
      await renderOpen();
      await act(async () => {
        byTestId(`diagnostics-agent-report-agent-a-${R2}`)?.click();
      });
      await clickSave();
      expect(mockedApi.exportDiagnosticsBundle).toHaveBeenCalledWith(
        "/tmp/d.zip",
        [{ agentId: "agent-a", name: R1 }],
        []
      );
    });

    it("shows a report, read over the agent's connection, from its View report (#9170)", async () => {
      mockedApi.readAgentCrashReport.mockResolvedValue(
        "termihub-agent crash report\nmessage: oops"
      );
      await renderOpen();
      await act(async () => {
        byTestId(`diagnostics-agent-report-agent-a-view-${R1}`)?.click();
      });
      expect(mockedApi.readAgentCrashReport).toHaveBeenCalledWith("agent-a", R1);
      expect(byTestId("diagnostics-export-preview-text")?.textContent).toContain("message: oops");
      expect(byTestId("diagnostics-export-preview")?.textContent).toContain(
        `Build box: ${crashReportLabel(R1, crashReportMeta(R1, null))}`
      );
    });

    it("shows nothing extra when no agent is connected", async () => {
      mockedApi.listAgentCrashReports.mockResolvedValue([]);
      await renderOpen();
      expect(byTestId("diagnostics-agent-reports")).toBeNull();
      expect(byTestId("diagnostics-agent-reports-loading")).toBeNull();
    });
  });

  describe("remote agent log files (#4519)", () => {
    const L1 = "termihub-agent-stdio-4242.log";
    const L2 = "termihub-agent-registry-17.1.log";

    beforeEach(() => {
      mockedApi.listAgentLogs.mockResolvedValue([
        {
          agentId: "agent-a",
          supported: true,
          logs: [
            { name: L1, size: 1024 },
            { name: L2, size: 2048 },
          ],
        },
        { agentId: "agent-old", supported: false, logs: [] },
        { agentId: "agent-down", supported: true, logs: [], error: "timed out" },
      ]);
    });

    it("previews each connected agent's log files, included by default", async () => {
      await renderOpen();
      const section = byTestId("diagnostics-agent-logs");
      expect(section?.textContent).toContain("Build box: agent log files");
      expect(section?.textContent).toContain("2 files");
      expect(byTestId("diagnostics-agent-logs-include-agent-a")?.getAttribute("aria-checked")).toBe(
        "true"
      );
    });

    it("notes agents that are too old or unreachable instead of failing", async () => {
      await renderOpen();
      expect(byTestId("diagnostics-agent-logs-agent-old")?.textContent).toContain(
        "cannot share its log files"
      );
      expect(byTestId("diagnostics-agent-logs-agent-down")?.textContent).toContain("timed out");
    });

    it("exports every log file of included agents", async () => {
      mockedSave.mockResolvedValue("/tmp/d.zip");
      await renderOpen();
      await clickSave();
      expect(mockedApi.exportDiagnosticsBundle).toHaveBeenCalledWith(
        "/tmp/d.zip",
        [],
        [
          { agentId: "agent-a", name: L1 },
          { agentId: "agent-a", name: L2 },
        ]
      );
    });

    it("leaves out an excluded agent's log files", async () => {
      mockedSave.mockResolvedValue("/tmp/d.zip");
      await renderOpen();
      await act(async () => {
        byTestId("diagnostics-agent-logs-include-agent-a")?.click();
      });
      await clickSave();
      expect(mockedApi.exportDiagnosticsBundle).toHaveBeenCalledWith("/tmp/d.zip", [], []);
    });

    it("shows nothing extra when no agent is connected", async () => {
      mockedApi.listAgentLogs.mockResolvedValue([]);
      await renderOpen();
      expect(byTestId("diagnostics-agent-logs")).toBeNull();
      expect(byTestId("diagnostics-agent-logs-loading")).toBeNull();
    });
  });

  describe("agents that are not listed (#9170)", () => {
    const LAB = { id: "agent-lab", name: "Lab", connectionState: "disconnected" };

    it("names a saved agent that is not connected, with Connect agent", async () => {
      mockAgents = [BUILD_BOX, LAB];
      mockedApi.listAgentCrashReports.mockResolvedValue([
        { agentId: "agent-a", supported: true, reports: [] },
      ]);
      await renderOpen();
      const row = byTestId("diagnostics-agent-not-listed-agent-lab");
      expect(row?.textContent).toContain("Lab");
      expect(row?.textContent).toContain(
        "Not connected — its crash reports and logs can't be fetched"
      );
      expect(byTestId("diagnostics-agent-not-listed-agent-a")).toBeNull();
      await act(async () => {
        byTestId("diagnostics-agent-connect-agent-lab")?.click();
      });
      expect(useAgentRowRequests.getState().pending).toMatchObject({
        agentId: "agent-lab",
        kind: "connect",
      });
    });

    it("waits for a reconnecting agent and lists it once it is back", async () => {
      mockAgents = [{ ...LAB, connectionState: "reconnecting" }];
      await renderOpen();
      expect(byTestId("diagnostics-agent-not-listed-agent-lab")?.textContent).toContain(
        "listed once it is connected"
      );
      expect(byTestId("diagnostics-agent-connect-agent-lab")).toBeNull();
      expect(mockedApi.listAgentCrashReports).toHaveBeenCalledTimes(1);

      mockedApi.listAgentCrashReports.mockResolvedValue([
        {
          agentId: "agent-lab",
          supported: true,
          reports: [{ name: "crash-20260926T120102Z-1.txt", size: 9 }],
        },
      ]);
      mockAgents = [{ ...LAB, connectionState: "connected" }];
      await act(async () => {
        root.render(<DiagnosticsExportDialog />);
      });
      expect(mockedApi.listAgentCrashReports).toHaveBeenCalledTimes(2);
      expect(mockedApi.listAgentLogs).toHaveBeenCalledTimes(2);
      expect(byTestId("diagnostics-agent-not-listed-agent-lab")).toBeNull();
      expect(byTestId("diagnostics-agent-reports")?.textContent).toContain("Lab: ");
    });

    it("says why a listing failed instead of dropping the agents, and retries it", async () => {
      mockedApi.listAgentCrashReports.mockRejectedValueOnce(new Error("agent manager busy"));
      mockedApi.listAgentLogs.mockRejectedValueOnce(new Error("socket closed"));
      await renderOpen();
      expect(byTestId("diagnostics-agent-reports-error")?.textContent).toContain(
        "Couldn't list the agents' crash reports: agent manager busy"
      );
      expect(byTestId("diagnostics-agent-logs-error")?.textContent).toContain(
        "Couldn't list the agents' log files: socket closed"
      );
      mockedApi.listAgentCrashReports.mockResolvedValue([
        { agentId: "agent-a", supported: true, reports: [] },
      ]);
      await act(async () => {
        byTestId("diagnostics-agent-reports-error-retry")?.click();
      });
      expect(mockedApi.listAgentCrashReports).toHaveBeenCalledTimes(2);
      expect(byTestId("diagnostics-agent-reports-error")).toBeNull();
      expect(byTestId("diagnostics-agent-logs-error")).not.toBeNull();
    });
  });

  describe("agent names (#10170)", () => {
    it("draws every agent name in the UI font, and file names in monospace", async () => {
      mockAgents = [BUILD_BOX, { id: "agent-lab", name: "Lab", connectionState: "disconnected" }];
      mockedApi.listAgentCrashReports.mockResolvedValue([
        { agentId: "agent-old", supported: false, reports: [] },
      ]);
      mockedApi.listAgentLogs.mockResolvedValue([
        { agentId: "agent-a", supported: true, logs: [{ name: "a.log", size: 10 }] },
        { agentId: "agent-down", supported: true, logs: [], error: "timed out" },
      ]);
      await renderOpen();
      const names = Array.from(document.querySelectorAll(".diagnostics__agent-name")).map(
        (el) => el.textContent
      );
      expect(names).toEqual(
        expect.arrayContaining(["agent-old", "Build box: agent log files", "agent-down", "Lab"])
      );
      // The monospace class is for the bundle's file names only.
      const mono = Array.from(document.querySelectorAll(".diagnostics__name"));
      expect(mono.map((el) => el.closest("[data-testid]")?.getAttribute("data-testid"))).toEqual(
        ENTRIES.map((e) => `diagnostics-export-entry-${e.name}`)
      );
    });
  });

  it("suggests a dated zip file name", () => {
    expect(defaultDiagnosticsFileName(new Date("2026-09-26T12:00:00Z"))).toBe(
      "termihub-diagnostics-2026-09-26.zip"
    );
  });
});

describe("DiagnosticsExportDialog — redacted preview and Show in folder (#7020)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useDiagnosticsDialogStore.setState({
      exportOpen: false,
      viewedReport: null,
      onExportDone: null,
    });
    mockedApi.previewDiagnosticsBundle.mockResolvedValue(ENTRIES);
    mockedApi.exportDiagnosticsBundle.mockResolvedValue({
      path: "/home/visual/Downloads/termihub-diagnostics-2026-12-08.zip",
      fileCount: 4,
    });
    mockedApi.listAgentCrashReports.mockResolvedValue([]);
    mockedApi.listAgentLogs.mockResolvedValue([]);
    mockedApi.localOpenFolder.mockResolvedValue(undefined);
    mockedApi.previewDiagnosticsEntry.mockImplementation(async (name: string) =>
      name === "logs/termihub.log"
        ? "12:00:00.000 INFO  termihub::ssh connecting [user]@[host] ([ip])"
        : `contents of ${name}`
    );
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  async function clickEntry(name: string) {
    await act(async () => {
      byTestId(`diagnostics-export-entry-${name}`)!.click();
    });
  }

  it("shows the clicked entry's text exactly as the backend redacted it", async () => {
    await renderOpen();
    expect(byTestId("diagnostics-export-preview")).toBeNull();

    await clickEntry("logs/termihub.log");

    expect(mockedApi.previewDiagnosticsEntry).toHaveBeenCalledWith("logs/termihub.log");
    expect(byTestId("diagnostics-export-preview-text")!.textContent).toBe(
      "12:00:00.000 INFO  termihub::ssh connecting [user]@[host] ([ip])"
    );
    expect(
      byTestId("diagnostics-export-entry-logs/termihub.log")!.getAttribute("aria-pressed")
    ).toBe("true");
    expect(mockedApi.exportDiagnosticsBundle).not.toHaveBeenCalled();
  });

  it("switches to another entry, and closes the preview on a second click", async () => {
    await renderOpen();
    await clickEntry("logs/termihub.log");
    await clickEntry("system-info.txt");
    expect(byTestId("diagnostics-export-preview-text")!.textContent).toBe(
      "contents of system-info.txt"
    );

    await clickEntry("system-info.txt");
    expect(byTestId("diagnostics-export-preview")).toBeNull();
  });

  it("says so when an entry cannot be previewed", async () => {
    mockedApi.previewDiagnosticsEntry.mockRejectedValue("logs/termihub.log no longer exists");
    await renderOpen();
    await clickEntry("logs/termihub.log");

    expect(byTestId("diagnostics-export-preview")!.textContent).toContain("no longer exists");
    expect(byTestId("diagnostics-export-preview-text")).toBeNull();
  });

  it("is the shared saved-file toast: the path and Show in folder, no Open (#10200)", async () => {
    mockedSave.mockResolvedValue("/home/visual/Downloads/termihub-diagnostics-2026-12-08.zip");
    const success = vi.spyOn(toast, "success").mockReturnValue("toast-id");
    await renderOpen();
    await clickSave();

    expect(success).toHaveBeenCalledTimes(1);
    const options = success.mock.calls[0][1] as {
      description: string;
      action?: unknown;
      link: { label: string; onClick: () => void; testId: string };
    };
    expect(options.description).toBe("/home/visual/Downloads/termihub-diagnostics-2026-12-08.zip");
    // A zip is not for termiHub's editor: only the link to it.
    expect(options.action).toBeUndefined();
    expect(options.link.testId).toBe("diagnostics-export-saved-show");
    options.link.onClick();
    expect(mockedApi.localOpenFolder).toHaveBeenCalledWith("/home/visual/Downloads");
  });

  it("hands the result back instead of a toast when Report a problem opened it", async () => {
    mockedSave.mockResolvedValue("/home/visual/Downloads/termihub-diagnostics-2026-12-08.zip");
    const success = vi.spyOn(toast, "success").mockReturnValue("toast-id");
    const done = vi.fn();
    await act(async () => {
      root.render(<DiagnosticsExportDialog />);
    });
    await act(async () => {
      openDiagnosticsExport(done);
    });
    await clickSave();

    expect(done).toHaveBeenCalledWith({
      path: "/home/visual/Downloads/termihub-diagnostics-2026-12-08.zip",
      fileCount: 4,
    });
    expect(success).not.toHaveBeenCalled();
    expect(useDiagnosticsDialogStore.getState().exportOpen).toBe(false);
  });

  it("tells the caller nothing was saved when the dialog is closed", async () => {
    const done = vi.fn();
    await act(async () => {
      root.render(<DiagnosticsExportDialog />);
    });
    await act(async () => {
      openDiagnosticsExport(done);
    });
    await act(async () => {
      useDiagnosticsDialogStore.getState().setExportOpen(false);
    });

    expect(done).toHaveBeenCalledWith(null);
    expect(done).toHaveBeenCalledTimes(1);
  });
});
