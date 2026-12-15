/**
 * Under reduced motion a restyled box reports its new size in the same frame
 * (#6450).
 *
 * The reduced-motion safety net in `app/src/styles/animations.css` used to shorten
 * `transition-duration` on every element. The default `transition-property` is
 * `all`, so every element (also one that never declared a transition) then
 * eased every property for one frame, and code that restyles and measures
 * right away (the middle cut, the fitters, tab sizing) read the old width. The
 * safety net now switches transitions off, so a width change is measurable at
 * once, and a box with its own transition does not move either.
 *
 * The visual config runs every spec with reduced motion; the last test turns it
 * off to prove the probe does see a running transition.
 */

import { expect, test, type Page } from "@playwright/test";

/** Load a harness page that carries the app's global CSS (animations.css). */
async function open(page: Page): Promise<void> {
  await page.goto("/tests/visual/harness/connect-progress.html?theme=dark");
  await page.locator("[data-testid=connect-progress-gallery]").waitFor();
}

/**
 * Lay out a box at 100px, then set it to 240px and measure in the same task:
 * the rendered width and the computed `width`, plus the computed transition.
 */
async function resizeAndMeasure(page: Page, transition: string | null) {
  return page.evaluate((transition) => {
    const box = document.createElement("div");
    Object.assign(box.style, { width: "100px", height: "10px" });
    if (transition) box.style.transition = transition;
    document.body.appendChild(box);
    box.getBoundingClientRect();
    box.style.width = "240px";
    const rendered = box.getBoundingClientRect().width;
    const computed = getComputedStyle(box);
    const result = {
      rendered,
      computed: computed.width,
      property: computed.transitionProperty,
      duration: computed.transitionDuration,
    };
    box.remove();
    return result;
  }, transition);
}

test("a box without its own transition reports a new width at once", async ({ page }) => {
  await open(page);
  const m = await resizeAndMeasure(page, null);
  expect(m.rendered).toBe(240);
  expect(m.computed).toBe("240px");
  // Nothing is left that could ease: no element transitions every property.
  expect(m.property).toBe("none");
});

test("a box with its own transition does not move under reduced motion", async ({ page }) => {
  await open(page);
  const m = await resizeAndMeasure(page, "width 300ms ease");
  expect(m.rendered).toBe(240);
  expect(m.computed).toBe("240px");
  expect(m.property).toBe("none");
});

test("animations still collapse to a single frame under reduced motion", async ({ page }) => {
  await open(page);
  const duration = await page.evaluate(() => {
    const box = document.createElement("div");
    box.style.animation = "fade-in 400ms ease infinite";
    document.body.appendChild(box);
    const s = getComputedStyle(box);
    const out = { duration: s.animationDuration, count: s.animationIterationCount };
    box.remove();
    return out;
  });
  expect(duration).toEqual({ duration: "1e-05s", count: "1" });
});

test.describe("with full motion", () => {
  test.use({ contextOptions: { reducedMotion: "no-preference" } });

  test("the probe sees a running transition", async ({ page }) => {
    await open(page);
    const m = await resizeAndMeasure(page, "width 300ms linear");
    // The box is still at its old width: the transition has only just started.
    expect(m.rendered).toBeLessThan(240);
    expect(m.duration).toBe("0.3s");
  });
});
