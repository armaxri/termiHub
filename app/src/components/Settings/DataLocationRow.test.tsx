/**
 * Settings ▸ Stored data ▸ "Where termiHub keeps your data" (#7140): the row
 * shows the folder the backend reports, copies it, opens it in the OS file
 * manager, lists the config files there, and says so in place when a step
 * fails. The backend and the clipboard are mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const api = vi.hoisted(() => ({
  getConfigDir: vi.fn(),
  listConfigFiles: vi.fn(),
  localOpenFolder: vi.fn(),
}));
vi.mock("@/services/api", () => api);

const clipboard = vi.hoisted(() => ({ writeText: vi.fn() }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => clipboard);
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendWarn: vi.fn() }));
vi.mock("@/utils/platform", () => ({ fileManagerActionLabel: () => "Reveal in Finder" }));

import { DataLocationRow } from "./DataLocationRow";

const DIR = "/Users/me/Library/Application Support/com.termihub.app";

let container: HTMLDivElement;
let root: Root;

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function render(): Promise<void> {
  await act(async () => {
    root.render(<DataLocationRow />);
  });
  await flush();
}

async function click(testId: string): Promise<void> {
  await act(async () => {
    (q(testId) as HTMLButtonElement).click();
  });
  await flush();
}

describe("DataLocationRow (#7140)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getConfigDir.mockResolvedValue(DIR);
    api.listConfigFiles.mockResolvedValue([
      { name: "connections.json", label: "Connections", present: true },
      { name: "settings.json", label: "Settings", present: true },
      { name: "credentials.enc", label: "Saved passwords (encrypted)", present: false },
    ]);
    api.localOpenFolder.mockResolvedValue(undefined);
    clipboard.writeText.mockResolvedValue(undefined);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows the folder the backend reports and the files in it", async () => {
    await render();
    expect(q("stored-data-location-path")?.textContent).toBe(DIR);
    expect(api.listConfigFiles).toHaveBeenCalledWith(DIR);
    const files = q("stored-data-location-files")?.textContent ?? "";
    expect(files).toContain("connections.json");
    expect(files).toContain("present");
    expect(files).toContain("Not created yet: Saved passwords (encrypted)");
  });

  it("leads each file with what it holds, the filename muted beside it (#8405)", async () => {
    await render();
    const list = q("stored-data-location-files")!;
    const labels = [...list.querySelectorAll(".portable-mode__file-label")].map(
      (l) => l.textContent
    );
    expect(labels).toEqual(["Connections", "Settings"]);
    const names = [...list.querySelectorAll(".portable-mode__file-name")].map((n) => n.textContent);
    expect(names).toEqual(["connections.json", "settings.json"]);
  });

  it("names every kind of data the backend lists, also those not created yet (#9837)", async () => {
    await render();
    expect(q("stored-data-location-files-absent")?.textContent).toBe(
      "Not created yet: Saved passwords (encrypted)"
    );
    expect(q("stored-data-location-hint")?.textContent).toContain("installed plugins");
  });

  it("copies the path and says so in place", async () => {
    await render();
    await click("stored-data-location-copy");
    expect(clipboard.writeText).toHaveBeenCalledWith(DIR);
    expect(q("stored-data-location-status")?.textContent).toContain("Path copied");
  });

  it("opens the folder in the file manager with the platform's wording", async () => {
    await render();
    expect(q("stored-data-location-reveal")?.textContent).toBe("Reveal in Finder");
    await click("stored-data-location-reveal");
    expect(api.localOpenFolder).toHaveBeenCalledWith(DIR);
    expect(q("stored-data-location-status")?.textContent).toBe("");
  });

  it("reports a failed open in place", async () => {
    api.localOpenFolder.mockRejectedValue(new Error("not found"));
    await render();
    await click("stored-data-location-reveal");
    expect(q("stored-data-location-status")?.textContent).toContain("Couldn't open the folder");
  });

  it("says why when the folder cannot be found, and disables the actions", async () => {
    api.getConfigDir.mockRejectedValue(new Error("no home directory"));
    await render();
    expect(q("stored-data-location-path")?.textContent).toContain(
      "Couldn't find the data folder: no home directory"
    );
    expect((q("stored-data-location-copy") as HTMLButtonElement).disabled).toBe(true);
    expect((q("stored-data-location-reveal") as HTMLButtonElement).disabled).toBe(true);
  });

  it("still shows the path when listing the files fails", async () => {
    api.listConfigFiles.mockRejectedValue(new Error("permission denied"));
    await render();
    expect(q("stored-data-location-path")?.textContent).toBe(DIR);
    expect(q("stored-data-location-files")).toBeNull();
  });
});
