import { describe, it, expect } from "vitest";
import { offersVscodeRows } from "./sessionFileCapabilities";

describe("offersVscodeRows (#9647)", () => {
  it("offers the rows on this computer once VS Code is installed", () => {
    expect(offersVscodeRows(true, true, false)).toBe(true);
  });

  it("offers the rows for a remote entry only on an SFTP-backed session", () => {
    expect(offersVscodeRows(true, false, true)).toBe(true);
    expect(offersVscodeRows(true, false, false)).toBe(false);
  });

  it("offers nothing while VS Code is not installed", () => {
    expect(offersVscodeRows(false, true, true)).toBe(false);
    expect(offersVscodeRows(false, false, true)).toBe(false);
  });
});
