import { describe, it, expect } from "vitest";
import { closeSaveBlocked, type CloseSaveBlockedInput } from "./closeSaveBlocked";

const OK: CloseSaveBlockedInput = {
  link: "up",
  linkDown: false,
  host: "build.example.com",
  readOnlyCopy: false,
  encodingReadonly: false,
};

describe("closeSaveBlocked (#9231)", () => {
  it("lets Save and close run while Save can", () => {
    expect(closeSaveBlocked(OK)).toBeUndefined();
  });

  it("names the host of a lost connection and the ways on", () => {
    expect(closeSaveBlocked({ ...OK, link: "failed", linkDown: true })).toBe(
      "The connection to build.example.com was lost. Reconnect first, or save a copy on this computer."
    );
  });

  it("says a reconnecting link saves once it is back", () => {
    expect(closeSaveBlocked({ ...OK, link: "reconnecting", linkDown: true })).toMatch(
      /^The connection to build\.example\.com is reconnecting\. Save once it is back/
    );
  });

  it("says why for a read-only file and a file that is not UTF-8", () => {
    expect(closeSaveBlocked({ ...OK, readOnlyCopy: true })).toMatch(/read-only.*Save a copy/);
    expect(closeSaveBlocked({ ...OK, encodingReadonly: true })).toMatch(/isn't UTF-8/);
  });
});
