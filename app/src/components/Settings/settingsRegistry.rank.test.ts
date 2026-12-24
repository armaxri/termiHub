import { describe, it, expect } from "vitest";
import { filterSettings, rankMatchingCategories, settingMatchScore } from "./settingsRegistry";

/**
 * Search ranks its results by match quality, not navigation order (#8404):
 * the page the query names best comes first.
 */
describe("rankMatchingCategories (#8404)", () => {
  it("opens 'advanced' on the Advanced group, not on the plugin gates", () => {
    const ranked = rankMatchingCategories("advanced");
    expect(ranked.slice(0, 2)).toEqual(["x-server", "portable"]);
    expect(ranked).toContain("plugins");
  });

  it("opens 'reset' on Reset all settings, before the shortcut table", () => {
    const ranked = rankMatchingCategories("reset");
    expect(ranked[0]).toBe("backup");
    expect(ranked.indexOf("backup")).toBeLessThan(ranked.indexOf("keyboard"));
  });

  it("opens 'host key' on Trusted hosts, and the backup itself does not match", () => {
    expect(rankMatchingCategories("host key")[0]).toBe("trusted-hosts");
    const ids = filterSettings("host key").map((s) => s.id);
    expect(ids).toContain("storedDataSshHostKeys");
    expect(ids).not.toContain("backupRestore");
  });

  it.each(["about", "license", "third-party"])("finds About termiHub by '%s'", (query) => {
    expect(filterSettings(query).map((s) => s.id)).toContain("aboutTermihub");
    expect(rankMatchingCategories(query)[0]).toBe("updates");
  });

  it("keeps navigation order between equally good matches", () => {
    // An empty query matches everything equally: the nav order stands.
    expect(rankMatchingCategories("").slice(0, 3)).toEqual([
      "general",
      "appearance",
      "accessibility",
    ]);
  });

  it("scores an exact name over a label word over a keyword over the description", () => {
    const entry = {
      id: "e",
      label: "Reset all",
      description: "mentions frobnicate",
      category: "backup" as const,
      keywords: ["wipe"],
    };
    const exact = settingMatchScore(entry, ["reset", "all"]);
    const labelWord = settingMatchScore(entry, ["reset"]);
    const keyword = settingMatchScore(entry, ["wip"]);
    const description = settingMatchScore(entry, ["frobnicate"]);
    expect(exact).toBeGreaterThan(labelWord);
    expect(labelWord).toBeGreaterThan(keyword);
    expect(keyword).toBeGreaterThan(description);
    expect(description).toBeGreaterThan(0);
    expect(settingMatchScore(entry, ["nowhere"])).toBe(0);
  });
});
