import { describe, expect, it } from "vitest";
import { allChoice } from "./AutomationImportChoiceDialog";

describe("allChoice (#7041)", () => {
  it("is the choice every row has", () => {
    expect(allChoice(["skip", "skip"])).toBe("skip");
    expect(allChoice(["replace", "replace", "replace"])).toBe("replace");
  });

  it("is null (Mixed) while the rows differ", () => {
    expect(allChoice(["skip", "copy", "replace"])).toBeNull();
    expect(allChoice(["copy", "replace"])).toBeNull();
  });

  it("is null without rows", () => {
    expect(allChoice([])).toBeNull();
  });
});
