import { describe, it, expect, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { usePrefersReducedMotion } from "./usePrefersReducedMotion";
import { mockReducedMotion, type ReducedMotionMock } from "@/test/reducedMotion";
import { applyReduceMotionAttribute, REDUCE_MOTION_ATTRIBUTE } from "@/utils/reduceMotion";

function Probe() {
  return <span data-testid="probe">{usePrefersReducedMotion() ? "reduced" : "full"}</span>;
}

describe("usePrefersReducedMotion", () => {
  let container: HTMLDivElement;
  let root: Root;
  let motion: ReducedMotionMock | undefined;

  function render() {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<Probe />));
    return () => container.querySelector("[data-testid='probe']")?.textContent;
  }

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    motion?.restore();
    motion = undefined;
    document.documentElement.removeAttribute(REDUCE_MOTION_ATTRIBUTE);
  });

  it("reports false when the OS allows full motion", () => {
    motion = mockReducedMotion(false);
    expect(render()()).toBe("full");
  });

  it("reports true under prefers-reduced-motion: reduce", () => {
    motion = mockReducedMotion(true);
    expect(render()()).toBe("reduced");
  });

  it("re-renders live when the preference flips", () => {
    motion = mockReducedMotion(false);
    const read = render();
    expect(read()).toBe("full");
    act(() => motion!.set(true));
    expect(read()).toBe("reduced");
    act(() => motion!.set(false));
    expect(read()).toBe("full");
  });

  describe("in-app Reduce motion override (#6550)", () => {
    it("reports reduced when the setting is On although the OS allows motion", () => {
      motion = mockReducedMotion(false);
      applyReduceMotionAttribute("on");
      expect(render()()).toBe("reduced");
    });

    it("reports full motion when the setting is Off although the OS asks to reduce", () => {
      motion = mockReducedMotion(true);
      applyReduceMotionAttribute("off");
      expect(render()()).toBe("full");
    });

    it("re-renders live when the override changes, and follows the OS again on system", async () => {
      motion = mockReducedMotion(true);
      const read = render();
      expect(read()).toBe("reduced");
      await act(async () => applyReduceMotionAttribute("off"));
      expect(read()).toBe("full");
      await act(async () => applyReduceMotionAttribute("system"));
      expect(read()).toBe("reduced");
    });
  });
});
