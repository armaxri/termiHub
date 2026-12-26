/**
 * #9114: the broadcast cues say where typed input goes.
 *
 * Broadcast input goes out only from the source tab. Four shells, router-1 to
 * router-4, broadcast from router-1:
 * - the source focused: its tab badge pairs the Radio with a keyboard, the
 *   targets' badges are the plain Radio, the chip says "Broadcasting";
 * - a target focused: a pane notice says broadcast is typed from router-1 and
 *   that typing here reaches this terminal only, with Type from here and Stop
 *   broadcast; the chip says "Broadcasting from “router-1”";
 * - one target disconnected: its badge is muted and struck through, and the
 *   status-bar pill reads "Broadcast (3/4 connected)"; its menu lists the
 *   source first.
 *
 *
 * #9116: the scope dialog says who receives input for every scope. Four
 * shells, router-3 in a second panel and router-4 not connected, the dialog
 * opened from router-1:
 * - "All terminals in this tab group (3, +1 not connected)": every member
 *   listed, the source first ("Typing here"), router-4 muted;
 * - "All in this panel": only router-1's panel;
 * - "Custom selection…": the check-box rows show each terminal's state.
 *
 * Each at the default and the minimum window, in dark and light, audited for
 * layout. The `broadcast` region is folded by the mock backend.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts broadcast --workers=1`.
 * The shots land in `test-results/screens/broadcast/`.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  boot,
  type ByDesign,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  clickStatusItem,
  id,
  restPointer,
} from "./captureKit";

const STATES = {
  "source-focused":
    "Broadcast runs from router-1 and router-1 is shown: can you tell this is the tab you type in, and which tabs receive it?",
  "target-focused":
    "Broadcast runs from router-1 and router-3 is shown: is it clear that typing here reaches only this terminal, and how to broadcast from here?",
  "target-disconnected":
    "One of four broadcast terminals is not connected: can you tell which one misses the input, and that the broadcast reaches only 3 of 4?",
  "scope-all":
    "Starting a broadcast to the whole tab group with one terminal not connected: can you tell who will receive your typing, and that one will not?",
  "scope-panel":
    "Starting a broadcast to this panel only: can you tell which terminals that covers?",
  "scope-custom":
    "Picking terminals by hand: can you tell which ones are connected before you tick them?",
} as const;

const CAPTURES = new CaptureSet<keyof typeof STATES>("broadcast", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

/** Findings these shots show on purpose. */
const BY_DESIGN: ByDesign[] = [
  {
    kind: "clipped-control",
    match: /terminal-input-tab-/,
    why: "the terminal's keyboard input is a 0px off-screen textarea by design",
  },
  {
    kind: "truncated-text",
    match: /tab-title-head-tab-/,
    why: "four tabs share the strip at the minimum window; titles truncate, the tooltip has the full name",
  },
];

/** Show a tab the way a user does: click it in the strip. */
async function showTab(page: Page, tabId: string): Promise<void> {
  await page.locator(id(`tab-${tabId}`)).click();
  await expect(page.locator(id(`tab-${tabId}`))).toHaveAttribute("aria-selected", "true");
}

/** Open router-1..router-4 and broadcast from router-1 to all. Returns the tab ids. */
async function startBroadcast(page: Page, theme: string): Promise<string[]> {
  await boot(page, { terminal: true }, theme);
  const ids = await page.evaluate(() => {
    const store = window.__visual.store;
    const local = { type: "local", config: {} };
    const tabs = ["router-1", "router-2", "router-3", "router-4"].map(
      (title) =>
        store.getState().addTab(title, "local", local, { contentType: "terminal" }) as string
    );
    return tabs;
  });
  await showTab(page, ids[0]);
  await page.evaluate(
    (tabs) => window.__visual.store.getState().startBroadcast("all", tabs[0], tabs.slice(1)),
    ids
  );
  await expect(page.locator(id(`tab-broadcast-badge-${ids[0]}`))).toHaveAttribute(
    "data-role",
    "source"
  );
  return ids;
}

/** The not-connected session of a failed tab, as the session region reports it. */
const FAILED = {
  status: "failed",
  error: "timed out",
  reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
};

/**
 * Open router-1..router-2 in one panel, router-3 in a second panel and
 * router-4 back in the first, not connected; then open the scope dialog from
 * router-1. Returns the tab ids.
 */
async function openScopeDialog(page: Page, theme: string): Promise<string[]> {
  await boot(page, { terminal: true }, theme);
  const ids = await page.evaluate(() => {
    const s = () => window.__visual.store.getState();
    const local = { type: "local", config: {} };
    const add = (title: string) =>
      s().addTab(title, "local", local, { contentType: "terminal" }) as string;
    const first = add("router-1");
    const second = add("router-2");
    s().splitPanel("horizontal");
    const third = add("router-3");
    return [first, second, third];
  });
  // router-4 joins router-1's panel: show router-1 first so it opens there.
  await showTab(page, ids[0]);
  const fourth = await page.evaluate(
    () =>
      window.__visual.store.getState().addTab(
        "router-4",
        "local",
        { type: "local", config: {} },
        {
          contentType: "terminal",
        }
      ) as string
  );
  ids.push(fourth);
  await page.evaluate(({ tab, failed }) => window.__visual.setSessions({ [tab]: failed }), {
    tab: fourth,
    failed: FAILED,
  });
  await showTab(page, ids[0]);
  await page.evaluate(
    (source) =>
      window.dispatchEvent(
        new CustomEvent("termihub:open-broadcast-scope", { detail: { sourceTabId: source } })
      ),
    ids[0]
  );
  await expect(page.locator(id("broadcast-scope-dialog"))).toBeVisible();
  return ids;
}

/** Choose a scope in the dialog's select by its label. */
async function pickScope(page: Page, label: RegExp): Promise<void> {
  await page.locator(id("broadcast-scope-select")).click();
  await page.getByRole("option", { name: label }).click();
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`broadcast at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("the source is marked and the chip says Broadcasting", async ({ page }) => {
        const ids = await startBroadcast(page, theme);
        for (const target of ids.slice(1)) {
          await expect(page.locator(id(`tab-broadcast-badge-${target}`))).toHaveAttribute(
            "data-role",
            "target"
          );
        }
        await expect(page.locator(id("terminal-view-active-broadcast"))).toHaveText("Broadcasting");
        await expect(page.locator(id("broadcast-target-notice"))).toHaveCount(0);
        await expect(page.locator(".panel--broadcast-source")).toHaveCount(1);
        await restPointer(page);
        await CAPTURES.shoot(page, "source-focused", win, theme, "body", BY_DESIGN);
      });

      test("a focused target says typing here is not broadcast", async ({ page }) => {
        const ids = await startBroadcast(page, theme);
        await showTab(page, ids[2]);
        const notice = page.locator(id("broadcast-target-notice"));
        await expect(notice).toContainText("Broadcast is typed from “router-1”.");
        await expect(notice).toContainText("What you type here goes to this terminal only.");
        await expect(page.locator(id("terminal-view-active-broadcast"))).toHaveText(
          "Broadcasting from “router-1”"
        );
        await expect(page.locator(".panel--broadcast-target")).toHaveCount(1);
        await restPointer(page);
        await CAPTURES.shoot(page, "target-focused", win, theme, "body", BY_DESIGN);
        // Type from here moves the source to this tab.
        await notice.locator(id("broadcast-target-type-here")).click();
        await expect(notice).toHaveCount(0);
        await expect(page.locator(id(`tab-broadcast-badge-${ids[2]}`))).toHaveAttribute(
          "data-role",
          "source"
        );
      });

      test("a disconnected target is muted and the pill shows partial reach", async ({ page }) => {
        const ids = await startBroadcast(page, theme);
        await page.evaluate(
          (tab) =>
            window.__visual.setSessions({
              [tab]: {
                status: "failed",
                error: "timed out",
                reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
              },
            }),
          ids[3]
        );
        await expect(page.locator(id(`tab-broadcast-badge-${ids[3]}`))).toHaveAttribute(
          "data-role",
          "target-offline"
        );
        await expect(page.locator(id("broadcast-status"))).toContainText(
          "Broadcast (3/4 connected)"
        );
        await clickStatusItem(page, "broadcast-status");
        const menu = page.locator(id("broadcast-status-menu"));
        await expect(
          menu.locator('[data-testid^="broadcast-status-target-"]').first()
        ).toHaveAttribute("data-role", "source");
        await expect(menu.locator(id("broadcast-status-scope"))).toHaveText(
          "Scope: All terminals in this tab group"
        );
        await expect(menu).toContainText("Typing here");
        await expect(menu).toContainText("Not connected: input is not sent");
        await restPointer(page);
        await CAPTURES.shoot(page, "target-disconnected", win, theme, "body", BY_DESIGN);
      });

      test("the scope dialog lists every receiver of the tab group (#9116)", async ({ page }) => {
        const ids = await openScopeDialog(page, theme);
        const select = page.locator(id("broadcast-scope-select"));
        await expect(select).toHaveText("All terminals in this tab group (3, +1 not connected)");
        const rows = page.locator(id("broadcast-scope-members")).locator("li");
        await expect(rows).toHaveCount(4);
        await expect(rows.first()).toHaveAttribute("data-role", "source");
        await expect(rows.first()).toContainText("Typing here");
        await expect(page.locator(id(`broadcast-scope-target-${ids[3]}`))).toHaveAttribute(
          "data-connected",
          "false"
        );
        await expect(page.locator(id("broadcast-scope-confirm"))).toHaveText("Start broadcast (3)");
        await restPointer(page);
        await CAPTURES.shoot(page, "scope-all", win, theme, "body", BY_DESIGN);
      });

      test("the panel scope lists only the source's panel (#9116)", async ({ page }) => {
        const ids = await openScopeDialog(page, theme);
        await pickScope(page, /^All in this panel/);
        const rows = page.locator(id("broadcast-scope-members")).locator("li");
        await expect(rows).toHaveCount(3);
        await expect(page.locator(id(`broadcast-scope-target-${ids[2]}`))).toHaveCount(0);
        await expect(page.locator(id("broadcast-scope-confirm"))).toHaveText("Start broadcast (2)");
        await restPointer(page);
        await CAPTURES.shoot(page, "scope-panel", win, theme, "body", BY_DESIGN);
      });

      test("the custom picker shows each terminal's state (#9116)", async ({ page }) => {
        const ids = await openScopeDialog(page, theme);
        await pickScope(page, /^Custom selection/);
        await expect(page.locator(id(`broadcast-scope-target-${ids[3]}`))).toContainText(
          "Not connected"
        );
        await restPointer(page);
        await CAPTURES.shoot(page, "scope-custom", win, theme, "body", BY_DESIGN);
      });
    });
  }
}
