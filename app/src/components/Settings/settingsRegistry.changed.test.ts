import { describe, expect, it } from "vitest";
import { filterSettings, getMatchingCategories, isChangedFilterQuery } from "./settingsRegistry";

describe("settings search: the changed filter (#7920)", () => {
  it("recognises 'changed' and 'modified' as whole words, any case", () => {
    expect(isChangedFilterQuery("changed")).toBe(true);
    expect(isChangedFilterQuery("  Modified ")).toBe(true);
    expect(isChangedFilterQuery("changed terminal")).toBe(true);
    expect(isChangedFilterQuery("change")).toBe(false);
    expect(isChangedFilterQuery("unchanged")).toBe(false);
    expect(isChangedFilterQuery("")).toBe(false);
  });

  it("matches nothing while every setting is at its default", () => {
    expect(filterSettings("changed", { changedIds: new Set() })).toEqual([]);
    expect(filterSettings("changed")).toEqual([]);
    expect(getMatchingCategories("modified", { changedIds: new Set() }).size).toBe(0);
  });

  it("lists exactly the changed settings", () => {
    const ids = filterSettings("changed", { changedIds: new Set(["cursorBlink", "fontSize"]) });
    expect(ids.map((s) => s.id).sort()).toEqual(["cursorBlink", "fontSize"]);
  });

  it("narrows the changed settings by the other words", () => {
    const changedIds = new Set(["cursorBlink", "fontSize"]);
    expect(filterSettings("changed cursor", { changedIds }).map((s) => s.id)).toEqual([
      "cursorBlink",
    ]);
    expect(filterSettings("font modified", { changedIds }).map((s) => s.id)).toEqual(["fontSize"]);
  });

  it("marks the categories that hold a changed setting", () => {
    const categories = getMatchingCategories("changed", {
      changedIds: new Set(["cursorBlink", "theme"]),
    });
    expect([...categories].sort()).toEqual(["appearance", "terminal"]);
  });

  it("never lists an experimental-only setting while experimental features are off", () => {
    const changedIds = new Set(["rdpTrustedCertificates"]);
    expect(filterSettings("changed", { changedIds })).toEqual([]);
  });

  it("lists the security switches and the auto-lock timeout once changed (#8402)", () => {
    const changedIds = new Set([
      "workflowLocalProcess",
      "frontendPluginsEnabled",
      "nativePluginsEnabled",
      "credentialAutoLockMinutes",
    ]);
    expect(
      filterSettings("changed", { changedIds })
        .map((s) => s.id)
        .sort()
    ).toEqual([
      "credentialAutoLockMinutes",
      "frontendPluginsEnabled",
      "nativePluginsEnabled",
      "workflowLocalProcess",
    ]);
  });
});
