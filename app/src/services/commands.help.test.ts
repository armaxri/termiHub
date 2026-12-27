/**
 * The palette reaches the gear menu's Help group (#6900): Documentation, the
 * installed version's release notes and Report a problem.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { openExternalUrl as openUrl } from "@/services/openExternalUrl";

vi.mock("@/hooks/useAppInfo", () => ({
  useAppInfo: () => null,
  loadAppInfo: () =>
    Promise.resolve({
      version: "0.4.1",
      gitHash: "abc1234",
      isDev: false,
      buildBranch: "main",
      buildCommitTime: null,
    }),
}));

import { buildCommands } from "./commands";
import { clearOverrides } from "./keybindings";
import { useAppStore } from "@/store/appStore";
import { flushAsync } from "@/test/flushAsync";
import { useReportProblemStore } from "@/components/Help/reportProblemStore";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";

setupSettingsRegion();

const byId = (id: string) => buildCommands().find((c) => c.id === id);

describe("the palette reaches the Help group (#6900)", () => {
  beforeEach(() => {
    clearOverrides();
    useAppStore.setState({ ...useAppStore.getInitialState() });
    useReportProblemStore.setState({ open: false });
    seedSettings({ showRecentSessions: undefined });
    vi.mocked(openUrl).mockReset();
    vi.mocked(openUrl).mockResolvedValue(undefined);
  });

  it("offers Documentation, Release notes and Report a problem", () => {
    expect(byId("documentation")?.label).toBe("Documentation");
    expect(byId("release-notes")?.label).toBe("Release notes for this version");
    expect(byId("report-problem")?.label).toBe("Report a problem…");
  });

  it("opens the documentation", async () => {
    byId("documentation")!.run();
    await flushAsync();
    expect(openUrl).toHaveBeenCalledWith(
      "https://github.com/armaxri/termiHub/blob/v0.4.1/docs/user-guide.md"
    );
  });

  it("opens the installed version's release page", async () => {
    byId("release-notes")!.run();
    await flushAsync();
    expect(openUrl).toHaveBeenCalledWith("https://github.com/armaxri/termiHub/releases/tag/v0.4.1");
  });

  it("opens the Report a problem dialog without opening anything else", () => {
    byId("report-problem")!.run();
    expect(useReportProblemStore.getState().open).toBe(true);
    expect(openUrl).not.toHaveBeenCalled();
  });
});
