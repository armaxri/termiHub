/**
 * Settings ▸ Session transcripts ▸ Open transcripts folder (#8816): opens the
 * default transcript folder, `sessions` beside the app log, and says in place
 * why it could not.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getLogFilePath, localOpenFolder, localStat } from "@/services/api";
import { TranscriptsFolderButton } from "./TranscriptsFolderButton";

vi.mock("@/services/api", () => ({
  getLogFilePath: vi.fn(),
  localOpenFolder: vi.fn(),
  localStat: vi.fn(),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendWarn: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function click(): Promise<void> {
  await act(async () => {
    q("settings-open-transcripts-folder")!.click();
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<TranscriptsFolderButton />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("TranscriptsFolderButton (#8816)", () => {
  it("opens the sessions folder beside the app log", async () => {
    vi.mocked(getLogFilePath).mockResolvedValue("/Users/me/Library/Logs/termiHub/termihub.log");
    vi.mocked(localOpenFolder).mockResolvedValue(undefined);
    expect(q("settings-open-transcripts-folder")!.textContent).toBe("Open transcripts folder");
    await click();
    expect(localOpenFolder).toHaveBeenCalledWith("/Users/me/Library/Logs/termiHub/sessions");
    expect(q("settings-open-transcripts-folder-status")?.textContent ?? "").toBe("");
  });

  it("says no session was logged yet when the folder does not exist", async () => {
    vi.mocked(getLogFilePath).mockResolvedValue("/logs/termihub.log");
    vi.mocked(localOpenFolder).mockRejectedValue(new Error("not a folder"));
    vi.mocked(localStat).mockRejectedValue(new Error("not found"));
    await click();
    expect(q("settings-open-transcripts-folder-status")!.textContent).toContain(
      "No session has been logged yet"
    );
  });

  it("names a real failure to open an existing folder", async () => {
    vi.mocked(getLogFilePath).mockResolvedValue("/logs/termihub.log");
    vi.mocked(localOpenFolder).mockRejectedValue(new Error("no file manager"));
    vi.mocked(localStat).mockResolvedValue({} as Awaited<ReturnType<typeof localStat>>);
    await click();
    expect(q("settings-open-transcripts-folder-status")!.textContent).toContain(
      "Couldn't open the folder: no file manager"
    );
  });

  it("shows the folder path, and promises no file choice that does not exist (#10113)", async () => {
    vi.mocked(getLogFilePath).mockResolvedValue("/Users/me/Library/Logs/termiHub/termihub.log");
    await act(async () => {
      root.render(<TranscriptsFolderButton key="remount" />);
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(q("settings-transcripts-folder-path")!.textContent).toBe(
      "/Users/me/Library/Logs/termiHub/sessions"
    );
    expect(container.textContent).not.toMatch(/choose a file/i);
  });
});
