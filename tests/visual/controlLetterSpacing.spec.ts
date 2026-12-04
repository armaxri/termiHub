/**
 * Buttons and form controls space their text like the text around them (#6394).
 *
 * The body sets `letter-spacing: var(--letter-spacing-ui)`, but the `font`
 * shorthand in the global resets does not cover letter-spacing and Chromium's
 * UA sheet sets it to `normal` on button/input/select/textarea. Their text was
 * then ~1% wider than the same text in a span beside them, which is what
 * wrapped the file browser's path bar in #6387. This renders each control in
 * the real app stylesheet and needs its computed letter-spacing (and the width
 * of a label) to match its parent span.
 */

import { expect, test } from "@playwright/test";

test("button, input, select and textarea inherit the UI letter-spacing", async ({ page }) => {
  await page.goto("/tests/visual/harness/connect-progress.html?theme=dark");
  await page.locator("[data-testid=connect-progress-gallery]").waitFor();

  const result = await page.evaluate(() => {
    const host = document.createElement("div");
    host.style.position = "fixed";
    host.style.top = "0";
    host.style.left = "0";
    host.style.whiteSpace = "nowrap";
    document.body.appendChild(host);
    const label = "Documents / Projects / termiHub / src / components";

    const span = document.createElement("span");
    span.textContent = label;
    host.appendChild(span);

    const button = document.createElement("button");
    button.textContent = label;
    host.appendChild(button);

    const controls = ["button", "input", "select", "textarea"].map((tag) => {
      const el = tag === "button" ? button : document.createElement(tag);
      if (tag !== "button") host.appendChild(el);
      return {
        tag,
        letterSpacing: getComputedStyle(el).letterSpacing,
      };
    });
    const out = {
      parent: getComputedStyle(host).letterSpacing,
      controls,
      spanWidth: span.getBoundingClientRect().width,
      // The button's text box without its padding/border.
      buttonTextWidth: (() => {
        const range = document.createRange();
        range.selectNodeContents(button);
        return range.getBoundingClientRect().width;
      })(),
    };
    host.remove();
    return out;
  });

  expect(result.parent, "the UI letter-spacing is applied to the page").not.toBe("normal");
  for (const control of result.controls) {
    expect(control.letterSpacing, `${control.tag} letter-spacing`).toBe(result.parent);
  }
  expect(
    Math.abs(result.buttonTextWidth - result.spanWidth),
    `button text ${result.buttonTextWidth}px vs span ${result.spanWidth}px`
  ).toBeLessThan(0.5);
});
