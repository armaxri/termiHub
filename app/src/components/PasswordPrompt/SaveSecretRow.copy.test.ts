import { describe, expect, it } from "vitest";
import { saveSecretCopy } from "./SaveSecretRow";

// One source for the Save box's words (#10245): the connect prompt and the
// terminal re-entry overlay both read them from here.
describe("saveSecretCopy", () => {
  it.each([
    ["password", false, "Save password", "Saved once the connection succeeds."],
    ["passphrase", false, "Save passphrase", "Saved once the connection succeeds."],
    ["password", true, "Replace saved password", "Replaced once this password connects."],
    ["passphrase", true, "Replace saved passphrase", "Replaced once this passphrase connects."],
  ] as const)("a %s box (replacing: %s) reads %s", (noun, replacing, label, hint) => {
    expect(saveSecretCopy(noun, replacing)).toEqual({ label, hint });
  });

  it("never says the saved secret is kept", () => {
    for (const noun of ["password", "passphrase"] as const) {
      expect(saveSecretCopy(noun, true).hint).not.toMatch(/kept/i);
    }
  });
});
