import { describe, expect, it } from "vitest";
import { allState } from "./AutomationImportChoiceDialog";

describe("allState (#6733)", () => {
  it("is checked while every row has the choice", () => {
    expect(allState(["skip", "skip"], "skip")).toBe(true);
  });

  it("is mixed while only some rows have it", () => {
    expect(allState(["skip", "copy", "replace"], "skip")).toBe("indeterminate");
    expect(allState(["skip", "copy", "replace"], "copy")).toBe("indeterminate");
  });

  it("is unchecked while no row has it", () => {
    expect(allState(["copy", "copy"], "replace")).toBe(false);
  });
});
