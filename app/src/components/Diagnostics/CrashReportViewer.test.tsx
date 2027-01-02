import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import * as api from "@/services/api";
import { useReportProblemStore } from "@/components/Help/reportProblemStore";
import { CrashReportViewer } from "./CrashReportViewer";
import {
  openAgentCrashReports,
  openLocalCrashReports,
  useDiagnosticsDialogStore,
} from "./diagnosticsDialogStore";
import { crashReportLabel, crashReportMeta } from "@/utils/crashReportName";

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    readCrashReport: vi.fn(),
    readAgentCrashReport: vi.fn(),
    listAgentCrashReports: vi.fn(),
    listCrashReports: vi.fn(),
    redactDiagnosticText: vi.fn(),
  };
});

vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({
    remoteAgents: [{ id: "agent-a", name: "Build box", connectionState: "connected" }],
  }),
}));

const mockedApi = vi.mocked(api);
const mockedWriteText = vi.mocked(writeText);

let container: HTMLDivElement;
let root: Root;

function byTestId(id: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${id}"]`);
}

describe("CrashReportViewer", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useDiagnosticsDialogStore.setState({
      exportOpen: false,
      viewedReport: null,
      viewedAgentReport: null,
      viewedAgentReportsOf: null,
      viewedLocalReports: false,
    });
    mockedApi.readCrashReport.mockResolvedValue("termiHub crash report\nmessage: boom");
    mockedApi.readAgentCrashReport.mockResolvedValue("termihub-agent crash report\nmessage: oops");
    // A made-up backend redactor that masks this made-up host name.
    mockedApi.redactDiagnosticText.mockImplementation(async (text: string) =>
      text.split("build-01.example.com").join("[host]")
    );
    mockedWriteText.mockReset();
    mockedWriteText.mockResolvedValue(undefined);
    useReportProblemStore.setState({ open: false, savedExport: null, crash: null });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("shows the selected report's text", async () => {
    await act(async () => {
      root.render(<CrashReportViewer />);
    });
    await act(async () => {
      useDiagnosticsDialogStore.getState().setViewedReport("crash-1.txt");
    });
    expect(mockedApi.readCrashReport).toHaveBeenCalledWith("crash-1.txt");
    expect(byTestId("crash-report-viewer-text")?.textContent).toContain("message: boom");
  });

  it("titles the report with its date and names the build above the text (#8573)", async () => {
    mockedApi.readCrashReport.mockResolvedValue(
      "termiHub crash report\nversion:   0.1.0\ncommit:    abc1234\nos:        linux (unix, x86_64)\ntime:      2026-12-24T18:02:11Z\n\nmessage:\nboom"
    );
    await act(async () => {
      root.render(<CrashReportViewer />);
    });
    await act(async () => {
      useDiagnosticsDialogStore.getState().setViewedReport("crash-20261224T180211Z-1.txt");
    });
    const viewer = byTestId("crash-report-viewer");
    expect(viewer?.textContent).toMatch(/Crash report — .*2026/);
    expect(byTestId("crash-report-viewer-build")?.textContent).toBe(
      "Version 0.1.0 · build abc1234 · linux (unix, x86_64)"
    );
  });

  it("draws Report a problem and Export diagnostics with their meaning glyphs (#8573)", async () => {
    await act(async () => {
      root.render(<CrashReportViewer />);
    });
    await act(async () => {
      useDiagnosticsDialogStore.getState().setViewedReport("crash-1.txt");
    });
    expect(byTestId("crash-report-viewer-report")?.querySelector("svg.lucide-bug")).not.toBeNull();
    expect(
      byTestId("crash-report-viewer-export")?.querySelector("svg.lucide-file-archive")
    ).not.toBeNull();
  });

  it("hands off to the export dialog", async () => {
    await act(async () => {
      root.render(<CrashReportViewer />);
    });
    await act(async () => {
      useDiagnosticsDialogStore.getState().setViewedReport("crash-1.txt");
    });
    await act(async () => {
      byTestId("crash-report-viewer-export")?.click();
    });
    const state = useDiagnosticsDialogStore.getState();
    expect(state.viewedReport).toBeNull();
    expect(state.exportOpen).toBe(true);
  });

  it("reads a remote agent's report over the agent connection (#3593)", async () => {
    await act(async () => {
      root.render(<CrashReportViewer />);
    });
    await act(async () => {
      useDiagnosticsDialogStore
        .getState()
        .setViewedAgentReport({ agentId: "agent-a", name: "crash-2.txt" });
    });
    expect(mockedApi.readAgentCrashReport).toHaveBeenCalledWith("agent-a", "crash-2.txt");
    expect(mockedApi.readCrashReport).not.toHaveBeenCalled();
    expect(byTestId("crash-report-viewer-text")?.textContent).toContain("message: oops");
  });

  it("names the agent in the title of an agent's report, opened from its notice (#10171)", async () => {
    await act(async () => {
      root.render(<CrashReportViewer />);
    });
    await act(async () => {
      useDiagnosticsDialogStore
        .getState()
        .setViewedAgentReport({ agentId: "agent-a", name: "crash-20261224T180211Z-1.txt" });
    });
    const title = document.querySelector(".ui-modal__title")?.textContent ?? "";
    const when = crashReportLabel(
      "crash-20261224T180211Z-1.txt",
      crashReportMeta("crash-20261224T180211Z-1.txt", null)
    );
    expect(title).toBe(`Crash report — Build box — ${when}`);
  });

  it("leaves a local report's title without an agent (#10171)", async () => {
    await act(async () => {
      root.render(<CrashReportViewer />);
    });
    await act(async () => {
      useDiagnosticsDialogStore.getState().setViewedReport("crash-20261224T180211Z-1.txt");
    });
    const title = document.querySelector(".ui-modal__title")?.textContent ?? "";
    expect(title).not.toContain("Build box");
    expect(title).toMatch(/^Crash report — .*2026/);
  });

  it("shows why an agent report could not be read", async () => {
    mockedApi.readAgentCrashReport.mockRejectedValue("agent is not connected");
    await act(async () => {
      root.render(<CrashReportViewer />);
    });
    await act(async () => {
      useDiagnosticsDialogStore
        .getState()
        .setViewedAgentReport({ agentId: "agent-a", name: "crash-2.txt" });
    });
    const line = byTestId("crash-report-viewer-error");
    expect(line?.getAttribute("role")).toBe("alert");
    expect(line?.getAttribute("data-kind")).toBe("error");
    expect(line?.textContent).toContain("agent is not connected");
    // The failure glyph, so the failure does not differ by colour alone (#8629).
    expect(line?.querySelector(".ui-inline-status__icon")).not.toBeNull();
  });

  describe("an agent's crash reports (#9170)", () => {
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
      ]);
    });

    async function openList() {
      await act(async () => {
        root.render(<CrashReportViewer />);
      });
      await act(async () => {
        openAgentCrashReports("agent-a");
      });
    }

    it("lists the agent's reports by date, file name second, each with View report", async () => {
      await openList();
      expect(byTestId("crash-report-viewer")?.textContent).toContain("Crash reports — Build box");
      expect(byTestId("agent-crash-reports-summary")?.textContent).toContain("2 crash reports");
      for (const r of [R1, R2]) {
        const when = crashReportLabel(r, crashReportMeta(r, null));
        expect(when).not.toBe(r);
        expect(byTestId(`agent-crash-report-time-${r}`)?.textContent).toBe(when);
        expect(byTestId(`agent-crash-report-view-${r}`)?.textContent).toBe("View report");
      }
      expect(byTestId("agent-crash-reports")?.textContent).toContain(R1);
    });

    it("views a report from the list and goes back to the list on Close", async () => {
      await openList();
      await act(async () => {
        byTestId(`agent-crash-report-view-${R2}`)?.click();
      });
      expect(mockedApi.readAgentCrashReport).toHaveBeenCalledWith("agent-a", R2);
      expect(byTestId("crash-report-viewer-text")?.textContent).toContain("message: oops");
      expect(document.querySelector(".ui-modal__title")?.textContent).toContain(
        "Crash report — Build box — "
      );
      await act(async () => {
        byTestId("crash-report-viewer-close")?.click();
      });
      expect(byTestId("agent-crash-reports")).not.toBeNull();
      await act(async () => {
        byTestId("crash-report-viewer-close")?.click();
      });
      expect(byTestId("crash-report-viewer")).toBeNull();
    });

    it("says when the agent is not connected", async () => {
      mockedApi.listAgentCrashReports.mockResolvedValue([]);
      await openList();
      expect(byTestId("agent-crash-reports-summary")?.textContent).toContain(
        "Build box is not connected"
      );
    });

    it("says why the listing failed, and retries it", async () => {
      mockedApi.listAgentCrashReports.mockRejectedValueOnce(new Error("timed out"));
      await openList();
      expect(byTestId("agent-crash-reports-error")?.textContent).toContain(
        "Couldn't list the crash reports on Build box: timed out"
      );
      await act(async () => {
        byTestId("agent-crash-reports-retry")?.click();
      });
      expect(byTestId(`agent-crash-report-view-${R1}`)).not.toBeNull();
    });
  });

  describe("this computer's crash reports (#10198)", () => {
    // Seven reports: more than Settings shows, all listed here.
    const LOCAL = Array.from(
      { length: 7 },
      (_, i) => `crash-202612${String(20 - i).padStart(2, "0")}T080000Z-${i + 1}.txt`
    );

    beforeEach(() => {
      mockedApi.listCrashReports.mockResolvedValue(LOCAL.map((name) => ({ name, size: 1024 })));
    });

    async function openList() {
      await act(async () => {
        root.render(<CrashReportViewer />);
      });
      await act(async () => {
        openLocalCrashReports();
      });
    }

    it("lists every report on this computer, in the agent list's rows", async () => {
      await openList();
      expect(document.querySelector(".ui-modal__title")?.textContent).toBe(
        "Crash reports — This computer"
      );
      expect(byTestId("local-crash-reports-summary")?.textContent).toBe(
        "7 crash reports on this computer. Nothing was sent anywhere."
      );
      for (const r of LOCAL) {
        expect(byTestId(`local-crash-report-view-${r}`)?.textContent, r).toBe("View report");
      }
      // The same rows as an agent's list and Settings (#9170).
      expect(document.querySelectorAll(".crash-reports__row")).toHaveLength(7);
      expect(byTestId("crash-report-viewer-copy")).toBeNull();
    });

    it("views a report from the list and goes back to the list on Close", async () => {
      await openList();
      await act(async () => {
        byTestId(`local-crash-report-view-${LOCAL[6]}`)?.click();
      });
      expect(mockedApi.readCrashReport).toHaveBeenCalledWith(LOCAL[6]);
      expect(byTestId("crash-report-viewer-text")?.textContent).toContain("message: boom");
      await act(async () => {
        byTestId("crash-report-viewer-close")?.click();
      });
      expect(byTestId("local-crash-reports")).not.toBeNull();
      await act(async () => {
        byTestId("crash-report-viewer-close")?.click();
      });
      expect(byTestId("crash-report-viewer")).toBeNull();
      expect(useDiagnosticsDialogStore.getState().viewedLocalReports).toBe(false);
    });

    it("says so when termiHub has not crashed", async () => {
      mockedApi.listCrashReports.mockResolvedValue([]);
      await openList();
      expect(byTestId("local-crash-reports-summary")?.textContent).toBe(
        "No crash reports. termiHub has not crashed on this computer."
      );
    });

    it("says why the listing failed, and retries it", async () => {
      mockedApi.listCrashReports.mockRejectedValueOnce(new Error("no log directory"));
      await openList();
      expect(byTestId("local-crash-reports-error")?.textContent).toContain(
        "Couldn't list the crash reports on this computer: no log directory"
      );
      await act(async () => {
        byTestId("local-crash-reports-retry")?.click();
      });
      expect(byTestId(`local-crash-report-view-${LOCAL[0]}`)).not.toBeNull();
    });

    it("leaves the local list behind when an agent's list opens", async () => {
      mockedApi.listAgentCrashReports.mockResolvedValue([]);
      await openList();
      await act(async () => {
        openAgentCrashReports("agent-a");
      });
      expect(useDiagnosticsDialogStore.getState().viewedLocalReports).toBe(false);
      expect(document.querySelector(".ui-modal__title")?.textContent).toBe(
        "Crash reports — Build box"
      );
    });
  });

  describe("Copy and Report a problem (#7020)", () => {
    async function view(text: string) {
      mockedApi.readCrashReport.mockResolvedValue(text);
      await act(async () => {
        root.render(<CrashReportViewer />);
      });
      await act(async () => {
        useDiagnosticsDialogStore.getState().setViewedReport("crash-1.txt");
      });
    }

    it("copies the report through the shared export redaction", async () => {
      await view("termiHub crash report\nmessage: lost build-01.example.com");
      await act(async () => {
        byTestId("crash-report-viewer-copy")!.click();
      });
      expect(mockedApi.redactDiagnosticText).toHaveBeenCalledTimes(1);
      expect(mockedWriteText).toHaveBeenCalledWith("termiHub crash report\nmessage: lost [host]");
    });

    it("copies nothing when redaction fails", async () => {
      mockedApi.redactDiagnosticText.mockRejectedValue(new Error("redactor unavailable"));
      await view("termiHub crash report\nmessage: boom");
      await act(async () => {
        byTestId("crash-report-viewer-copy")!.click();
      });
      expect(mockedWriteText).not.toHaveBeenCalled();
    });

    it("goes on to Report a problem", async () => {
      await view("termiHub crash report\nmessage: boom");
      await act(async () => {
        byTestId("crash-report-viewer-report")!.click();
      });
      expect(useDiagnosticsDialogStore.getState().viewedReport).toBeNull();
      expect(useReportProblemStore.getState().open).toBe(true);
    });

    it("passes the shown report into the report (#10197)", async () => {
      await view("termiHub crash report\nmessage: boom");
      await act(async () => {
        byTestId("crash-report-viewer-report")!.click();
      });
      expect(useReportProblemStore.getState().crash).toEqual({
        name: "crash-1.txt",
        text: "termiHub crash report\nmessage: boom",
        agentName: null,
      });
    });

    it("names the agent of an agent's report it passes on (#10197)", async () => {
      await act(async () => {
        root.render(<CrashReportViewer />);
      });
      await act(async () => {
        useDiagnosticsDialogStore
          .getState()
          .setViewedAgentReport({ agentId: "agent-a", name: "crash-2.txt" });
      });
      await act(async () => {
        byTestId("crash-report-viewer-report")!.click();
      });
      expect(useReportProblemStore.getState().crash).toEqual({
        name: "crash-2.txt",
        text: "termihub-agent crash report\nmessage: oops",
        agentName: "Build box",
      });
    });
  });
});
