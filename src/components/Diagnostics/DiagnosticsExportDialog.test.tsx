import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { save } from "@tauri-apps/plugin-dialog";
import * as api from "@/services/api";
import { DiagnosticsExportDialog, defaultDiagnosticsFileName } from "./DiagnosticsExportDialog";
import { useDiagnosticsDialogStore } from "./diagnosticsDialogStore";
import { toast } from "@/components/ui";
import { recordToastCalls } from "@/test/inlineStatusProbe";

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    previewDiagnosticsBundle: vi.fn(),
    exportDiagnosticsBundle: vi.fn(),
    listAgentCrashReports: vi.fn(),
    listAgentLogs: vi.fn(),
  };
});

vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
  (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
);

vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({
    remoteAgents: [{ id: "agent-a", name: "Build box" }],
  }),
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
    useDiagnosticsDialogStore.setState({ exportOpen: false, viewedReport: null });
    mockedApi.previewDiagnosticsBundle.mockResolvedValue(ENTRIES);
    mockedApi.exportDiagnosticsBundle.mockResolvedValue({ path: "/tmp/d.zip", fileCount: 4 });
    mockedApi.listAgentCrashReports.mockResolvedValue([]);
    mockedApi.listAgentLogs.mockResolvedValue([]);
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
    expect(calls).toEqual([{ message: "Diagnostics saved (4 files)", inline: false }]);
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

    it("previews each connected agent's reports under its name", async () => {
      await renderOpen();
      const section = byTestId("diagnostics-agent-reports");
      expect(section?.textContent).toContain(`Build box: ${R1}`);
      expect(section?.textContent).toContain(`Build box: ${R2}`);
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

  it("suggests a dated zip file name", () => {
    expect(defaultDiagnosticsFileName(new Date("2026-09-26T12:00:00Z"))).toBe(
      "termihub-diagnostics-2026-09-26.zip"
    );
  });
});
