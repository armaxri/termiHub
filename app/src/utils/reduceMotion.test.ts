import { describe, it, expect, afterEach } from "vitest";
import {
  applyReduceMotionAttribute,
  isMotionReduced,
  readReduceMotionAttribute,
  REDUCE_MOTION_ATTRIBUTE,
  resolveReduceMotion,
} from "./reduceMotion";

describe("reduceMotion (#6550)", () => {
  afterEach(() => document.documentElement.removeAttribute(REDUCE_MOTION_ATTRIBUTE));

  it("resolves an unset or unknown setting to Follow system", () => {
    expect(resolveReduceMotion({})).toBe("system");
    expect(resolveReduceMotion({ reduceMotion: "system" })).toBe("system");
    expect(resolveReduceMotion({ reduceMotion: "on" })).toBe("on");
    expect(resolveReduceMotion({ reduceMotion: "off" })).toBe("off");
  });

  it("lets On and Off override the OS preference, and system follow it", () => {
    expect(isMotionReduced("on", false)).toBe(true);
    expect(isMotionReduced("off", true)).toBe(false);
    expect(isMotionReduced("system", true)).toBe(true);
    expect(isMotionReduced("system", false)).toBe(false);
  });

  it("sets the attribute for an explicit choice and removes it for system", () => {
    applyReduceMotionAttribute("on");
    expect(document.documentElement.getAttribute(REDUCE_MOTION_ATTRIBUTE)).toBe("on");
    expect(readReduceMotionAttribute()).toBe("on");
    applyReduceMotionAttribute("system");
    expect(document.documentElement.hasAttribute(REDUCE_MOTION_ATTRIBUTE)).toBe(false);
    expect(readReduceMotionAttribute()).toBe("system");
  });
});
