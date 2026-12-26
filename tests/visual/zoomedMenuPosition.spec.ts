/**
 * #8722: while the interface size is not 100 %, menus, popovers and tooltips
 * open next to their trigger and stay inside the window. The interface size is
 * CSS zoom on <html>; floating-ui placed each surface right but the zoom scaled
 * its translate again, so a status-bar menu ran off the bottom of the window.
 *
 * Checked at 100 %, 110 %, 125 % and 150 % in a 1280x800 window: a status-bar
 * dropdown (opens upward), a tab's context menu (opens at the pointer) and the
 * Interface size chip's tooltip (opens upward).
 *
 * #8728: the surfaces the app places by hand from rects and pointer px follow
 * too, at 125 % and 150 %: the sidebar's resize edge stays under the pointer,
 * the dragged tab's chip stays under the pointer, and a full tab strip shows
 * its active tab whole and steps back a whole tab on the wheel (its clip and
 * scroll are measured in layout px).
 *
 * #8738: what fits content to a width, and the sortable shuffles, work in
 * layout px too, at 125 % and 150 % in a window as wide in layout px as the
 * 100 % one: the status bar keeps the same items whole, short and in "+N";
 * a long tab title is cut where it is at 100 %; and a dragged tab's
 * neighbour moves by exactly one tab.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts zoomedMenuPosition --workers=1`.
 */

import { expect, test, type Locator, type Page } from "@playwright/test";

import { boot, id, settle } from "./captureKit";
import { MENU_COLLISION_PADDING } from "../../app/src/components/ui/menuPlacement";
import { BUSY_HOST, BUSY_SESSION_ID } from "./harness/interactionIds";

const WINDOW = { width: 1280, height: 800 };
const ZOOMS = [1, 1.1, 1.25, 1.5] as const;
/** Slack for subpixel rounding and the surfaces' side offsets, at 100 %. */
const ANCHOR_SLACK = 12;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function box(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox();
  expect(b, "the element is laid out").not.toBeNull();
  return b!;
}

function expectInsideWindow(b: Box, what: string): void {
  expect(b.x, `${what}: left edge inside the window`).toBeGreaterThanOrEqual(-0.5);
  expect(b.y, `${what}: top edge inside the window`).toBeGreaterThanOrEqual(-0.5);
  expect(b.x + b.width, `${what}: right edge inside the window`).toBeLessThanOrEqual(
    WINDOW.width + 0.5
  );
  expect(b.y + b.height, `${what}: bottom edge inside the window`).toBeLessThanOrEqual(
    WINDOW.height + 0.5
  );
}

/** A surface opened above `trigger`: its bottom sits just over the trigger's top. */
function expectAbove(surface: Box, trigger: Box, what: string, slack: number): void {
  const gap = trigger.y - (surface.y + surface.height);
  expect(gap, `${what}: bottom edge just above the trigger`).toBeGreaterThanOrEqual(-1);
  expect(gap, `${what}: bottom edge just above the trigger`).toBeLessThanOrEqual(slack);
  expect(surface.x, `${what}: overlaps the trigger horizontally`).toBeLessThanOrEqual(
    trigger.x + trigger.width
  );
  expect(surface.x + surface.width, `${what}: overlaps the trigger horizontally`).toBeGreaterThan(
    trigger.x
  );
}

async function setZoom(page: Page, zoom: number): Promise<void> {
  await page.evaluate((z) => window.__visual.store.setState({ zoomLevel: z } as never), zoom);
  await settle(page);
}

/** An editor's status, so the bar shows its encoding menu (#8667). */
async function showEditorStatus(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__visual.store.getState().setEditorStatus({
      line: 1,
      column: 1,
      language: "plaintext",
      availableLanguages: [{ id: "plaintext", name: "Plain Text" }],
      eol: "LF",
      tabSize: 4,
      insertSpaces: true,
      encoding: "UTF-8",
      encodingEditable: true,
      mixedEol: false,
      fileName: "notes.txt",
    } as never);
  });
  // Zoomed, the item may sit behind "N more", so it is in the page, not always shown.
  await expect(page.locator(id("status-bar-encoding"))).toBeAttached();
  await settle(page);
}

test.use({ viewport: WINDOW });

for (const zoom of ZOOMS) {
  const percent = Math.round(zoom * 100);

  test(`a status-bar menu opens above its item at ${percent} %`, async ({ page }) => {
    await boot(page, {}, "dark");
    await setZoom(page, zoom);
    await showEditorStatus(page);
    const slack = ANCHOR_SLACK * zoom;

    const trigger = page.locator(id("status-bar-encoding"));
    if (!(await trigger.isVisible())) {
      // Zoomed, the bar has less room: the item sits behind "N more" (#6415),
      // whose panel opens above it.
      const more = page.locator(id("status-bar-overflow"));
      await more.click();
      const panel = page.locator(id("status-bar-overflow-panel"));
      await expect(panel).toHaveAttribute("data-open", "true");
      await settle(page);
      const panelBox = await box(panel);
      expectInsideWindow(panelBox, "overflow panel");
      expectAbove(panelBox, await box(more), "overflow panel", slack);
    }
    await expect(trigger).toBeVisible();
    await trigger.click();
    const menu = page.locator(".ui-menu__content[role=menu]").first();
    await expect(menu).toBeVisible();
    await settle(page);

    const menuBox = await box(menu);
    expectInsideWindow(menuBox, "encoding menu");
    expectAbove(menuBox, await box(trigger), "encoding menu", slack);
  });

  test(`a tab's context menu opens at the pointer at ${percent} %`, async ({ page }) => {
    await boot(page, {}, "dark");
    const tabId = await page.evaluate(
      () =>
        window.__visual.store
          .getState()
          .addTab(
            "shell",
            "local",
            { type: "local", config: {} },
            { contentType: "terminal" }
          ) as string
    );
    await setZoom(page, zoom);

    const tab = page.locator(id(`tab-${tabId}`));
    const tabBox = await box(tab);
    const point = { x: tabBox.x + tabBox.width / 2, y: tabBox.y + tabBox.height / 2 };
    await page.mouse.click(point.x, point.y, { button: "right" });
    const menu = page.locator(".ui-menu__content[role=menu]").first();
    await expect(page.locator(id("tab-context-close"))).toBeVisible();
    await settle(page);

    const menuBox = await box(menu);
    expectInsideWindow(menuBox, "tab menu");
    // Radix opens a context menu with its top-left corner at the pointer.
    expect(Math.abs(menuBox.x - point.x), "tab menu: left edge at the pointer").toBeLessThan(
      ANCHOR_SLACK
    );
    // A menu taller than the room below the pointer moves up just enough to
    // end its collision padding above the window's bottom (the tab menu is
    // that tall at 150 % with Linux fonts); the padding is layout px, so zoomed.
    const lowestTop = WINDOW.height - MENU_COLLISION_PADDING * zoom - menuBox.height;
    const expectedTop = Math.min(point.y, lowestTop);
    expect(
      Math.abs(menuBox.y - expectedTop),
      "tab menu: top edge at the pointer, or moved up just enough to fit"
    ).toBeLessThan(ANCHOR_SLACK);
  });

  if (zoom !== 1) {
    test(`the Interface size tooltip opens above its chip at ${percent} %`, async ({ page }) => {
      await boot(page, {}, "dark");
      await setZoom(page, zoom);

      const chip = page.locator(id("interface-size-status"));
      await chip.hover();
      const tip = page.locator(".ui-tooltip__content").first();
      await expect(tip).toBeVisible();
      await settle(page);

      const tipBox = await box(tip);
      expectInsideWindow(tipBox, "interface size tooltip");
      expectAbove(tipBox, await box(chip), "interface size tooltip", ANCHOR_SLACK * zoom);
    });
  }
}

/** The hand-placed surfaces of #8728, checked where the zoom made them drift. */
const HAND_PLACED_ZOOMS = [1.25, 1.5] as const;
const LOCAL = { type: "local", config: {} };

/** Open `count` terminal tabs in the active panel; returns their ids in order. */
async function addTabs(page: Page, count: number): Promise<string[]> {
  return page.evaluate(
    ({ local, n }) => {
      const store = window.__visual.store;
      const ids: string[] = [];
      for (let i = 0; i < n; i++) {
        ids.push(
          store
            .getState()
            .addTab(`shell ${i + 1}`, "local", local, { contentType: "terminal" }) as string
        );
      }
      return ids;
    },
    { local: LOCAL, n: count }
  );
}

for (const zoom of HAND_PLACED_ZOOMS) {
  const percent = Math.round(zoom * 100);

  test(`the sidebar's resize edge follows the pointer at ${percent} %`, async ({ page }) => {
    await boot(page, {}, "dark");
    await setZoom(page, zoom);
    const handle = page.locator(id("sidebar-resize-handle")).first();
    const before = await box(handle);
    const start = { x: before.x + before.width / 2, y: before.y + before.height / 2 };
    const moved = 60;
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + moved, start.y, { steps: 6 });
    await page.mouse.up();
    await settle(page);

    const after = await box(handle);
    expect(
      Math.abs(after.x - before.x - moved),
      "the edge moved as far as the pointer"
    ).toBeLessThan(3);
  });

  test(`a dragged tab's chip stays under the pointer at ${percent} %`, async ({ page }) => {
    await boot(page, { terminal: true }, "dark");
    const [first] = await addTabs(page, 2);
    await setZoom(page, zoom);

    const tab = await box(page.locator(id(`tab-${first}`)));
    const grab = { x: tab.x + tab.width / 2, y: tab.y + tab.height / 2 };
    const drop = { x: grab.x + 180, y: grab.y + 220 };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 12, grab.y + 6, { steps: 3 });
    await page.mouse.move(drop.x, drop.y, { steps: 12 });
    const chip = page.locator(".tab--drag-overlay");
    await expect(chip).toBeVisible();
    await settle(page);

    // Grabbed at its centre, the chip keeps the pointer at its centre.
    const chipBox = await box(chip);
    const centre = { x: chipBox.x + chipBox.width / 2, y: chipBox.y + chipBox.height / 2 };
    expect(Math.abs(centre.x - drop.x), "chip: centred on the pointer across").toBeLessThan(
      ANCHOR_SLACK
    );
    expect(Math.abs(centre.y - drop.y), "chip: centred on the pointer down").toBeLessThan(
      ANCHOR_SLACK
    );
    // The chip is a tab: as tall as the tab it came from.
    expect(Math.abs(chipBox.height - tab.height), "chip: the tab's height").toBeLessThan(3);
    await page.mouse.up();
  });

  test(`a full tab strip shows its active tab whole at ${percent} %`, async ({ page }) => {
    await boot(page, { terminal: true }, "dark");
    const ids = await addTabs(page, 24);
    await setZoom(page, zoom);
    const last = ids[ids.length - 1];
    const tab = page.locator(id(`tab-${last}`));
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await settle(page);
    await settle(page);

    const scroller = await box(page.locator(id("tab-bar-scroller")).first());
    const tabBox = await box(tab);
    expect(tabBox.x, "active tab: starts inside the strip").toBeGreaterThanOrEqual(scroller.x - 1);
    expect(tabBox.x + tabBox.width, "active tab: ends inside the strip").toBeLessThanOrEqual(
      scroller.x + scroller.width + 1
    );
    // The strip's clip hides cut tabs; the active one must not be cut: both of
    // its ends take the pointer.
    const hits = await page.evaluate(
      ({ b, tabId }) =>
        [b.x + 3, b.x + b.width - 3].map((x) => {
          const el = document.elementFromPoint(x, b.y + b.height / 2);
          return el?.closest('[role="tab"]')?.getAttribute("data-testid") === `tab-${tabId}`;
        }),
      { b: tabBox, tabId: last }
    );
    expect(hits, "active tab: both ends visible").toEqual([true, true]);

    // The wheel steps the strip back a whole tab (#6393): its extents and its
    // scroll offset must be in the same px, or the step lands nowhere.
    const strip = page.locator(id("tab-bar-scroller")).first();
    const scrollLeft = () => strip.evaluate((el) => el.scrollLeft);
    const before = await scrollLeft();
    await page.mouse.move(scroller.x + 40, scroller.y + scroller.height / 2);
    await page.mouse.wheel(0, -500);
    await expect
      .poll(scrollLeft, { message: "the wheel scrolled the strip back" })
      .toBeLessThan(before - 1);
    await settle(page);
    const firstShown = await strip.evaluate((el) => {
      const start = el.getBoundingClientRect().left;
      const tabs = Array.from(el.querySelectorAll('[role="tab"]'), (t) =>
        t.getBoundingClientRect()
      );
      return tabs.find((b) => b.right > start + 1)!.left - start;
    });
    expect(Math.abs(firstShown), "the strip stopped at a tab's start").toBeLessThan(1.5);
  });
}

/** The width fitting and sortable shuffles of #8738, checked where the zoom broke them. */
const FIT_ZOOMS = [1.25, 1.5] as const;
/** The window the fitting is compared in, in layout px (as wide as at 100 %). */
const FIT_WINDOW = { width: 800, height: 600 };

/** `FIT_WINDOW` at `zoom`: as many layout px as at 100 %. */
async function fitWindowAt(page: Page, zoom: number): Promise<void> {
  await page.setViewportSize({
    width: Math.round(FIT_WINDOW.width * zoom),
    height: Math.round(FIT_WINDOW.height * zoom),
  });
}

/** Every status item active (#6390's busy bar), at `zoom` in `FIT_WINDOW`. */
async function bootBusyBar(page: Page, zoom: number): Promise<void> {
  await fitWindowAt(page, zoom);
  await boot(page, { populated: true, statusBarBusy: true }, "dark");
  await page.evaluate(
    ({ host, sessionId }) => {
      const [user, name] = host.split("@");
      window.__visual.store.getState().addTab(
        host,
        "ssh",
        {
          type: "ssh",
          config: { host: name, port: 22, username: user, authMethod: "password" },
        },
        { contentType: "terminal", sessionId }
      );
    },
    { host: BUSY_HOST, sessionId: BUSY_SESSION_ID }
  );
  await page.locator(id("monitoring-net")).first().waitFor({ state: "attached" });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await setZoom(page, zoom);
  await settle(page);
  await settle(page);
}

/** How every status item shows: "bar", "short" (icon only) or "more" (in "+N"). */
async function statusLayout(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>("[data-testid=status-bar]")!;
    const out: Record<string, string> = {};
    for (const slot of bar.querySelectorAll<HTMLElement>(".status-bar__slot")) {
      const item = slot.querySelector<HTMLElement>("[data-testid]");
      const testId = item?.dataset.testid;
      if (!testId || item.closest(".status-bar__slot") !== slot) continue;
      // Shown only while zoomed, at the bar's lowest rank: not part of the layout compared.
      if (testId === "interface-size-status") continue;
      out[testId] = slot.closest("[data-testid=status-bar-overflow-panel]")
        ? "more"
        : slot.classList.contains("status-bar__slot--compact")
          ? "short"
          : "bar";
    }
    return out;
  });
}

/**
 * A tab's title as fitted: its head and tail, whether the head is cut, what the
 * head shows before its "…", and the layout widths of the tab, the head and
 * the tail.
 */
async function fittedTitle(page: Page, tabId: string, zoom: number) {
  const tab = await box(page.locator(id(`tab-${tabId}`)));
  const head = page.locator(id(`tab-title-head-${tabId}`));
  const headBox = await box(head);
  const tailBox = await box(page.locator(id(`tab-title-tail-${tabId}`)));
  const text = await page.evaluate((t) => {
    const part = (name: string) =>
      document.querySelector(`[data-testid="tab-title-${name}-${t}"]`)?.textContent ?? "";
    return { head: part("head"), tail: part("tail") };
  }, tabId);
  const cut = await head.evaluate((el) => el.scrollWidth > el.clientWidth);
  // What the browser draws before the "…": the longest prefix that leaves
  // room for it in the head's box (as `ellipsisGap` measures it).
  const shown = await head.evaluate((el) => {
    const node = el.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE) return "";
    const probe = document.createElement("span");
    probe.textContent = "\u2026";
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
    el.appendChild(probe);
    const ellipsis = probe.getBoundingClientRect().width;
    probe.remove();
    const right = el.getBoundingClientRect().right;
    const range = document.createRange();
    const all = node.textContent ?? "";
    let kept = 0;
    for (let end = 1; end <= all.length; end++) {
      range.setStart(node, 0);
      range.setEnd(node, end);
      if (range.getBoundingClientRect().right + ellipsis > right + 0.25) break;
      kept = end;
    }
    return all.slice(0, kept);
  });
  return {
    ...text,
    cut,
    shown,
    width: tab.width / zoom,
    headWidth: headBox.width / zoom,
    tailWidth: tailBox.width / zoom,
  };
}

/** `--tab-max-width` (variables.css): a tab is never wider, in layout px. */
const TAB_MAX_WIDTH = 360;

/** A title long enough that the strip's share caps it (#6403). */
const LONG_TITLE =
  "deploy@build-server-in-the-frankfurt-datacenter.example.com: tail -f /var/log/nginx/access.log";

for (const zoom of FIT_ZOOMS) {
  const percent = Math.round(zoom * 100);

  test(`the status bar keeps the 100 % layout at ${percent} %`, async ({ page }) => {
    await bootBusyBar(page, 1);
    const atDefault = await statusLayout(page);
    // The busy bar does not fit this window: something is short or in "+N".
    expect(Object.values(atDefault).some((v) => v !== "bar")).toBe(true);
    expect(Object.values(atDefault).some((v) => v === "bar")).toBe(true);

    await bootBusyBar(page, zoom);
    expect(await statusLayout(page), "the same items whole, short and in +N").toEqual(atDefault);
  });

  test(`a long tab title is cut where it is at 100 % at ${percent} %`, async ({ page }) => {
    const titleAt = async (z: number) => {
      await fitWindowAt(page, z);
      await boot(page, { terminal: true }, "dark");
      const tabId = await page.evaluate(
        ({ title, local }) =>
          window.__visual.store
            .getState()
            .addTab(title, "local", local, { contentType: "terminal" }) as string,
        { title: LONG_TITLE, local: LOCAL }
      );
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await setZoom(page, z);
      await settle(page);
      await settle(page);
      return fittedTitle(page, tabId, z);
    };
    const atDefault = await titleAt(1);
    // The strip caps it: the title is cut.
    expect(atDefault.cut, "the title is cut at 100 %").toBe(true);

    const zoomed = await titleAt(zoom);
    expect(zoomed.head, "the same head").toBe(atDefault.head);
    expect(zoomed.tail, "the same tail").toBe(atDefault.tail);
    expect(zoomed.shown, "the head: cut after the same characters").toBe(atDefault.shown);
    expect(atDefault.shown.length, "the head shows a start").toBeGreaterThan(0);
    expect(atDefault.shown.length, "the head is cut short").toBeLessThan(atDefault.head.length);
    // The tab hugs its cut title (#5557, #6413): it is its chrome (padding,
    // icons, close) plus the head's "…"-cut text and the tail's text. The
    // chrome is layout px and scales exactly. The text does not: Linux hints
    // glyph advances per pixel size, so a run of ~50 glyphs at 125 % or 150 %
    // is a few layout px off 1.25 or 1.5 times its 100 % width (#8784; CI
    // measured 3.1 and 4.7 px). The cut is compared by its characters above.
    const chrome = (t: typeof atDefault) => t.width - t.headWidth - t.tailWidth;
    expect(
      Math.abs(chrome(zoomed) - chrome(atDefault)),
      "the tab's chrome: as wide in layout px"
    ).toBeLessThan(2);
    expect(zoomed.width, "the tab: within its cap in layout px").toBeLessThanOrEqual(
      TAB_MAX_WIDTH + 0.5
    );
  });

  test(`a dragged tab's neighbour moves by one tab at ${percent} %`, async ({ page }) => {
    await boot(page, { terminal: true }, "dark");
    const [first, second] = await addTabs(page, 3);
    await setZoom(page, zoom);

    const a = await box(page.locator(id(`tab-${first}`)));
    const b = await box(page.locator(id(`tab-${second}`)));
    const grab = { x: a.x + a.width / 2, y: a.y + a.height / 2 };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 12, grab.y, { steps: 3 });
    // Past the neighbour's centre, still in the strip: the neighbour makes way.
    await page.mouse.move(b.x + b.width * 0.75, grab.y, { steps: 12 });
    await expect(page.locator(".tab--drag-overlay")).toBeVisible();
    await settle(page);
    // The shuffle animates: wait for it to settle.
    const neighbour = page.locator(id(`tab-${second}`));
    await expect
      .poll(async () => (await box(neighbour)).x, { message: "the neighbour moved" })
      .toBeLessThan(b.x - 1);
    await page.waitForTimeout(400);
    const moved = await box(neighbour);
    await page.mouse.up();

    // It takes the dragged tab's place: exactly one slot to the left.
    expect(Math.abs(moved.x - a.x), "the neighbour moved by one tab").toBeLessThan(1.5);
  });
}
