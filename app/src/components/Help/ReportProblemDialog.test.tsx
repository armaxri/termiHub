import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openExternalUrl as openUrl } from "@/services/openExternalUrl";
import { useDiagnosticsDialogStore } from "@/components/Diagnostics/diagnosticsDialogStore";
import { localOpenFolder, redactDiagnosticText } from "@/services/api";
import { withTooltip } from "@/test/tooltip";
import { ReportProblemDialog } from "./ReportProblemDialog";
import { openCrashReport, openReportProblem, useReportProblemStore } from "./reportProblemStore";

const appInfo = vi.hoisted(() => ({
  current: {
    version: "0.1.0",
    gitHash: "abc1234",
    isDev: false,
    buildBranch: "main",
    buildCommitTime: null as string | null,
  },
}));

vi.mock("@/hooks/useAppInfo", () => ({
  useAppInfo: () => appInfo.current,
  loadAppInfo: () => Promise.resolve(appInfo.current),
}));
vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  getPlatform: () => "macos",
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/services/api", () => ({
  redactDiagnosticText: vi.fn(),
  localOpenFolder: vi.fn(),
}));

/**
 * Stand-in for the backend redactor on a made-up machine: it marks its output,
 * so a test sees the text went through it.
 */
async function fakeRedact(text: string): Promise<string> {
  return `${text}\n[redacted]`;
}

const mockedOpenUrl = vi.mocked(openUrl);
const mockedWriteText = vi.mocked(writeText);
const mockedRedact = vi.mocked(redactDiagnosticText);
const mockedOpenFolder = vi.mocked(localOpenFolder);

let container: HTMLDivElement;
let root: Root;

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useReportProblemStore.setState({ open: false, savedExport: null, crash: null });
  useDiagnosticsDialogStore.setState({ exportOpen: false, onExportDone: null });
  mockedRedact.mockReset();
  mockedRedact.mockImplementation(fakeRedact);
  mockedOpenFolder.mockReset();
  mockedOpenFolder.mockResolvedValue(undefined);
  mockedOpenUrl.mockReset();
  mockedOpenUrl.mockResolvedValue(undefined);
  mockedWriteText.mockReset();
  mockedWriteText.mockResolvedValue(undefined);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function renderOpen(): Promise<void> {
  await act(async () => {
    root.render(withTooltip(<ReportProblemDialog />));
  });
  await act(async () => {
    openReportProblem();
  });
}

describe("ReportProblemDialog (#6900)", () => {
  it("is closed until something opens it", async () => {
    await act(async () => {
      root.render(withTooltip(<ReportProblemDialog />));
    });
    expect(byId("report-problem-dialog")).toBeNull();
  });

  it("shows exactly what the report includes before anything is opened", async () => {
    await renderOpen();
    const preview = byId("report-problem-preview")!;
    expect(byId("report-problem-preview-version")?.textContent).toBe("v0.1.0");
    expect(byId("report-problem-preview-build")?.textContent).toBe("abc1234");
    expect(byId("report-problem-preview-branch")?.textContent).toBe("main");
    expect(byId("report-problem-preview-os")?.textContent).toBe("macOS");
    expect(preview.textContent).toContain("Build date");
    expect(byId("report-problem-dialog")?.textContent).toContain("termiHub sends nothing");
    expect(mockedOpenUrl).not.toHaveBeenCalled();
    expect(mockedWriteText).not.toHaveBeenCalled();
  });

  it("marks Open issue form as opening the browser, with no second external glyph (#9112)", async () => {
    await renderOpen();
    const btn = byId("report-problem-open-issue")!;
    expect(btn.querySelector("[data-testid='external-mark']")).not.toBeNull();
    expect(btn.textContent).toContain("(opens in browser)");
    expect(btn.querySelector("svg.lucide-external-link")).toBeNull();
    expect(byId("report-problem-close")!.querySelector("[data-testid='external-mark']")).toBeNull();
  });

  it("lays the report out in three steps", async () => {
    await renderOpen();
    const titles = [...document.querySelectorAll(".report-problem__step-title")].map(
      (el) => el.textContent
    );
    expect(titles).toEqual([
      "1. What the report includes",
      "2. Attach diagnostics (optional)",
      "3. Open the issue form",
    ]);
  });

  it("opens the prefilled bug report form only when asked, with a redacted environment", async () => {
    await renderOpen();
    await act(async () => {
      byId("report-problem-open-issue")!.click();
    });
    expect(mockedRedact).toHaveBeenCalledTimes(1);
    expect(mockedOpenUrl).toHaveBeenCalledTimes(1);
    const url = new URL(mockedOpenUrl.mock.calls[0][0] as string);
    expect(url.pathname).toBe("/armaxri/termiHub/issues/new");
    expect(url.searchParams.get("template")).toBe("bug_report.yml");
    const environment = url.searchParams.get("environment") ?? "";
    expect(environment).toContain("- Version: v0.1.0");
    expect(environment).toContain("- Build: abc1234");
    expect(environment).toContain("- OS: macOS");
    expect(environment).toContain("[redacted]");
  });

  it("opens nothing when redaction fails", async () => {
    mockedRedact.mockRejectedValue(new Error("redactor unavailable"));
    await renderOpen();
    await act(async () => {
      byId("report-problem-open-issue")!.click();
    });
    expect(mockedOpenUrl).not.toHaveBeenCalled();
  });

  it("copies the build-info block, redacted", async () => {
    await renderOpen();
    await act(async () => {
      byId("report-problem-copy-build-info")!.click();
    });
    expect(mockedRedact).toHaveBeenCalledWith(
      "Version: v0.1.0\nBuild: abc1234\nBuild date: unknown\nBranch: main\nOS: macOS"
    );
    expect(mockedWriteText).toHaveBeenCalledWith(
      "Version: v0.1.0\nBuild: abc1234\nBuild date: unknown\nBranch: main\nOS: macOS\n[redacted]"
    );
  });

  it("copies nothing when redaction fails", async () => {
    mockedRedact.mockRejectedValue(new Error("redactor unavailable"));
    await renderOpen();
    await act(async () => {
      byId("report-problem-copy-build-info")!.click();
    });
    expect(mockedWriteText).not.toHaveBeenCalled();
  });

  it("hands over to Export diagnostics", async () => {
    await renderOpen();
    await act(async () => {
      byId("report-problem-export-diagnostics")!.click();
    });
    expect(useReportProblemStore.getState().open).toBe(false);
    expect(useDiagnosticsDialogStore.getState().exportOpen).toBe(true);
  });
});

describe("Report a problem ⇄ Export diagnostics round trip (#7020)", () => {
  const SAVED = {
    path: "/home/visual/Downloads/termihub-diagnostics-2026-12-08.zip",
    fileCount: 5,
  };

  async function exportFromReport(): Promise<void> {
    await renderOpen();
    await act(async () => {
      byId("report-problem-export-diagnostics")!.click();
    });
  }

  it("comes back to the report with the saved zip named and Show in folder", async () => {
    await exportFromReport();
    await act(async () => {
      useDiagnosticsDialogStore.getState().finishExport(SAVED);
    });

    expect(useDiagnosticsDialogStore.getState().exportOpen).toBe(false);
    expect(useReportProblemStore.getState().open).toBe(true);
    const saved = byId("report-problem-saved-export")!;
    expect(saved.textContent).toContain("termihub-diagnostics-2026-12-08.zip");
    expect(saved.textContent).toContain("5 files");
    expect(saved.textContent).not.toContain("/home/visual");
    expect(byId("report-problem-export-diagnostics")!.textContent).toBe("Export again…");

    await act(async () => {
      byId("report-problem-reveal-export")!.click();
    });
    expect(mockedOpenFolder).toHaveBeenCalledWith("/home/visual/Downloads");
  });

  it("comes back to the report without a saved zip when the export is closed", async () => {
    await exportFromReport();
    await act(async () => {
      useDiagnosticsDialogStore.getState().setExportOpen(false);
    });

    expect(useReportProblemStore.getState().open).toBe(true);
    expect(byId("report-problem-saved-export")).toBeNull();
    expect(byId("report-problem-export-diagnostics")!.textContent).toBe("Export diagnostics…");
  });

  it("starts a new report without the last one's zip", async () => {
    await exportFromReport();
    await act(async () => {
      useDiagnosticsDialogStore.getState().finishExport(SAVED);
    });
    await act(async () => {
      useReportProblemStore.getState().setOpen(false);
    });
    await act(async () => {
      openReportProblem();
    });

    expect(byId("report-problem-saved-export")).toBeNull();
  });

  it("does not return to the report after an export opened from elsewhere", async () => {
    await act(async () => {
      root.render(withTooltip(<ReportProblemDialog />));
    });
    await act(async () => {
      useDiagnosticsDialogStore.setState({ exportOpen: true, onExportDone: null });
    });
    await act(async () => {
      useDiagnosticsDialogStore.getState().finishExport(SAVED);
    });

    expect(useReportProblemStore.getState().open).toBe(false);
  });
});

describe("Report a problem from a crash screen (#9372)", () => {
  /** A crash whose message holds a secret shape the frontend pass masks. */
  function crash(): { title: string; error: Error } {
    const error = new Error("connect failed: password=hunter2");
    error.stack = "Error: connect failed\n    at Terminal (Terminal.tsx:10:5)";
    return { title: "The terminal panel crashed", error };
  }

  async function renderCrashReport(): Promise<void> {
    await act(async () => {
      root.render(withTooltip(<ReportProblemDialog />));
    });
    await act(async () => {
      openCrashReport(crash());
    });
  }

  it("shows the crash's redacted error as a line the report includes", async () => {
    await renderCrashReport();
    const text = byId("report-problem-crash-text")!.textContent ?? "";
    expect(text).toContain("The terminal panel crashed");
    expect(text).toContain("Error: connect failed");
    expect(text).toContain("at Terminal (Terminal.tsx:10:5)");
    expect(text).toContain("[redacted]");
    expect(text).not.toContain("hunter2");
  });

  it("prefills What happened? with the redacted crash", async () => {
    await renderCrashReport();
    await act(async () => {
      byId("report-problem-open-issue")!.click();
    });
    const url = new URL(mockedOpenUrl.mock.calls[0][0] as string);
    const whatHappened = url.searchParams.get("what-happened") ?? "";
    expect(whatHappened).toContain("The terminal panel crashed");
    expect(whatHappened).toContain("Error: connect failed");
    expect(whatHappened).toContain("[redacted]");
    expect(whatHappened).not.toContain("hunter2");
    expect(url.searchParams.get("environment")).toContain("- Version: v0.1.0");
  });

  it("opens nothing when the crash cannot be redacted", async () => {
    await renderCrashReport();
    mockedRedact.mockRejectedValue(new Error("redactor unavailable"));
    await act(async () => {
      byId("report-problem-open-issue")!.click();
    });
    expect(mockedOpenUrl).not.toHaveBeenCalled();
  });

  it("leaves the crash out of a report opened from elsewhere", async () => {
    await renderCrashReport();
    await act(async () => {
      useReportProblemStore.getState().setOpen(false);
    });
    await act(async () => {
      openReportProblem();
    });
    expect(byId("report-problem-crash")).toBeNull();
    await act(async () => {
      byId("report-problem-open-issue")!.click();
    });
    const url = new URL(mockedOpenUrl.mock.calls[0][0] as string);
    expect(url.searchParams.has("what-happened")).toBe(false);
  });
});

describe("Report a problem from the crash report viewer (#10197)", () => {
  const REPORT = [
    "termiHub crash report",
    "=====================",
    "version:   0.1.0",
    "commit:    abc1234def",
    "os:        linux (unix, x86_64)",
    "time:      2026-12-24T18:02:11Z",
    "location:  src/session.rs:42:9",
    "",
    "message:",
    "lost the session: password=hunter2",
    "",
    "backtrace:",
    "   0: termihub::session::run",
  ].join("\n");
  const NAME = "crash-20261224T180211Z-4242.txt";

  async function renderSavedReport(agentName?: string): Promise<void> {
    await act(async () => {
      root.render(withTooltip(<ReportProblemDialog />));
    });
    await act(async () => {
      openCrashReport({ name: NAME, text: REPORT, agentName });
    });
  }

  it("shows when, which build, where and the message, redacted", async () => {
    await renderSavedReport();
    const text = byId("report-problem-crash-text")!.textContent ?? "";
    expect(text).toMatch(/^Crash report — .*2026/);
    expect(text).toContain("Build: Version 0.1.0 · build abc1234de · linux (unix, x86_64)");
    expect(text).toContain("Location: src/session.rs:42:9");
    expect(text).toContain("Message: lost the session");
    expect(text).toContain("The full report is in the diagnostics zip (step 2).");
    expect(text).not.toContain("backtrace");
    expect(text).not.toContain("hunter2");
    expect(text).toContain("[redacted]");
  });

  it("names the agent for an agent's report", async () => {
    await renderSavedReport("Build server");
    const text = byId("report-problem-crash-text")!.textContent ?? "";
    expect(text).toMatch(/^Crash report from Build server — .*2026/);
  });

  it("prefills What happened? with the same short section", async () => {
    await renderSavedReport();
    await act(async () => {
      byId("report-problem-open-issue")!.click();
    });
    const url = new URL(mockedOpenUrl.mock.calls[0][0] as string);
    const whatHappened = url.searchParams.get("what-happened") ?? "";
    expect(whatHappened).toBe(byId("report-problem-crash-text")!.textContent);
    expect(whatHappened).toContain("Location: src/session.rs:42:9");
    expect(whatHappened).not.toContain("termihub::session::run");
  });
});
