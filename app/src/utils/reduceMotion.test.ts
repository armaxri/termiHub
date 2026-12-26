import { describe, it, expect, afterEach, vi } from "vitest";
import { mockReducedMotion } from "@/test/reducedMotion";
import {
  applyReduceMotionAttribute,
  isMotionReduced,
  isMotionReducedNow,
  readReduceMotionAttribute,
  REDUCE_MOTION_ATTRIBUTE,
  resolveReduceMotion,
  scrollIntoViewRespectingMotion,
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

describe("scrollIntoViewRespectingMotion (#9026)", () => {
  afterEach(() => document.documentElement.removeAttribute(REDUCE_MOTION_ATTRIBUTE));

  function scrollWith(): ScrollIntoViewOptions | undefined {
    const el = document.createElement("div");
    const spy = vi.fn();
    el.scrollIntoView = spy;
    scrollIntoViewRespectingMotion(el, { block: "center" });
    expect(spy).toHaveBeenCalledTimes(1);
    return spy.mock.calls[0][0] as ScrollIntoViewOptions;
  }

  it("jumps when the in-app Reduce motion is On, even if the OS allows motion", () => {
    const os = mockReducedMotion(false);
    try {
      applyReduceMotionAttribute("on");
      expect(isMotionReducedNow()).toBe(true);
      expect(scrollWith()).toEqual({ block: "center", behavior: "auto" });
    } finally {
      os.restore();
    }
  });

  it("jumps when the OS asks for reduced motion and the app follows it", () => {
    const os = mockReducedMotion(true);
    try {
      expect(scrollWith()).toEqual({ block: "center", behavior: "auto" });
    } finally {
      os.restore();
    }
  });

  it("animates when motion is allowed, and Off overrides the OS", () => {
    const os = mockReducedMotion(false);
    try {
      expect(scrollWith()).toEqual({ block: "center", behavior: "smooth" });
      os.set(true);
      applyReduceMotionAttribute("off");
      expect(scrollWith()).toEqual({ block: "center", behavior: "smooth" });
    } finally {
      os.restore();
    }
  });

  it("does nothing on an element without scrollIntoView", () => {
    const el = { scrollIntoView: undefined } as unknown as Element;
    expect(() => scrollIntoViewRespectingMotion(el)).not.toThrow();
  });
});
