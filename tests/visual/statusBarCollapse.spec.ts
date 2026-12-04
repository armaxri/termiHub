/**
 * #6390: the status bar collapses instead of pushing items off. With every
 * item active (an SSH tab, a live monitor with a long host and every metric,
 * schedules, services, a connected agent) at the app's minimum window and the
 * default window, every status item is either fully inside the bar or listed
 * in the "+N" overflow popover; no item's box crosses the bar's edge; and a cut
 * host shows an end ellipsis, its full name on hover. Screenshots and
 * `index.json` land in screens/status-bar/ for review.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { BUSY_HOST, BUSY_SESSION_ID } from "./harness/interactionIds";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const DIR = join(SCREENS, "status-bar");
const WINDOWS = [
  // Narrower than the app's minimum window: it forces the "+N" stage, so the
  // popover is graded too.
  { width: 560, height: 500 },
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];

/** Every item the busy scenario activates, by test id. */
const ITEMS = [
  "status-bar-ssh",
  "monitoring-host",
  "monitoring-cpu",
  "monitoring-mem",
  "monitoring-disk",
  "monitoring-swap",
  "monitoring-net",
  "schedule-status",
  "services-indicator",
  "agent-updates-indicator",
  "plugins-indicator",
  "persistent-sessions-indicator",
];

const STATES = {
  bar: "Every status item active: what shows in the bar, and is anything cut or pushed off?",
  overflow: "The +N popover open: the items the bar had no room for, each with its label.",
} as const;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    window.__VISUAL_SCENARIO__ = { populated: true, statusBarBusy: true };
  });
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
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
  // Installed plugins and a background session: the store holds them, so
  // they are seeded there.
  await page.evaluate(() => {
    const store = window.__visual.store as unknown as {
      setState(partial: Record<string, unknown>): void;
    };
    const plugin = (id: string, state: string) => ({
      manifest: {
        id,
        name: id,
        version: "1.0.0",
        author: "",
        description: "",
        license: "MIT",
        apiVersion: "1.0",
        platforms: ["macos"],
        permissions: [],
        extensions: {},
      },
      state,
      installedAt: 0,
    });
    store.setState({
      plugins: [plugin("visual-a", "active"), plugin("visual-b", "disabled")],
      persistentSessions: {
        "conn-bg": {
          connectionId: "conn-bg",
          sessionId: "bg-1",
          state: "running",
          attachedTabIds: [],
        },
      },
    });
  });
  // Every item is somewhere: in the bar, or behind the overflow button.
  await page.locator("[data-testid=monitoring-net]").first().waitFor({ state: "attached" });
  await page.locator("[data-testid=agent-updates-indicator]").first().waitFor({
    state: "attached",
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
  await settle(page);
}

interface BarItem {
  testId: string;
  shown: boolean;
  left: number;
  right: number;
}

/** Where each item is: shown in the bar (with its box), or not shown there. */
async function measureBar(page: Page) {
  return page.evaluate((ids) => {
    const bar = document.querySelector<HTMLElement>("[data-testid=status-bar]")!;
    const box = bar.getBoundingClientRect();
    const items: BarItem[] = ids.map((testId) => {
      const el = Array.from(bar.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)).find(
        (e) => e.checkVisibility({ visibilityProperty: true })
      );
      if (!el) return { testId, shown: false, left: 0, right: 0 };
      const r = el.getBoundingClientRect();
      return { testId, shown: true, left: r.left, right: r.right };
    });
    // Every visible item in the bar, also the ones this spec does not name.
    const crossing = Array.from(bar.querySelectorAll<HTMLElement>(".status-bar__item"))
      .filter((el) => el.checkVisibility({ visibilityProperty: true }))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && (r.left < box.left - 0.5 || r.right > box.right + 0.5);
      })
      .map((el) => el.dataset.testid ?? el.textContent?.trim().slice(0, 30) ?? "?");
    return { left: box.left, right: box.right, items, crossing };
  }, ITEMS);
}

/**
 * The host's visible text (#6390): when cut, an element inside draws an
 * ellipsis (a flex box never does) and the end of the name stays visible, as in
 * tabs; the user@ is left to the SSH chip; the full host is in the title.
 */
async function hostCut(page: Page) {
  return page.evaluate((host) => {
    const button = document.querySelector<HTMLElement>(
      "[data-testid=status-bar] [data-testid=monitoring-host]"
    );
    if (!button || !button.checkVisibility({ visibilityProperty: true })) return null;
    if (button.closest("[data-testid=status-bar-overflow-panel]")) return null;
    const parts = Array.from(button.querySelectorAll<HTMLElement>("*"));
    const cutter = parts.find(
      (el) =>
        getComputedStyle(el).textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1
    );
    const style = cutter ? getComputedStyle(cutter) : null;
    const names = [
      button.getAttribute("title"),
      button.getAttribute("aria-label"),
      ...parts.map((e) => e.getAttribute("title")),
    ];
    const text = (button.innerText ?? "").trim();
    return {
      cut: !!cutter,
      ellipsis: !!style && !style.display.includes("flex"),
      // A part that is never clipped holds the end of the name.
      endShown: parts.some((el) => {
        const t = el.textContent ?? "";
        return (
          el.children.length === 0 &&
          t.length >= 6 &&
          host.endsWith(t) &&
          el.scrollWidth <= el.clientWidth + 1 &&
          getComputedStyle(el).textOverflow !== "ellipsis"
        );
      }),
      userShown: text.includes("@"),
      named: names.some((n) => !!n && n.includes(host)),
    };
  }, BUSY_HOST);
}

/** How much of an item shows: 0 in the popover, 1 shortened, 2 whole. */
async function levels(page: Page): Promise<Record<string, number>> {
  return page.evaluate((ids) => {
    const bar = document.querySelector<HTMLElement>("[data-testid=status-bar]")!;
    const out: Record<string, number> = {};
    for (const testId of ids) {
      const el = bar.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      if (!el) continue;
      if (el.closest("[data-testid=status-bar-overflow-panel]")) out[testId] = 0;
      else if (el.closest(".status-bar__slot--compact")) out[testId] = 1;
      else out[testId] = 2;
    }
    return out;
  }, ITEMS);
}

/**
 * Whether an item shows readable text in the bar: a label at least `min` px
 * wide that is not visually hidden. `null` when the item is not in the bar.
 */
async function textShown(page: Page, testId: string, min = 48): Promise<boolean | null> {
  return page.evaluate(
    ({ testId, min }) => {
      const el = document.querySelector<HTMLElement>(
        `[data-testid=status-bar] [data-testid="${testId}"]`
      );
      if (!el || el.closest("[data-testid=status-bar-overflow-panel]")) return null;
      const label = el.querySelector<HTMLElement>(".status-bar__label") ?? el;
      const r = label.getBoundingClientRect();
      return label.checkVisibility({ visibilityProperty: true }) && r.width >= min;
    },
    { testId, min }
  );
}

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: WINDOWS.map((w) => `${name}--${w.width}x${w.height}.png`),
      })),
      null,
      2
    )}\n`
  );
});

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(`status bar at ${size}`, () => {
    test.use({ viewport });

    test("every item fits in the bar or the overflow popover", async ({ page }) => {
      await boot(page);
      await page.screenshot({ path: join(DIR, `bar--${size}.png`) });

      const bar = await measureBar(page);
      expect(bar.crossing, "status items crossing the bar's edge").toEqual([]);

      const host = await hostCut(page);
      if (host?.cut) {
        expect.soft(host.ellipsis, "the cut host shows an ellipsis").toBe(true);
        expect.soft(host.endShown, "the cut host keeps its end (middle cut)").toBe(true);
      }
      if (host) {
        expect.soft(host.named, "the full host is in the tooltip").toBe(true);
        expect.soft(host.userShown, "the host leaves user@ to the SSH chip").toBe(false);
      }

      // Which host and session this is outranks the numbers (#6390 review): the
      // SSH target and the host keep readable text while any metric shows.
      const metricShown = bar.items.some(
        (item) =>
          item.shown && item.testId.startsWith("monitoring-") && item.testId !== "monitoring-host"
      );
      if (metricShown) {
        expect.soft(await textShown(page, "status-bar-ssh"), "SSH target readable").toBe(true);
        expect.soft(await textShown(page, "monitoring-host"), "host readable").toBe(true);
      }
      // Swap and Net leave before CPU, Mem and Disk do.
      const shownIds = new Set(bar.items.filter((i) => i.shown).map((i) => i.testId));
      if (["monitoring-cpu", "monitoring-mem", "monitoring-disk"].some((id) => !shownIds.has(id))) {
        expect.soft(shownIds.has("monitoring-swap"), "swap gone before cpu/mem/disk").toBe(false);
        expect.soft(shownIds.has("monitoring-net"), "net gone before cpu/mem/disk").toBe(false);
      }
      // A schedule that will not run keeps saying so in the bar: its words, or
      // in its short form a warning-coloured icon with a "!" badge.
      const scheduleText = await textShown(page, "schedule-status");
      if (scheduleText === false) {
        const badge = page.locator(
          "[data-testid=status-bar] [data-testid=schedule-status] .status-bar__warning-badge"
        );
        await expect.soft(badge, "the schedule warning keeps a badge").toBeVisible();
        const colours = await page
          .locator("[data-testid=status-bar] [data-testid=schedule-status]")
          .evaluate((el) => {
            const icon = el.querySelector("svg")!;
            const plain = document.querySelector("[data-testid=status-bar]")!;
            return [getComputedStyle(icon).color, getComputedStyle(plain).color];
          });
        expect.soft(colours[0], "the warning icon is not the plain colour").not.toBe(colours[1]);
      }

      // Warnings (a schedule that will not run, Disk 91%) stay in the bar until
      // the session and host themselves leave it; a warning metric outranks a
      // normal one.
      if (shownIds.has("status-bar-ssh") || shownIds.has("monitoring-host")) {
        for (const id of ["schedule-status", "monitoring-disk"]) {
          expect.soft(shownIds.has(id), `${id} (a warning) stays while SSH/host show`).toBe(true);
        }
      }
      if (["monitoring-cpu", "monitoring-mem"].some((id) => shownIds.has(id))) {
        expect.soft(shownIds.has("monitoring-disk"), "Disk 91% outranks normal metrics").toBe(true);
      }
      // A count shrunk to its icon keeps its number, and neutral counts shrink
      // together.
      const counts = await page.evaluate(() =>
        ["services-indicator", "plugins-indicator", "agent-updates-indicator"].map((testId) => {
          const el = document.querySelector<HTMLElement>(
            `[data-testid=status-bar] [data-testid="${testId}"]`
          );
          if (!el || el.closest("[data-testid=status-bar-overflow-panel]")) return null;
          const compact = !!el.closest(".status-bar__slot--compact");
          // What is seen: a short form's label is there for screen readers only.
          const seen = el.cloneNode(true) as HTMLElement;
          if (compact) seen.querySelectorAll(".status-bar__label").forEach((l) => l.remove());
          return { testId, compact, text: (seen.textContent ?? "").trim() };
        })
      );
      const inBar = counts.filter((c) => c !== null);
      for (const count of inBar) {
        expect.soft(count.text, `${count.testId} shows its number`).toMatch(/\d/);
      }
      expect
        .soft(new Set(inBar.map((c) => c.compact)).size, "neutral counts shrink together")
        .toBeLessThanOrEqual(1);

      const hidden = bar.items.filter((item) => !item.shown).map((item) => item.testId);
      const overflow = page.locator("[data-testid=status-bar-overflow]");
      if (hidden.length === 0) {
        await expect(overflow).toHaveCount(0);
        return;
      }
      // What the bar leaves out is behind "+N", where N counts it.
      await expect(overflow).toBeVisible();
      const slots = await page
        .locator("[data-testid=status-bar-overflow-panel] .status-bar__slot")
        .count();
      await expect(overflow).toHaveText(`+${slots}`);
      // "+N" says when it holds a warning.
      const hidesWarning = await page.evaluate(
        () =>
          document.querySelector(
            "[data-testid=status-bar-overflow-panel] [data-status-warning]"
          ) !== null
      );
      if (hidesWarning) {
        await expect
          .soft(overflow, "+N flags a hidden warning")
          .toHaveAttribute("data-warning", "true");
      }
      await overflow.click();
      const panel = page.locator("[data-testid=status-bar-overflow-panel]");
      await expect(panel).toBeVisible();
      for (const testId of hidden) {
        await expect(panel.locator(`[data-testid="${testId}"]`), testId).toBeVisible();
      }
      // The popover sits inside the window, every item in it whole.
      const inside = await panel.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const items = Array.from(el.querySelectorAll<HTMLElement>(".status-bar__item")).filter(
          (item) => {
            const b = item.getBoundingClientRect();
            return b.width > 0 && (b.left < r.left - 0.5 || b.right > r.right + 0.5);
          }
        );
        return {
          inWindow: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
          cut: items.map((item) => item.dataset.testid ?? item.textContent),
        };
      });
      expect(inside.inWindow, "the popover is inside the window").toBe(true);
      // App and build information (the update / branch chip) sits in its own
      // section, apart from the status items.
      const updateHidden = await panel.locator("[data-testid=update-indicator]").count();
      if (updateHidden > 0) {
        await expect
          .soft(
            panel.locator("[data-testid=status-bar-overflow-app] [data-testid=update-indicator]")
          )
          .toHaveCount(1);
      }
      // One item per row, each with words saying what it is, nothing cut.
      const rows = await panel.evaluate((el) =>
        Array.from(
          el.querySelectorAll<HTMLElement>(".status-bar__overflow-list > .status-bar__slot")
        ).map((slot) => {
          const text = (slot.innerText ?? "").trim();
          const cut = Array.from(slot.querySelectorAll<HTMLElement>("*")).some(
            (e) =>
              getComputedStyle(e).textOverflow === "ellipsis" && e.scrollWidth > e.clientWidth + 1
          );
          return { text, height: slot.getBoundingClientRect().height, cut };
        })
      );
      for (const row of rows) {
        expect.soft(row.text, "a popover row names its item").toMatch(/[A-Za-z]{3,}/);
        expect.soft(row.height, `"${row.text}" stays on one row`).toBeLessThanOrEqual(32);
        expect.soft(row.cut, `"${row.text}" is not cut in the popover`).toBe(false);
      }
      expect(inside.cut, "items cut inside the popover").toEqual([]);
      await settle(page);
      await page.screenshot({ path: join(DIR, `overflow--${size}.png`) });

      // Escape closes it and gives focus back to the button.
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(overflow).toBeFocused();
    });
  });
}

test.describe("status bar as the window widens", () => {
  test.use({ viewport: { width: 560, height: 600 } });

  test("a wider window never shows an item less, and room enough collapses nothing", async ({
    page,
  }) => {
    await boot(page);
    let previous: Record<string, number> = {};
    for (const width of [560, 640, 720, 800, 900, 1024, 1152, 1280, 1440, 1600, 1920, 2200]) {
      await page.setViewportSize({ width, height: 600 });
      await settle(page);
      await settle(page);
      const now = await levels(page);
      for (const [testId, level] of Object.entries(now)) {
        expect
          .soft(level, `${testId} at ${width}px shows less than at a narrower width`)
          .toBeGreaterThanOrEqual(previous[testId] ?? 0);
      }
      previous = now;
    }
    // At 2200 there is room for everything whole.
    expect(Object.values(previous).every((level) => level === 2)).toBe(true);
    await expect(page.locator("[data-testid=status-bar-overflow]")).toHaveCount(0);
  });
});
