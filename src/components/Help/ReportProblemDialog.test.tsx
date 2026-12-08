import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useDiagnosticsDialogStore } from "@/components/Diagnostics/diagnosticsDialogStore";
import { withTooltip } from "@/test/tooltip";
import { ReportProblemDialog } from "./ReportProblemDialog";
import { openReportProblem, useReportProblemStore } from "./reportProblemStore";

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

const mockedOpenUrl = vi.mocked(openUrl);
const mockedWriteText = vi.mocked(writeText);

let container: HTMLDivElement;
let root: Root;

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useReportProblemStore.setState({ open: false });
  useDiagnosticsDialogStore.setState({ exportOpen: false });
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
    expect(byId("report-problem-preview")?.textContent).toBe(
      "termiHub: termiHub v0.1.0 (abc1234)\nBuild branch: main\nOS: macOS"
    );
    expect(byId("report-problem-dialog")?.textContent).toContain("termiHub sends nothing");
    expect(mockedOpenUrl).not.toHaveBeenCalled();
    expect(mockedWriteText).not.toHaveBeenCalled();
  });

  it("opens the prefilled issue form only when asked", async () => {
    await renderOpen();
    await act(async () => {
      byId("report-problem-open-issue")!.click();
    });
    expect(mockedOpenUrl).toHaveBeenCalledTimes(1);
    const url = new URL(mockedOpenUrl.mock.calls[0][0] as string);
    expect(url.pathname).toBe("/armaxri/termiHub/issues/new");
    const body = url.searchParams.get("body") ?? "";
    expect(body).toContain("- termiHub: termiHub v0.1.0 (abc1234)");
    expect(body).toContain("- OS: macOS");
  });

  it("copies the build info", async () => {
    await renderOpen();
    await act(async () => {
      byId("report-problem-copy-build-info")!.click();
    });
    expect(mockedWriteText).toHaveBeenCalledWith("termiHub v0.1.0 (abc1234)");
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
