/**
 * #5068 phase 1: the shared connect-progress prototype, rendered by the real
 * `ConnectProgress` component in a dev-only gallery (harness/connect-progress.html,
 * not wired into the app). For Dark and Light it checks every cell renders
 * without overflowing its panel, then screenshots the gallery for the design
 * review. The suite runs with reduced motion, so the ring shows its
 * `--cp-progress` fallback fill and no comet — a deterministic frame.
 */

import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { SCREENS } from "./surfaces";

const THEMES = ["dark", "light"] as const;

test.use({ viewport: { width: 1200, height: 1800 } });

test("the connect-progress prototype renders every phase in Dark and Light", async ({
  page,
}, testInfo) => {
  for (const theme of THEMES) {
    await page.goto(`/tests/visual/harness/connect-progress.html?theme=${theme}`);
    const gallery = page.locator("[data-testid=connect-progress-gallery]");
    await gallery.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    const cells = page.locator("[data-testid=connect-progress-cell]");
    await expect(cells, `${theme}: one panel per phase`).toHaveCount(8);

    // No blank card (#6167): every phase shows a heading and something under it.
    // A connecting card fades in after a short grace delay, so poll until the
    // gallery settles; a card that stays blank fails.
    const blankCards = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>("[data-testid=connect-progress-cell]"))
          .map((cell) => {
            const name = cell.querySelector("figcaption")?.textContent?.trim() || "?";
            const overlay = cell.querySelector<HTMLElement>(".ui-content-overlay");
            const heading = overlay?.querySelector<HTMLElement>(".ui-content-overlay__heading");
            const visible = (el: HTMLElement | null | undefined) =>
              !!el &&
              el.getBoundingClientRect().height > 0 &&
              getComputedStyle(el).visibility !== "hidden" &&
              Number(getComputedStyle(el).opacity) > 0;
            const headingText = heading?.innerText.trim() ?? "";
            const bodyText = overlay ? overlay.innerText.replace(headingText, "").trim() : "";
            const problems = [
              !visible(overlay) && "no visible card",
              (!visible(heading) || headingText === "") && "no heading",
              bodyText === "" && "no body",
            ].filter(Boolean);
            return problems.length ? `${name}: ${problems.join(", ")}` : null;
          })
          .filter((problem): problem is string => problem !== null)
      );
    await expect
      .poll(blankCards, { message: `${theme}: every card has a heading and a body`, timeout: 5000 })
      .toEqual([]);

    const overflowing = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>(".ui-content-overlay"))
        .filter(
          (el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1
        )
        .map((el) => el.closest("figure")?.querySelector("figcaption")?.textContent ?? "?")
    );
    expect(overflowing, `${theme}: no panel content overflows`).toEqual([]);

    // The ring fill sits at the elapsed fraction (4s of 90s for the Telnet cell).
    const offset = await page
      .locator(".ui-connect-progress__ring-fill")
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).strokeDashoffset));
    expect(offset).toBeCloseTo(175.929 * (1 - 4 / 90), 0);

    // Stopping has one glyph, the solid stop square, never the Blocked "no" sign (#8245).
    await expect(gallery.locator("svg.lucide-ban"), `${theme}: no "no" sign`).toHaveCount(0);
    const abortButtons = gallery.getByRole("button", { name: "Abort" });
    expect(await abortButtons.count(), `${theme}: Abort buttons`).toBeGreaterThan(0);
    for (const button of await abortButtons.all())
      await expect(button.locator("svg.lucide-square")).toHaveCount(1);
    // A reconnecting card offers Stop reconnecting, like the reconnect strip and
    // the remote desktop overlay, never a first connect's Abort (#8642).
    const retrying = gallery.locator(".ui-connect-progress[data-phase=retrying]");
    await expect(retrying, `${theme}: one reconnecting cell`).toHaveCount(1);
    const stopReconnecting = retrying.getByRole("button", { name: "Stop reconnecting" });
    await expect(stopReconnecting, `${theme}: reconnecting offers Stop reconnecting`).toHaveCount(
      1
    );
    await expect(stopReconnecting.locator("svg.lucide-square")).toHaveCount(1);
    await expect(
      retrying.getByRole("button", { name: "Abort" }),
      `${theme}: no Abort while reconnecting`
    ).toHaveCount(0);
    await expect(
      gallery.locator(".ui-connect-progress[data-phase=aborted] svg.lucide-square"),
      `${theme}: "Connection aborted" and its stopped stage draw the stop square`
    ).toHaveCount(2);

    // Retry now is Retry (#8267): both draw the refresh glyph, never the
    // Automations bolt.
    await expect(gallery.locator("svg.lucide-zap"), `${theme}: no bolt`).toHaveCount(0);
    const retryButtons = gallery.getByRole("button", { name: /^Retry( now)?$/ });
    expect(await retryButtons.count(), `${theme}: Retry buttons`).toBeGreaterThan(1);
    for (const button of await retryButtons.all())
      await expect(button.locator("svg.lucide-refresh-cw")).toHaveCount(1);

    // One event, one meaning (#8260): a timed-out connect is a failure, so its
    // badge, failed stage and error box paint the same red as a failed one's.
    const tones = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          ".ui-connect-progress[data-phase=failed], .ui-connect-progress[data-phase=timeout]"
        )
      ).map((root) => {
        const color = (sel: string, prop: "color" | "backgroundColor") => {
          const el = root.querySelector<HTMLElement>(sel);
          return el ? getComputedStyle(el)[prop] : null;
        };
        return {
          phase: root.dataset.phase,
          tone: root.dataset.tone,
          badge: color(".ui-connect-progress__badge", "color"),
          step: color(
            ".ui-connect-progress__step[data-state=failed] .ui-connect-progress__step-dot",
            "backgroundColor"
          ),
          error: color(".ui-connect-progress__error", "color"),
        };
      })
    );
    expect(tones.map((t) => t.phase).sort(), `${theme}: a failed and a timed-out cell`).toEqual([
      "failed",
      "timeout",
    ]);
    const red = tones[0].badge;
    for (const t of tones)
      expect(t, `${theme}: ${t.phase} badge, stage and box share the failure tone`).toEqual({
        phase: t.phase,
        tone: "failure",
        badge: red,
        step: red,
        error: red,
      });
    await expect(
      gallery.locator(".ui-connect-progress[data-phase=timeout] svg.lucide-octagon-x"),
      `${theme}: the timed-out badge draws the failure octagon`
    ).toHaveCount(1);

    const file = join(SCREENS, "connect-progress", `gallery-${theme}.png`);
    await gallery.screenshot({ path: file });
    await testInfo.attach(`connect-progress gallery (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }
});
