import { describe, it, expect } from "vitest";
import { settingsDoc } from "@/test/settingsRegionTestHarness";
import { applySettingsPatch, diffSettings, patchRemovesField } from "./settingsPatch";

describe("settingsPatch (#7034)", () => {
  it("records only the changed fields, by content", () => {
    const base = settingsDoc({ theme: "dark", paletteRecents: ["a"] });
    const next = settingsDoc({ theme: "light", paletteRecents: ["a"] });
    expect(diffSettings(base, next)).toEqual({ theme: "light" });
  });

  it("re-applies the edit onto a newer document without reverting its fields", () => {
    const edit = diffSettings(settingsDoc(), settingsDoc({ experimentalFeaturesEnabled: true }));
    const newer = settingsDoc({ workflowLocalProcessEnabled: true });
    expect(applySettingsPatch(newer, edit)).toEqual(
      settingsDoc({ workflowLocalProcessEnabled: true, experimentalFeaturesEnabled: true })
    );
  });

  it("carries a removed field, which applying removes", () => {
    const patch = diffSettings(settingsDoc({ theme: "dark" }), settingsDoc());
    expect(patchRemovesField(patch)).toBe(true);
    expect("theme" in applySettingsPatch(settingsDoc({ theme: "light" }), patch)).toBe(false);
  });
});
