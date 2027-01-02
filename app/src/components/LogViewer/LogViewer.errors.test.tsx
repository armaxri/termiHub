import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { LogViewer } from "./LogViewer";
import { toast } from "@/components/ui";
import { MASKED_IDENTIFIERS_NOTE } from "@/utils/exportRedaction";

vi.mock("@/services/api", () => ({
  getLogs: vi.fn(),
  saveExportFile: vi.fn(),
  clearLogs: vi.fn(),
  redactDiagnosticText: vi.fn(),
}));

vi.mock("@/services/events", () => ({
  onLogEntry: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({
  onFrontendLog: vi.fn(() => () => {}),
  clearFrontendLogHistory: vi.fn(),
  fireAndForget: vi.fn(),
  frontendWarn: vi.fn(),
  frontendError: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: vi.fn(),
}));

import { getLogs, clearLogs, redactDiagnosticText, saveExportFile } from "@/services/api";
import { save } from "@tauri-apps/plugin-dialog";
import { frontendError, frontendWarn } from "@/utils/frontendLog";

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function renderViewer(): Promise<void> {
  await act(async () => {
    root.render(<LogViewer isVisible={true} />);
  });
  await flush();
}

async function click(testId: string): Promise<void> {
  const button = document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  expect(button).not.toBeNull();
  await act(async () => {
    button?.click();
  });
  await flush();
}

// #4333: Log Viewer actions used to swallow their failures in empty catches.
describe("LogViewer failure feedback", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    vi.mocked(getLogs).mockResolvedValue([
      {
        timestamp: "12:00:00.000",
        level: "INFO",
        target: "termihub::demo",
        message: "made-up line",
      },
    ]);
    vi.mocked(redactDiagnosticText).mockImplementation(async (text) => text);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("shows an error toast when clearing the logs fails", async () => {
    const errorSpy = vi.spyOn(toast, "error");
    vi.mocked(clearLogs).mockRejectedValue({ code: "io", message: "backend gone" });
    await renderViewer();

    await click("log-viewer-clear");
    // #7019: Clear asks first.
    await click("log-viewer-clear-confirm");

    expect(errorSpy).toHaveBeenCalledWith(
      "Couldn't clear logs",
      expect.objectContaining({ description: "backend gone" })
    );
  });

  it("shows an error toast when writing the saved log file fails", async () => {
    const errorSpy = vi.spyOn(toast, "error");
    vi.mocked(save).mockResolvedValue("/tmp/logs.txt");
    vi.mocked(saveExportFile).mockRejectedValue(new Error("disk full"));
    await renderViewer();

    await click("log-viewer-save");

    expect(errorSpy).toHaveBeenCalledWith(
      "Couldn't save logs",
      expect.objectContaining({ description: "disk full" })
    );
    // #4327: the failure also lands in the log itself.
    expect(frontendError).toHaveBeenCalledWith("log_viewer", expect.stringContaining("disk full"));
  });

  it("confirms a successful save and stays quiet on a cancelled dialog", async () => {
    const successSpy = vi.spyOn(toast, "success");
    const errorSpy = vi.spyOn(toast, "error");
    vi.mocked(save).mockResolvedValueOnce(null).mockResolvedValueOnce("/tmp/logs.txt");
    vi.mocked(saveExportFile).mockResolvedValue(undefined);
    await renderViewer();

    await click("log-viewer-save");
    expect(successSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();

    await click("log-viewer-save");
    // The shared saved-file toast names the file (#10200).
    expect(successSpy).toHaveBeenCalledWith(
      "Saved the logs “logs.txt”",
      expect.objectContaining({
        description: `/tmp/logs.txt. 1 entry. ${MASKED_IDENTIFIERS_NOTE}`,
        testId: "log-viewer-saved",
        link: expect.objectContaining({ testId: "log-viewer-saved-show" }),
      })
    );
    expect(saveExportFile).toHaveBeenCalledWith("/tmp/logs.txt", expect.any(String), {
      private: false,
      plainText: true,
    });
  });

  it("logs a warning when the buffered backend logs cannot be loaded", async () => {
    vi.mocked(getLogs).mockRejectedValue(new Error("ipc down"));
    await renderViewer();

    expect(frontendWarn).toHaveBeenCalledWith("log_viewer", expect.stringContaining("ipc down"));
  });
});
