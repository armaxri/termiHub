/**
 * The gear menu groups help under a "Help" label (#6900): Keyboard shortcuts,
 * Documentation, the installed version's release notes, the reporting tools
 * (Log viewer, Export diagnostics, Report a problem: #7020) and About, in that
 * order.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { openExternalUrl as openUrl } from "@/services/openExternalUrl";
import { useAppStore } from "@/store/appStore";
import { useReportProblemStore } from "@/components/Help/reportProblemStore";
import { useDiagnosticsDialogStore } from "@/components/Diagnostics/diagnosticsDialogStore";
import { withTooltip } from "@/test/tooltip";
import { ActivityBar } from "./ActivityBar";

vi.mock("@/components/OpenConnections/OpenConnectionsModal", () => ({
  OpenConnectionsModal: () => null,
}));
vi.mock("@/hooks/useAppInfo", () => {
  const info = {
    version: "0.3.0",
    gitHash: "abc1234",
    isDev: false,
    buildBranch: "main",
    buildCommitTime: null,
  };
  return { useAppInfo: () => info, loadAppInfo: vi.fn(() => Promise.resolve(info)) };
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
  useReportProblemStore.setState({ open: false });
  vi.mocked(openUrl).mockReset();
  vi.mocked(openUrl).mockResolvedValue(undefined);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const item = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function openSettingsMenu(): Promise<void> {
  act(() => {
    root.render(withTooltip(<ActivityBar />));
  });
  const trigger = item("activity-bar-settings")!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    );
  });
  for (let i = 0; i < 20 && !item("settings-menu-help-label"); i++) {
    await act(async () => {
      await nextFrame();
    });
  }
}

describe("gear menu Help group (#6900)", () => {
  it("lists the help entries under a Help label, in order", async () => {
    await openSettingsMenu();
    const ids = [...document.querySelectorAll<HTMLElement>("[data-testid^='settings-menu-']")].map(
      (el) => el.dataset.testid
    );
    // The window items (#7187) follow the Help group after a separator.
    const help = ids.slice(
      ids.indexOf("settings-menu-help-label"),
      ids.indexOf("settings-menu-about") + 1
    );
    expect(help).toEqual([
      "settings-menu-help-label",
      "settings-menu-command-palette",
      "settings-menu-shortcuts",
      "settings-menu-docs",
      "settings-menu-release-notes",
      "settings-menu-log-viewer",
      "settings-menu-crash-reports",
      "settings-menu-export-diagnostics",
      "settings-menu-report-problem",
      "settings-menu-about",
    ]);
    expect(item("settings-menu-help-label")?.textContent).toBe("Help");
    // Named as the palette and Settings ▸ Keyboard name them (#8743).
    expect(item("settings-menu-shortcuts")?.textContent).toContain("Show keyboard shortcuts");
    expect(item("settings-menu-release-notes")?.textContent).toContain("Release notes for v0.3.0");
  });

  it("marks Documentation and Release notes as opening the browser (#9112)", async () => {
    await openSettingsMenu();
    for (const id of ["settings-menu-docs", "settings-menu-release-notes"]) {
      expect(item(id)?.querySelector("[data-testid='external-mark']"), id).not.toBeNull();
      expect(item(id)?.textContent).toContain("(opens in browser)");
    }
    for (const id of ["settings-menu-log-viewer", "settings-menu-report-problem"]) {
      expect(item(id)?.querySelector("[data-testid='external-mark']"), id).toBeNull();
    }
  });

  it("opens the documentation in the browser", async () => {
    await openSettingsMenu();
    await act(async () => {
      item("settings-menu-docs")!.click();
    });
    expect(openUrl).toHaveBeenCalledWith(
      "https://github.com/armaxri/termiHub/blob/v0.3.0/docs/user-guide.md"
    );
  });

  it("opens the installed version's release page", async () => {
    await openSettingsMenu();
    await act(async () => {
      item("settings-menu-release-notes")!.click();
    });
    expect(openUrl).toHaveBeenCalledWith("https://github.com/armaxri/termiHub/releases/tag/v0.3.0");
  });

  it("opens the Report a problem dialog and sends nothing", async () => {
    await openSettingsMenu();
    await act(async () => {
      item("settings-menu-report-problem")!.click();
    });
    expect(useReportProblemStore.getState().open).toBe(true);
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("opens the Log viewer from the Help group (#7020)", async () => {
    const openLogViewerTab = vi.fn();
    useAppStore.setState({ openLogViewerTab });
    await openSettingsMenu();
    await act(async () => {
      item("settings-menu-log-viewer")!.click();
    });
    expect(openLogViewerTab).toHaveBeenCalledTimes(1);
  });

  it("opens this computer's crash reports from the Help group (#10198)", async () => {
    useDiagnosticsDialogStore.setState({ viewedLocalReports: false });
    await openSettingsMenu();
    expect(item("settings-menu-crash-reports")?.textContent).toContain("Crash reports…");
    await act(async () => {
      item("settings-menu-crash-reports")!.click();
    });
    expect(useDiagnosticsDialogStore.getState().viewedLocalReports).toBe(true);
  });

  it("opens Export diagnostics from the Help group (#7020)", async () => {
    useDiagnosticsDialogStore.setState({ exportOpen: false, onExportDone: null });
    await openSettingsMenu();
    await act(async () => {
      item("settings-menu-export-diagnostics")!.click();
    });
    expect(useDiagnosticsDialogStore.getState().exportOpen).toBe(true);
  });
});
