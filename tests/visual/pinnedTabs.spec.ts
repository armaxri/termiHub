/**
 * Pinned tabs (#7060), in the rendered app: pinned tabs sit first in the strip
 * with a pin where the close X goes, and the tab menu offers "Unpin tab" while
 * its bulk closes say how many pinned tabs they keep.
 *
 * Screenshots land in the usual screens/ folder for human review.
 */

import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { VISUAL_SESSION_ID } from "./harness/interactionIds";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot with five tabs and pin "logs" and "jump", in that order. Returns their ids. */
async function bootPinned(page: Page): Promise<Record<string, string>> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
  const ids = await page.evaluate(() => {
    const store = window.__visual.store;
    const local = { type: "local", config: {} };
    const byTitle: Record<string, string> = {};
    for (const title of ["api", "build", "logs", "jump", "scratch"]) {
      byTitle[title] = store
        .getState()
        .addTab(title, "local", local, { contentType: "terminal" }) as string;
    }
    store.getState().setTabPinned(byTitle.logs, true);
    store.getState().setTabPinned(byTitle.jump, true);
    return byTitle;
  });
  await page.locator(`[data-testid="tab-${ids.jump}"]`).waitFor();
  await settle(page);
  return ids;
}

for (const [width, height] of [
  [1280, 800],
  [800, 600],
] as const) {
  test.describe(`pinned tabs (#7060) at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("sit first in the strip with a pin instead of the close X", async ({ page }) => {
      const ids = await bootPinned(page);
      const strip = page.locator("[data-testid=tab-bar] [role=tab]");
      await expect(strip).toHaveCount(5);
      const order = await strip.evaluateAll((tabs) =>
        tabs.map((t) => t.getAttribute("data-testid"))
      );
      expect(order).toEqual(
        ["logs", "jump", "api", "build", "scratch"].map((title) => `tab-${ids[title]}`)
      );
      for (const title of ["logs", "jump"]) {
        await expect(page.locator(`[data-testid="tab-pin-${ids[title]}"]`)).toBeVisible();
        await expect(page.locator(`[data-testid="tab-close-${ids[title]}"]`)).toHaveCount(0);
      }
      await expect(page.locator(`[data-testid="tab-close-${ids.api}"]`)).toHaveCount(1);
      // Show a pinned tab, so a narrow strip scrolls to its start.
      await page.locator(`[data-testid="tab-${ids.jump}"]`).click();
      await settle(page);

      await page.locator("[data-testid=tab-bar]").screenshot({
        path: join(SCREENS, "pinned-tabs", `strip--${width}x${height}.png`),
      });
    });

    test("the menu offers Unpin and names the pinned tabs a bulk close keeps", async ({ page }) => {
      const ids = await bootPinned(page);
      await page.locator(`[data-testid="tab-${ids.build}"]`).click({ button: "right" });
      const pin = page.locator("[data-testid=tab-context-pin]");
      await pin.waitFor();
      await settle(page);
      await expect(pin).toHaveText(/Pin tab/);
      await expect(page.locator("[data-testid=tab-context-close-others]")).toContainText(
        "keeps 2 pinned"
      );
      await expect(page.locator("[data-testid=tab-context-close-all]")).toContainText(
        "keeps 2 pinned"
      );
      const menu = page.locator("[role=menu]").first();
      const box = (await menu.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      await page.screenshot({
        path: join(SCREENS, "pinned-tabs", `menu-unpinned--${width}x${height}.png`),
      });

      await page.keyboard.press("Escape");
      await page.locator(`[data-testid="tab-${ids.jump}"]`).click({ button: "right" });
      await expect(pin).toHaveText(/Unpin tab/);
      await settle(page);
      await page.screenshot({
        path: join(SCREENS, "pinned-tabs", `menu-pinned--${width}x${height}.png`),
      });

      // Close all from a pinned tab asks about the three unpinned tabs only
      // (their sessions are live) and leaves the pinned tabs.
      await page.locator("[data-testid=tab-context-close-all]").click();
      const confirm = page.locator("[role=alertdialog]");
      await expect(confirm).toContainText("Close 3 tabs?");
      await confirm.getByRole("button", { name: "Close tabs" }).click();
      await expect(page.locator("[data-testid=tab-bar] [role=tab]")).toHaveCount(2);
    });
  });
}

/**
 * Boot with many tabs, pin `pinned` of them (by title) and activate the last
 * unpinned one, so the strip overflows and scrolls to its end (#7073).
 */
async function bootOverflow(
  page: Page,
  pinned: string[],
  { terminal = false }: { terminal?: boolean } = {}
): Promise<Record<string, string>> {
  // With `terminal`, the first tab ("api") gets the visual session, which a
  // spec feeds output to (#8360).
  if (terminal) {
    await page.addInitScript(() => {
      window.__VISUAL_SCENARIO__ = { terminal: true };
    });
  }
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
  const titles = [
    "api",
    "build",
    "logs",
    "jump",
    "db-primary",
    "db-replica",
    "metrics",
    "deploy",
    "staging",
    "scratch",
    "monitoring",
    "last-one",
  ];
  const ids = await page.evaluate(
    ({ titles, pinned }) => {
      const store = window.__visual.store;
      const local = { type: "local", config: {} };
      const byTitle: Record<string, string> = {};
      for (const title of titles) {
        byTitle[title] = store
          .getState()
          .addTab(title, "local", local, { contentType: "terminal" }) as string;
      }
      for (const title of pinned) store.getState().setTabPinned(byTitle[title], true);
      return byTitle;
    },
    { titles, pinned }
  );
  await page.locator(`[data-testid="tab-${ids["last-one"]}"]`).click();
  await settle(page);
  await settle(page);
  return ids;
}

/**
 * The pinned group's visible span (its box less the whole-tab clip, #7092)
 * and each pinned tab's span, in page pixels.
 */
async function pinnedSpans(page: Page) {
  return page.locator("[data-testid=tab-bar-pinned]").evaluate((el) => {
    const box = el.getBoundingClientRect();
    const px = (name: string) => parseFloat(el.style.getPropertyValue(name)) || 0;
    const view = {
      left: box.left + px("--pinned-clip-left"),
      right: box.right - px("--pinned-clip-right"),
    };
    const tabs = [...el.querySelectorAll('[role="tab"]')].map((t) => {
      const r = t.getBoundingClientRect();
      return { left: r.left, right: r.right };
    });
    return { view, tabs };
  });
}

/** Every pinned tab is either wholly in the group's visible span or wholly out of it. */
async function expectNoCutPinnedTab(page: Page): Promise<void> {
  const { view, tabs } = await pinnedSpans(page);
  for (const t of tabs) {
    const inside = t.left >= view.left - 1 && t.right <= view.right + 1;
    const outside = t.right <= view.left + 1 || t.left >= view.right - 1;
    expect(inside || outside, `pinned tab ${t.left}-${t.right} in ${view.left}-${view.right}`).toBe(
      true
    );
  }
}

/** How many pinned tabs are not wholly in the group's visible span. */
async function pinnedOutOfView(page: Page): Promise<number> {
  const { view, tabs } = await pinnedSpans(page);
  return tabs.filter((t) => t.left < view.left - 1 || t.right > view.right + 1).length;
}

/**
 * The stems the compact pinned tabs show (#8364): each is visible beside its
 * icon, and no two are the same.
 */
async function expectDistinctPinnedStems(page: Page, count: number): Promise<string[]> {
  const stems = page.locator("[data-testid=tab-bar-pinned] .tab__stem");
  await expect(stems).toHaveCount(count);
  const texts = await stems.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && getComputedStyle(el).display !== "none" ? (el.textContent ?? "") : "";
    })
  );
  for (const text of texts) expect(text.length).toBeGreaterThan(0);
  expect(new Set(texts).size).toBe(texts.length);
  return texts;
}

for (const [width, height] of [
  [1280, 800],
  [800, 600],
] as const) {
  test.describe(`pinned tabs in an overflowing strip (#7073) at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("stay at the start of the strip while the last tab is shown", async ({ page }) => {
      const ids = await bootOverflow(page, ["logs", "jump"]);
      const bar = page.locator("[data-testid=tab-bar]");
      const barBox = (await bar.boundingBox())!;
      // The strip overflows: the "N more" list is offered.
      await expect(page.locator("[data-testid=tab-bar-more]")).toBeVisible();
      // Both pinned tabs are whole, at the start of the strip, left of the scroller.
      const group = (await page.locator("[data-testid=tab-bar-pinned]").boundingBox())!;
      expect(group.x).toBeLessThanOrEqual(barBox.x + 1);
      for (const title of ["logs", "jump"]) {
        const tab = (await page.locator(`[data-testid="tab-${ids[title]}"]`).boundingBox())!;
        expect(tab.x).toBeGreaterThanOrEqual(barBox.x - 1);
        expect(tab.x + tab.width).toBeLessThanOrEqual(group.x + group.width + 1);
      }
      // The scroller scrolled to the active last tab, which is in view.
      const scroller = page.locator("[data-testid=tab-bar-scroller]");
      expect(await scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
      const last = (await page.locator(`[data-testid="tab-${ids["last-one"]}"]`).boundingBox())!;
      const view = (await scroller.boundingBox())!;
      expect(last.x).toBeGreaterThanOrEqual(view.x - 1);
      expect(last.x + last.width).toBeLessThanOrEqual(view.x + view.width + 1);
      // Titles stay while two pinned tabs leave room for an unpinned one.
      await expect(page.locator("[data-testid=tab-bar-pinned]")).not.toHaveClass(/--compact/);
      // The tab order is unchanged for the keyboard: pinned first.
      const order = await page
        .locator("[data-testid=tab-bar] [role=tablist] [role=tab]")
        .evaluateAll((tabs) => tabs.map((t) => t.getAttribute("data-testid")));
      expect(order.slice(0, 2)).toEqual([`tab-${ids.logs}`, `tab-${ids.jump}`]);

      await bar.screenshot({
        path: join(SCREENS, "pinned-tabs", `overflow--${width}x${height}.png`),
      });

      // The tab list leads with the pinned tabs.
      await page.locator("[data-testid=tab-bar-more]").click();
      await page.locator("[data-testid=tab-bar-more-menu]").waitFor();
      const items = await page
        .locator('[data-testid^="tab-bar-more-item-"]')
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
      expect(items.slice(0, 2)).toEqual([
        `tab-bar-more-item-${ids.logs}`,
        `tab-bar-more-item-${ids.jump}`,
      ]);
      await settle(page);
      await page.screenshot({
        path: join(SCREENS, "pinned-tabs", `overflow-list--${width}x${height}.png`),
      });
    });

    test("go icon-only when they would crowd out the unpinned tabs", async ({ page }) => {
      const pinned = [
        "api",
        "build",
        "logs",
        "jump",
        "db-primary",
        "db-replica",
        "metrics",
        "deploy",
        "staging",
        "scratch",
      ];
      const ids = await bootOverflow(page, pinned);
      const group = page.locator("[data-testid=tab-bar-pinned]");
      await expect(group).toHaveClass(/tab-bar__pinned--compact/);
      const bar = (await page.locator("[data-testid=tab-bar]").boundingBox())!;
      const box = (await group.boundingBox())!;
      // At most the strip less one unpinned tab (120px).
      expect(box.width).toBeLessThanOrEqual(Math.max(bar.width / 2, bar.width - 120) + 1);
      // The title is still the tab's accessible name.
      await expect(page.locator(`[data-testid="tab-${ids.api}"]`)).toHaveAccessibleName(/api/);
      // Each compact pinned tab shows its own stem, not just the same icon (#8364).
      const stems = await expectDistinctPinnedStems(page, pinned.length);
      expect(stems.slice(0, 6)).toEqual(["api", "bui", "log", "jum", "db\u2026pr", "db\u2026re"]);
      // Its tooltip names it in full and says how to unpin it (#8364).
      await expect(page.locator(`[data-testid="tab-${ids["db-primary"]}"]`)).toHaveAttribute(
        "data-tooltip",
        /^db-primary\n(.+\n)?Pinned\. Unpin from the tab menu \(.+\)$/
      );
      // The active last tab is still in view.
      const scroller = (await page.locator("[data-testid=tab-bar-scroller]").boundingBox())!;
      const last = (await page.locator(`[data-testid="tab-${ids["last-one"]}"]`).boundingBox())!;
      expect(last.x + last.width).toBeLessThanOrEqual(scroller.x + scroller.width + 1);
      await page.locator("[data-testid=tab-bar]").screenshot({
        path: join(SCREENS, "pinned-tabs", `overflow-compact--${width}x${height}.png`),
      });
    });

    test("an over-full group shows no cut icon and counts its hidden tabs (#7092)", async ({
      page,
    }) => {
      const pinned = [
        "api",
        "build",
        "logs",
        "jump",
        "db-primary",
        "db-replica",
        "metrics",
        "deploy",
        "staging",
        "scratch",
        "monitoring",
      ];
      await bootOverflow(page, pinned);
      const group = page.locator("[data-testid=tab-bar-pinned]");
      await expect(group).toHaveClass(/tab-bar__pinned--compact/);
      // Even over-full, the pinned tabs differ at a glance (#8364).
      await expectDistinctPinnedStems(page, pinned.length);
      // Eleven compact pinned tabs, each with its stem (#8364), over-fill the
      // group at both sizes.
      const overfull = await group.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(overfull).toBe(true);

      // A free scroll that stops mid-icon: the icons cut by either edge are
      // clipped away until the group settles on an icon start.
      await group.evaluate((el) => {
        el.scrollLeft = 15;
        el.dispatchEvent(new Event("scroll"));
      });
      await settle(page);
      await expectNoCutPinnedTab(page);
      await page.locator("[data-testid=tab-bar]").screenshot({
        path: join(SCREENS, "pinned-tabs", `overfull-midscroll--${width}x${height}.png`),
      });
      await expect.poll(() => group.evaluate((el) => el.scrollLeft)).not.toBe(15);
      await settle(page);
      await expectNoCutPinnedTab(page);
      await page.locator("[data-testid=tab-bar]").screenshot({
        path: join(SCREENS, "pinned-tabs", `overfull--${width}x${height}.png`),
      });

      // "N more" counts the pinned tabs out of view, and the list counts
      // them under "Pinned".
      const hiddenPinned = await pinnedOutOfView(page);
      expect(hiddenPinned).toBeGreaterThan(0);
      const more = page.locator("[data-testid=tab-bar-more]");
      const count = Number(await more.locator(".tab-bar__more-count").textContent());
      expect(count).toBeGreaterThanOrEqual(hiddenPinned);
      await more.click();
      await expect(page.locator("[data-testid=tab-bar-more-pinned-label]")).toHaveText(
        `Pinned (${hiddenPinned} not in view)`
      );
      await settle(page);
      await page.screenshot({
        path: join(SCREENS, "pinned-tabs", `overfull-list--${width}x${height}.png`),
      });
    });
  });
}

/** Emit `data` as output of the visual session: the first terminal tab's. */
async function emitOutput(page: Page, data: string): Promise<void> {
  await page.evaluate(
    ([session, bytes]) =>
      window.__visual.emit("terminal-output", { session_id: session, data: btoa(bytes) }),
    [VISUAL_SESSION_ID, data] as const
  );
}

/**
 * Emit `data` to the first terminal tab until its activity mark reads `kind`:
 * its output listener attaches just after `create_connection` resolves, and
 * the first output after the session starts is not news (#8360).
 */
async function emitUntilMarked(
  page: Page,
  tabId: string,
  data: string,
  kind: "output" | "bell"
): Promise<void> {
  // Read without waiting: a locator's getAttribute waits for the mark to appear.
  const current = () =>
    page.evaluate(
      (sel) => document.querySelector(sel)?.getAttribute("data-activity") ?? null,
      `[data-testid="tab-activity-${tabId}"]`
    );
  await expect
    .poll(
      async () => {
        if ((await current()) === kind) return true;
        await emitOutput(page, data);
        await page.waitForTimeout(300);
        return (await current()) === kind;
      },
      { message: `the tab to carry the ${kind} mark`, timeout: 15_000 }
    )
    .toBe(true);
}

test.describe("background activity marks (#8360)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("a background tab shows new output and a bell until it is shown", async ({ page }) => {
    await page.addInitScript(() => {
      window.__VISUAL_SCENARIO__ = { terminal: true };
    });
    await page.goto("/tests/visual/harness/index.html");
    await page.waitForFunction(() => window.__visual !== undefined);
    await page.locator("[data-testid=sidebar]").waitFor();
    await page.evaluate(() => window.__visual.applyTheme("dark"));
    const ids = await page.evaluate(() => {
      const store = window.__visual.store;
      const local = { type: "local", config: {} };
      const byTitle: Record<string, string> = {};
      // "build" is first, so it holds the visual session; "logs" is shown.
      for (const title of ["build", "api", "logs"]) {
        byTitle[title] = store
          .getState()
          .addTab(title, "local", local, { contentType: "terminal" }) as string;
      }
      return byTitle;
    });
    await page.waitForFunction(() => window.__VISUAL_INVOKED__?.includes("create_connection"));
    await page.locator(`[data-testid="tab-${ids.logs}"]`).click();
    await settle(page);

    const build = page.locator(`[data-testid="tab-${ids.build}"]`);
    const mark = page.locator(`[data-testid="tab-activity-${ids.build}"]`);
    await emitUntilMarked(page, ids.build, "make: done\r\n", "output");
    await expect(mark).toBeVisible();
    await expect(build).toHaveAccessibleName(/build.*New output/);
    // The shown tab and a quiet tab carry no mark.
    await expect(page.locator(`[data-testid="tab-activity-${ids.logs}"]`)).toHaveCount(0);
    await expect(page.locator(`[data-testid="tab-activity-${ids.api}"]`)).toHaveCount(0);
    await page.locator("[data-testid=tab-bar]").screenshot({
      path: join(SCREENS, "pinned-tabs", "activity-output--1280x800.png"),
    });

    // A bell is the stronger mark, and output after it keeps it.
    await emitUntilMarked(page, ids.build, "\x07", "bell");
    await emitOutput(page, "more output\r\n");
    await expect(mark).toHaveAttribute("data-activity", "bell");
    await expect(build).toHaveAccessibleName(/build.*Bell rang/);
    await page.locator("[data-testid=tab-bar]").screenshot({
      path: join(SCREENS, "pinned-tabs", "activity-bell--1280x800.png"),
    });

    // Showing the tab clears its mark.
    await build.click();
    await expect(mark).toHaveCount(0);
  });

  test("a bell in a hidden group's tab shows on that group's chip (#8436)", async ({ page }) => {
    await page.addInitScript(() => {
      window.__VISUAL_SCENARIO__ = { terminal: true };
    });
    await page.goto("/tests/visual/harness/index.html");
    await page.waitForFunction(() => window.__visual !== undefined);
    await page.locator("[data-testid=sidebar]").waitFor();
    await page.evaluate(() => window.__visual.applyTheme("dark"));
    // "build" is first, so it holds the visual session; then "Staging" is shown.
    const ids = await page.evaluate(() => {
      const store = window.__visual.store;
      const local = { type: "local", config: {} };
      const build = store
        .getState()
        .addTab("build", "local", local, { contentType: "terminal" }) as string;
      return { build };
    });
    await page.waitForFunction(() => window.__VISUAL_INVOKED__?.includes("create_connection"));
    const staging = await page.evaluate(() => {
      const store = window.__visual.store;
      const id = store.getState().addTabGroup("Staging") as string;
      store
        .getState()
        .addTab("logs", "local", { type: "local", config: {} }, { contentType: "terminal" });
      return id;
    });
    const main = page.locator(".tab-group-chip[data-tab-group-id]").first();
    await main.waitFor();
    const mainId = (await main.getAttribute("data-tab-group-id"))!;
    await page.evaluate(
      (id) => window.__visual.store.getState().renameTabGroup(id, "Main"),
      mainId
    );
    await page.locator(`[data-testid="tab-group-chip-${staging}"]`).waitFor();
    const chipMark = page.locator(`[data-testid="tab-group-chip-activity-${mainId}"]`);
    await expect(chipMark).toHaveCount(0);

    await expect
      .poll(
        async () => {
          if ((await chipMark.count()) > 0) return true;
          await emitOutput(page, "\x07");
          await page.waitForTimeout(300);
          return (await chipMark.count()) > 0;
        },
        { message: "the Main chip to carry the bell", timeout: 15_000 }
      )
      .toBe(true);
    await expect(chipMark).toHaveAttribute("data-activity", "bell");
    await expect(page.locator(`[data-testid="tab-group-chip-${mainId}"]`)).toHaveAccessibleName(
      /Main.*1 bell/
    );
    // The shown group's chip carries no mark.
    await expect(page.locator(`[data-testid="tab-group-chip-activity-${staging}"]`)).toHaveCount(0);
    for (const theme of ["dark", "light"] as const) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await settle(page);
      await page.locator("[data-testid=tab-group-chips]").screenshot({
        path: join(SCREENS, "pinned-tabs", `group-chip-bell-${theme}--1280x800.png`),
      });
    }

    // Showing the group keeps it until the tab itself is shown.
    await page.locator(`[data-testid="tab-group-chip-${mainId}"]`).click();
    await page.locator(`[data-testid="tab-${ids.build}"]`).click();
    await expect(chipMark).toHaveCount(0);
  });

  test("an unsaved editor tab and a tab with new output draw different marks (#8442)", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.__VISUAL_SCENARIO__ = { terminal: true };
    });
    await page.goto("/tests/visual/harness/index.html");
    await page.waitForFunction(() => window.__visual !== undefined);
    await page.locator("[data-testid=sidebar]").waitFor();
    await page.evaluate(() => window.__visual.applyTheme("dark"));
    const ids = await page.evaluate(() => {
      const store = window.__visual.store;
      const build = store
        .getState()
        .addTab(
          "build",
          "local",
          { type: "local", config: {} },
          { contentType: "terminal" }
        ) as string;
      store.getState().openScratchEditorTab("notes.txt", "notes.txt", "hello");
      return { build };
    });
    await page.waitForFunction(() => window.__VISUAL_INVOKED__?.includes("create_connection"));
    const editor = page.locator("[role=tab][aria-selected=true]");
    const editorId = ((await editor.getAttribute("data-testid")) ?? "").replace(/^tab-/, "");
    await page.evaluate(
      (id) => window.__visual.store.getState().setEditorDirty(id, true),
      editorId
    );
    await emitUntilMarked(page, ids.build, "make: done\r\n", "output");
    const unsaved = page.locator(`[data-testid="tab-unsaved-${editorId}"]`);
    await expect(unsaved).toBeVisible();
    await expect(unsaved.locator("svg.lucide-asterisk")).toHaveCount(1);
    const output = page.locator(`[data-testid="tab-activity-${ids.build}"] svg`);
    // Two glyphs, not two grey dots.
    expect(await unsaved.locator("svg").getAttribute("class")).not.toBe(
      await output.getAttribute("class")
    );
    await page.locator("[data-testid=tab-bar]").screenshot({
      path: join(SCREENS, "pinned-tabs", "unsaved-beside-output--1280x800.png"),
    });
  });

  test("a compact pinned tab keeps its bell mark in view", async ({ page }) => {
    const pinned = [
      "api",
      "build",
      "logs",
      "jump",
      "db-primary",
      "db-replica",
      "metrics",
      "deploy",
      "staging",
      "scratch",
    ];
    const ids = await bootOverflow(page, pinned, { terminal: true });
    await expect(page.locator("[data-testid=tab-bar-pinned]")).toHaveClass(
      /tab-bar__pinned--compact/
    );
    await emitUntilMarked(page, ids.api, "\x07", "bell");
    const mark = page.locator(`[data-testid="tab-activity-${ids.api}"]`);
    const box = (await mark.boundingBox())!;
    expect(box.width).toBeGreaterThan(0);
    // The mark sits inside its compact tab, not clipped away with the title.
    const tab = (await page.locator(`[data-testid="tab-${ids.api}"]`).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(tab.x - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(tab.x + tab.width + 1);
    // Its tooltip names the bell beside its state (#8364).
    await expect(page.locator(`[data-testid="tab-${ids.api}"]`)).toHaveAttribute(
      "data-tooltip",
      /^api\n.*Bell rang\nPinned\./
    );
    await page.locator("[data-testid=tab-bar]").screenshot({
      path: join(SCREENS, "pinned-tabs", "activity-compact--1280x800.png"),
    });
  });
});
