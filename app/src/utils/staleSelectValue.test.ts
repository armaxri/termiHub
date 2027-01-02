import { describe, it, expect } from "vitest";
import {
  isStaleSelectValue,
  staleSelectGoneMessage,
  staleSelectLabel,
  staleSelectMessage,
} from "./staleSelectValue";

const OPTIONS = [{ value: "zsh" }, { value: "bash" }];

describe("staleSelectValue (#6991)", () => {
  it("is stale only for a non-empty string missing from the options", () => {
    expect(isStaleSelectValue("fish", OPTIONS)).toBe(true);
    expect(isStaleSelectValue("zsh", OPTIONS)).toBe(false);
    expect(isStaleSelectValue("", OPTIONS)).toBe(false);
    expect(isStaleSelectValue(undefined, OPTIONS)).toBe(false);
    expect(isStaleSelectValue(null, OPTIONS)).toBe(false);
    expect(isStaleSelectValue(42, OPTIONS)).toBe(false);
    expect(isStaleSelectValue("Ubuntu", [])).toBe(true);
  });

  it("labels and explains the saved value", () => {
    expect(staleSelectLabel("fish")).toBe("fish (not found)");
    expect(staleSelectMessage("fish")).toBe(
      "“fish” is not available on this computer any more. Choose another."
    );
  });

  it("says a value is gone without 'Choose another' where nothing else is listed (#10268)", () => {
    expect(staleSelectGoneMessage("Ubuntu")).toBe(
      "“Ubuntu” is not available on this computer any more."
    );
  });
});
