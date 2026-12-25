import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import * as api from "@/services/api";
import { useReportProblemStore } from "@/components/Help/reportProblemStore";
import { CrashReportViewer } from "./CrashReportViewer";
import { useDiagnosticsDialogStore } from "./diagnosticsDialogStore";

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    readCrashReport: vi.fn(),
    readAgentCrashReport: vi.fn(),
    redactDiagnosticText: vi.fn(),
  };
});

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
    });
    mockedApi.readCrashReport.mockResolvedValue("termiHub crash report\nmessage: boom");
    mockedApi.readAgentCrashReport.mockResolvedValue("termihub-agent crash report\nmessage: oops");
    // A made-up backend redactor that masks this made-up host name.
    mockedApi.redactDiagnosticText.mockImplementation(async (text: string) =>
      text.split("build-01.example.com").join("[host]")
    );
    mockedWriteText.mockReset();
    mockedWriteText.mockResolvedValue(undefined);
    useReportProblemStore.setState({ open: false, savedExport: null });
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
  });
});
