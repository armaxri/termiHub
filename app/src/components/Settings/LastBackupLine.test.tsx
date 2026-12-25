import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { formatDateTime } from "@/utils/formatters";
import { LastBackupLine, lastBackupText } from "./LastBackupLine";

const LAST = { time: "2026-12-20T09:30:00Z", fileName: "termihub-backup-2026-12-20.json" };

setupSettingsRegion();

describe("LastBackupLine (#8577)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const line = () => container.querySelector('[data-testid="backup-last"]');

  it("says 'Never backed up' before the first backup", async () => {
    await act(async () => root.render(<LastBackupLine />));
    expect(line()?.textContent).toBe("Never backed up");
  });

  it("shows the local date and the file name of the last backup", async () => {
    seedSettings({ lastBackup: LAST });
    await act(async () => root.render(<LastBackupLine />));
    expect(line()?.textContent).toBe(
      `Last backup: ${formatDateTime(LAST.time)} · termihub-backup-2026-12-20.json`
    );
  });

  it("updates when a new backup is recorded", async () => {
    await act(async () => root.render(<LastBackupLine />));
    expect(line()?.textContent).toBe("Never backed up");
    await act(async () => seedSettings({ lastBackup: LAST }));
    expect(line()?.textContent).toContain("termihub-backup-2026-12-20.json");
  });

  it("reads an unreadable time as never backed up", () => {
    expect(lastBackupText({ time: "not a time", fileName: "x.json" })).toBe("Never backed up");
    expect(lastBackupText(undefined)).toBe("Never backed up");
  });
});
