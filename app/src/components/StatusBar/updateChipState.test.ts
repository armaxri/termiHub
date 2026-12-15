import { describe, it, expect } from "vitest";
import type { UpdateInfo } from "@/types/connection";
import type { AppUpdateInstallState } from "@/store/slices/updateCheckerSlice";
import { updateChipState } from "./updateChipState";

const UPDATE: UpdateInfo = {
  available: true,
  latestVersion: "1.2.0",
  releaseUrl: "https://example.invalid/r",
  releaseNotes: "",
  isSecurity: false,
  channel: "stable",
  outcome: "updateAvailable",
  installMethod: "inApp",
};

const idle: AppUpdateInstallState = { phase: "idle", version: null, downloaded: 0, total: null };
const phase = (
  p: AppUpdateInstallState["phase"],
  downloaded = 0,
  total: number | null = null
): AppUpdateInstallState => ({ phase: p, version: "1.2.0", downloaded, total });

describe("updateChipState (#6899)", () => {
  it("offers the update with an amber dot and shows the popup", () => {
    expect(updateChipState(UPDATE, idle, undefined)).toEqual({
      kind: "available",
      label: "Update v1.2.0",
      title: "termiHub v1.2.0 is available — click to view",
      dot: "notice",
      action: "showPopup",
    });
  });

  it("keeps a security update red, even when skipped", () => {
    const chip = updateChipState({ ...UPDATE, isSecurity: true }, idle, "1.2.0");
    expect(chip.kind).toBe("available");
    expect(chip.dot).toBe("error");
  });

  it("shows a skipped version neutral and opens Settings ▸ Updates", () => {
    expect(updateChipState(UPDATE, idle, "1.2.0")).toEqual({
      kind: "skipped",
      label: "Skipped v1.2.0",
      title: "v1.2.0 skipped — click to review",
      dot: null,
      action: "openSettings",
    });
  });

  it("does not treat an older skipped version as this one", () => {
    expect(updateChipState(UPDATE, idle, "1.1.0").kind).toBe("available");
  });

  it("shows the download progress", () => {
    const chip = updateChipState(UPDATE, phase("downloading", 42, 100), undefined);
    expect(chip.kind).toBe("downloading");
    expect(chip.label).toBe("Downloading 42%");
    expect(chip.action).toBe("showPopup");
    expect(updateChipState(UPDATE, phase("downloading"), undefined).label).toBe("Downloading…");
  });

  it("says only a restart is left once downloaded, and opens the popup on click", () => {
    const chip = updateChipState(UPDATE, phase("ready", 100, 100), undefined);
    expect(chip.kind).toBe("ready");
    expect(chip.label).toBe("Restart to update");
    // Never a direct restart: that closes sessions on a single click.
    expect(chip.action).toBe("showPopup");
    expect(chip.title).toBe(
      "termiHub v1.2.0 is downloaded and verified — click to review and restart"
    );
    expect(updateChipState(UPDATE, phase("restarting"), undefined).label).toBe("Restarting…");
  });

  it("opens Settings ▸ Updates for a skipped version's download or restart", () => {
    // The popup stays hidden for a skipped version.
    expect(updateChipState(UPDATE, phase("ready", 1, 1), "1.2.0")).toMatchObject({
      kind: "ready",
      action: "openSettings",
    });
    expect(updateChipState(UPDATE, phase("downloading"), "1.2.0").action).toBe("openSettings");
  });
});
