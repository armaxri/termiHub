/**
 * #6660: a menu fits the window. At the minimum window (800x600) the file
 * row menu used to run off the bottom: "Create symlink…" was half visible,
 * Delete could not be seen and nothing showed that the menu scrolls. The
 * shared menu surfaces (ui/Menu.tsx) now keep a margin to the window edge,
 * open on the side with more room, cap their height to the room there and
 * show a "more" cue at an edge that has hidden items.
 *
 * Checked in the rendered app, for the row "…" dropdown and the right-click
 * context menu, on a row near the top and one near the bottom of the list:
 * the menu lies inside the window, every item can be scrolled fully into view
 * inside it, and a menu that scrolls says so.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts menuFit --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "./visualTest";

import { menuLabelLeft } from "./harness/menuLabel";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const WINDOW = { width: 800, height: 600 };
/** The margin a menu keeps to the window edge (Menu.tsx `MENU_COLLISION_PADDING`). */
const EDGE = 8;

test.use({ viewport: WINDOW });

const STAMP = "2026-11-30T09:15:00Z";
/** Files with a Unix mode, so the row menu offers chmod/chown/symlink too. */
const NAMES = Array.from({ length: 40 }, (_, i) => `file-${String(i + 1).padStart(2, "0")}.txt`);
const LISTING = NAMES.map((name) => ({
  name,
  path: `/home/visual/${name}`,
  isDirectory: false,
  size: 1024,
  modified: STAMP,
  permissions: "-rw-r--r--",
  writable: true,
  isSymlink: false,
  symlinkTarget: null,
}));

const SCENARIO: VisualScenario = {
  terminal: true,
  fileListing: true,
  answers: { local_list_dir: LISTING },
};

const MENU = "[role=menu]";
const row = (name: string) => `[data-testid='file-row-${name}']`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot with a local terminal and show its listing in the Files sidebar. */
async function openFiles(page: Page): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
  await page.evaluate(() => {
    window.__visual.store
      .getState()
      .addTab("Shell", "local", { type: "local", config: {} }, { contentType: "terminal" });
  });
  await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      sidebarCollapsed: boolean;
      setSidebarView(view: string): void;
    };
    if (state.sidebarView !== "files" || state.sidebarCollapsed) state.setSidebarView("files");
  });
  await page.locator(row(NAMES[0])).waitFor();
}

/**
 * A rendered row fully inside the window (above the status bar): the lowest
 * one, or the one nearest the middle, where a long menu fits neither below
 * nor above it.
 */
async function visibleRow(page: Page, where: "lowest" | "middle"): Promise<string> {
  const name = await page.evaluate(
    ({ names, bottom, where }) => {
      let best: string | null = null;
      let bestScore = Infinity;
      for (const n of names) {
        const el = document.querySelector(`[data-testid='file-row-${n}']`);
        const r = el?.getBoundingClientRect();
        if (!r || r.height === 0 || r.top <= 0 || r.bottom > bottom) continue;
        const score =
          where === "lowest" ? -r.top : Math.abs(r.top + r.height / 2 - window.innerHeight / 2);
        if (score < bestScore) {
          bestScore = score;
          best = n;
        }
      }
      return best;
    },
    { names: NAMES, bottom: WINDOW.height - 30, where }
  );
  if (!name) throw new Error("no row is visible");
  return name;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the menu's scrollport lies and whether it scrolls. */
async function menuState(menu: Locator) {
  return menu.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const clipTop = r.top + parseFloat(style.borderTopWidth);
    const clipBottom = r.bottom - parseFloat(style.borderBottomWidth);
    /** The cue's box toward `dir` while it shows, else null. */
    const cueBox = (dir: string) => {
      const node = el.querySelector(`[data-scroll-cue=${dir}]`);
      if (!node) return null;
      const s = getComputedStyle(node);
      const b = node.getBoundingClientRect();
      const shown = s.display !== "none" && s.visibility !== "hidden" && b.height > 0;
      return shown ? { top: b.top, bottom: b.bottom } : null;
    };
    const up = cueBox("up");
    const down = cueBox("down");
    return {
      box: { x: r.left, y: r.top, width: r.width, height: r.height },
      clipTop,
      clipBottom,
      scrolls: el.scrollHeight > el.clientHeight + 1,
      atTop: el.scrollTop <= 1,
      cueUp: up !== null,
      cueDown: down !== null,
      // The rows a showing cue covers are not visible: the cue's edge bounds them.
      visibleTop: up ? up.bottom : clipTop,
      visibleBottom: down ? down.top : clipBottom,
    };
  });
}

/**
 * The menu lies inside the window, every item can be brought fully into view
 * inside it, and a menu with hidden items shows a cue toward them.
 */
async function expectFits(page: Page, label: string): Promise<Box> {
  const menu = page.locator(MENU).first();
  await menu.waitFor();
  await settle(page);
  const start = await menuState(menu);
  const { box } = start;
  expect(box.y, `${label}: menu top inside the window`).toBeGreaterThanOrEqual(EDGE - 0.5);
  expect(box.y + box.height, `${label}: menu bottom inside the window`).toBeLessThanOrEqual(
    WINDOW.height - EDGE + 0.5
  );
  expect(box.x, `${label}: menu left inside the window`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${label}: menu right inside the window`).toBeLessThanOrEqual(
    WINDOW.width
  );

  // A menu that scrolls says so at the edge with hidden items.
  expect(start.atTop, `${label}: opens scrolled to the top`).toBe(true);
  expect(start.cueUp, `${label}: no "more above" cue at the top`).toBe(false);
  expect(start.cueDown, `${label}: "more below" cue shows when items are hidden`).toBe(
    start.scrolls
  );

  const items = menu.locator("[role=menuitem]");
  const count = await items.count();
  expect(count, `${label}: the menu has items`).toBeGreaterThan(5);
  for (let i = 0; i < count; i++) {
    const item = items.nth(i);
    await item.evaluate((el) => el.scrollIntoView({ block: "nearest" }));
    await settle(page);
    const ib = await item.boundingBox();
    const now = await menuState(menu);
    const name = (await item.textContent())?.trim();
    expect(ib, `${label}: item ${name} has a box`).not.toBeNull();
    expect(ib!.y, `${label}: ${name} top visible in the menu`).toBeGreaterThanOrEqual(
      now.visibleTop - 0.5
    );
    expect(ib!.y + ib!.height, `${label}: ${name} bottom visible in the menu`).toBeLessThanOrEqual(
      now.visibleBottom + 0.5
    );
    expect(ib!.y + ib!.height, `${label}: ${name} inside the window`).toBeLessThanOrEqual(
      WINDOW.height
    );
  }
  // Scrolled to the end, the cue flips: hidden items now lie above.
  const end = await menuState(menu);
  if (start.scrolls) {
    expect(end.cueUp, `${label}: "more above" cue at the end`).toBe(true);
    expect(end.cueDown, `${label}: no "more below" cue at the end`).toBe(false);
  }
  return box;
}

/**
 * #8978: the menu shows every row at once, without scrolling, and the Close
 * rows lie fully inside it. The terminal-tab menus must fit the minimum window
 * whole: three text-size rows had pushed Close others / Close all below the
 * fold, so closing a tab meant scrolling a context menu.
 */
async function expectWhole(page: Page, label: string, closeIds: string[]): Promise<void> {
  const menu = page.locator(MENU).first();
  const { scrollHeight, clientHeight } = await menu.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));
  expect(
    scrollHeight,
    `${label}: fits at 800x600 without scrolling (rows ${scrollHeight}px, room ${clientHeight}px)`
  ).toBeLessThanOrEqual(clientHeight + 1);
  const mb = (await menu.boundingBox())!;
  for (const id of closeIds) {
    const ib = await page.locator(`${MENU} [data-testid='${id}']`).boundingBox();
    expect(ib, `${label}: ${id} is shown`).not.toBeNull();
    expect(ib!.y + ib!.height, `${label}: ${id} inside the menu`).toBeLessThanOrEqual(
      mb.y + mb.height + 0.5
    );
  }
}

async function shoot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(SCREENS, "menu-fit", `${name}--800x600.png`) });
}

test.describe("menus fit the minimum window (#6660)", () => {
  test("the row … menu near the top of the list", async ({ page }) => {
    await openFiles(page);
    const name = NAMES[0];
    await page.locator(row(name)).hover();
    await page.locator(`[data-testid='file-row-menu-${name}']`).click();
    await expectFits(page, "row menu, top row");
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "row-menu-top");
  });

  test("the row … menu near the bottom of the window", async ({ page }) => {
    await openFiles(page);
    const name = await visibleRow(page, "lowest");
    await page.locator(row(name)).hover();
    await page.locator(`[data-testid='file-row-menu-${name}']`).click();
    await expectFits(page, "row menu, bottom row");
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "row-menu-bottom");
  });

  test("the row … menu in the middle of the window scrolls and says so", async ({ page }) => {
    await openFiles(page);
    const name = await visibleRow(page, "middle");
    await page.locator(row(name)).hover();
    await page.locator(`[data-testid='file-row-menu-${name}']`).click();
    await expectFits(page, "row menu, middle row");
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "row-menu-middle");
  });

  test("the right-click menu in the middle of the window", async ({ page }) => {
    await openFiles(page);
    await page.locator(row(await visibleRow(page, "middle"))).click({ button: "right" });
    await expectFits(page, "context menu, middle row");
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "context-menu-middle");
  });

  test("the right-click menu near the top of the list", async ({ page }) => {
    await openFiles(page);
    await page.locator(row(NAMES[0])).click({ button: "right" });
    await expectFits(page, "context menu, top row");
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "context-menu-top");
  });

  test("the right-click menu near the bottom opens above the pointer", async ({ page }) => {
    await openFiles(page);
    const target = page.locator(row(await visibleRow(page, "lowest")));
    const rb = (await target.boundingBox())!;
    const pointerY = rb.y + rb.height / 2;
    await target.click({ button: "right", position: { x: 20, y: rb.height / 2 } });
    const box = await expectFits(page, "context menu, bottom row");
    // More room above the pointer than below: the menu grows upward from it.
    expect(box.y + box.height, "the menu ends at the pointer").toBeLessThanOrEqual(pointerY + 2);
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "context-menu-bottom");
  });
});

/**
 * #7061: every tab kind's right-click menu offers the same tab-management
 * items. Each kind's tab is opened before a terminal, so "Close others" and
 * "Close tabs to the right" both apply; the menu must fit the minimum window
 * and is captured per kind.
 */
const TAB_KINDS: Array<{ name: string; open: string }> = [
  { name: "terminal", open: "terminal" },
  { name: "settings", open: "settings" },
  { name: "log-viewer", open: "log-viewer" },
  { name: "editor", open: "editor" },
  { name: "editor-file", open: "editor-file" },
  { name: "network-tool", open: "network-tool" },
  { name: "file-browser", open: "file-browser" },
  { name: "remote-desktop", open: "remote-desktop" },
];

const SHARED_TAB_ITEMS = [
  "tab-context-rename",
  "tab-context-move-right",
  // Every destination is a row of "Move to ▸" (#9916).
  "tab-context-move-to",
  "tab-context-set-color",
  "tab-context-close",
  "tab-context-close-others",
  "tab-context-close-right",
];

/** Boot, open one tab of `kind` and a terminal to its right; return the kind's tab id. */
async function openTabKind(
  page: Page,
  kind: string,
  scenario: VisualScenario = SCENARIO
): Promise<string> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
  await page.evaluate((k) => {
    const store = window.__visual.store.getState() as unknown as {
      addTab(t: string, c: string, cfg: unknown, o: { contentType: string }): string;
      openSettingsTab(): void;
      openLogViewerTab(): void;
      openScratchEditorTab(title: string, fileName: string, content: string): void;
      openEditorTab(path: string, isRemote: boolean): void;
      openNetworkDiagnosticTab(tool: string): void;
    };
    switch (k) {
      case "terminal":
        store.addTab("Shell", "local", { type: "local", config: {} }, { contentType: "terminal" });
        break;
      case "settings":
        store.openSettingsTab();
        break;
      case "log-viewer":
        store.openLogViewerTab();
        break;
      case "editor":
        store.openScratchEditorTab("notes.txt", "notes.txt", "hello");
        break;
      case "editor-file":
        store.openEditorTab("/home/visual/project/notes.txt", false);
        break;
      case "network-tool":
        store.openNetworkDiagnosticTab("ping");
        break;
      case "file-browser":
        store.addTab(
          "files.example",
          "ftp",
          { type: "ftp", config: { host: "files.example", port: 21 } },
          { contentType: "file-browser" }
        );
        break;
      case "remote-desktop":
        store.addTab(
          "desk.example",
          "rdp",
          { type: "rdp", config: { host: "desk.example", port: 3389, username: "ana" } },
          { contentType: "remote-desktop" }
        );
        break;
    }
  }, kind);
  // The opened tab is the active one: read its id from the strip.
  const tab = page.locator("[role=tab][aria-selected=true]");
  await expect(tab).toHaveCount(1);
  const testId = (await tab.getAttribute("data-testid")) ?? "";
  await page.evaluate(() => {
    const store = window.__visual.store.getState() as unknown as {
      addTab(t: string, c: string, cfg: unknown, o: { contentType: string }): string;
    };
    store.addTab("Right", "local", { type: "local", config: {} }, { contentType: "terminal" });
  });
  await expect(page.locator("[role=tab]")).toHaveCount(2);
  return testId.replace(/^tab-/, "");
}

test.describe("every tab kind offers the shared tab menu (#7061)", () => {
  for (const { name, open } of TAB_KINDS) {
    test(`the ${name} tab's menu`, async ({ page }) => {
      const tabId = await openTabKind(page, open);
      expect(tabId, `${name}: a tab was opened`).not.toBe("");
      await page.locator(`[data-testid='tab-${tabId}']`).click({ button: "right" });
      await expectFits(page, `${name} tab menu`);
      if (name === "terminal") {
        await expectWhole(page, "terminal tab menu", [
          "tab-context-close",
          "tab-context-close-others",
          "tab-context-close-right",
          "tab-context-close-all",
        ]);
      }
      for (const id of SHARED_TAB_ITEMS) {
        await expect(page.locator(`[data-testid='${id}']`), `${name}: ${id}`).toHaveCount(1);
      }
      // An editor tab on a file says where it is (#9234); a scratch buffer has no path.
      for (const id of ["tab-context-reveal-in-file-browser", "tab-context-copy-path"]) {
        await expect(page.locator(`[data-testid='${id}']`), `${name}: ${id}`).toHaveCount(
          name === "editor-file" ? 1 : 0
        );
      }
      const terminalOnly = page.locator("[data-testid='tab-context-clear']");
      await expect(terminalOnly, `${name}: terminal items`).toHaveCount(
        name === "terminal" ? 1 : 0
      );
      if (name === "terminal") {
        // A local shell is ended, not disconnected (#7077).
        await expect(page.locator("[data-testid='tab-context-disconnect']")).toHaveText(
          "End session"
        );
      }
      await page
        .locator(MENU)
        .first()
        .evaluate((el) => el.scrollTo({ top: 0 }));
      await settle(page);
      await shoot(page, `tab-menu-${name}`);
    });
  }
});

/**
 * #9916: a split, a second window and a remembered closed tab each used to add
 * a row to the tab menu, and together pushed Close others / Close all off the
 * minimum window. The destinations share one "Move to ▸" row, so the menu
 * still fits whole, and the submenu lists them all inside the window.
 */
test.describe("the tab menu fits with a split, two windows and a closed tab (#9916)", () => {
  test("Close all stays in view; Move to ▸ holds every destination", async ({ page }) => {
    const tabId = await openTabKind(page, "terminal", {
      ...SCENARIO,
      windows: [
        { label: "main", tabCount: 3, activeTabTitle: "Shell" },
        { label: "win-2", tabCount: 1, activeTabTitle: "deploy" },
      ],
    });
    await page.evaluate(() => {
      const store = window.__visual.store;
      const local = { type: "local", config: {} };
      const left = (store.getState().getAllPanels() as { id: string }[])[0].id;
      store.getState().splitPanel("horizontal");
      const right = (store.getState().getAllPanels() as { id: string }[])[1].id;
      store.getState().addTab("logs", "local", local, { contentType: "terminal", panelId: right });
      // A closed tab is remembered, so the menu offers Reopen closed tab.
      const gone = store.getState().addTab("scratch", "local", local, {
        contentType: "terminal",
        panelId: left,
      }) as string;
      store.getState().closeTab(gone, left);
    });
    await page.locator(`[data-testid='tab-${tabId}']`).click({ button: "right" });
    await expectFits(page, "split tab menu");
    await expect(page.locator(`${MENU} [data-testid='tab-context-reopen-closed']`)).toHaveCount(1);
    await expectWhole(page, "split tab menu", [
      "tab-context-close",
      "tab-context-close-others",
      "tab-context-close-right",
      "tab-context-close-all",
    ]);
    await shoot(page, "tab-menu-terminal-split-two-windows");

    await page.locator("[data-testid='tab-context-move-to']").hover();
    const submenu = page.locator("[data-testid='tab-context-move-to-submenu']");
    await submenu.waitFor();
    await settle(page);
    for (const id of [
      "tab-context-move-new-panel",
      "tab-context-move-group-new",
      "tab-context-move-new-window",
      "tab-context-move-window-win-2",
      "tab-context-move-all-window",
    ]) {
      await expect(submenu.locator(`[data-testid='${id}']`), id).toHaveCount(1);
    }
    await expect(submenu.locator("[data-testid^='tab-context-move-panel-']")).toContainText(
      "Right panel"
    );
    const box = (await submenu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(WINDOW.width);
    expect(box.y + box.height).toBeLessThanOrEqual(WINDOW.height);
    await shoot(page, "tab-menu-move-to");
  });
});

/** The open menu's tab items (#7928), in order. */
async function tabItemIds(page: Page): Promise<string[]> {
  return page
    .locator(`${MENU} [data-testid^='tab-context-']`)
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid") ?? ""));
}

test.describe("both terminal-tab menus show one item list (#7928)", () => {
  test("the in-terminal menu", async ({ page }) => {
    // The context menu, not Quick Copy/Paste, on a right-click in the terminal.
    const tabId = await openTabKind(page, "terminal", {
      ...SCENARIO,
      settingsOverrides: { rightClickBehavior: "contextMenu" },
    });
    await page.locator(`[data-testid='tab-${tabId}']`).click();
    await page.locator(`[data-testid='tab-${tabId}']`).click({ button: "right" });
    await expect(page.locator(MENU)).toHaveCount(1);
    const fromTab = await tabItemIds(page);
    await page.keyboard.press("Escape");
    await expect(page.locator(MENU)).toHaveCount(0);

    await page
      .locator(`[data-testid='terminal-context-trigger-${tabId}']`)
      .click({ button: "right", position: { x: 200, y: 150 } });
    await expectFits(page, "terminal menu");
    await expectWhole(page, "terminal menu", ["tab-context-close"]);
    const fromTerminal = await tabItemIds(page);
    // The strip's move items and bulk closes are the only ones left out.
    const stripOnly = /^tab-context-(move-|close-(others|right|all)$|focus-|stop-automation$)/;
    expect(fromTerminal).toEqual(fromTab.filter((id) => !stripOnly.test(id)));
    await expect(page.locator("[data-testid='terminal-context-paste']")).toHaveCount(1);
    // A live terminal takes input: Paste is on (#9117).
    await expect(page.locator("[data-testid='terminal-context-paste']")).not.toHaveAttribute(
      "data-disabled"
    );
    await expect(page.locator("[data-testid='tab-context-output']")).toHaveText("Output");
    // The on/off row's check box takes the icon's place: its label starts in
    // the same column as a command row's (#8367).
    expect(await menuLabelLeft(page, "tab-context-horizontal-scroll")).toBeCloseTo(
      await menuLabelLeft(page, "tab-context-clear"),
      0
    );
    await page
      .locator(MENU)
      .first()
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await settle(page);
    await shoot(page, "terminal-menu");
  });
});

const ESC = "\x1b";
const BEL = "\x07";
const osc133 = (body: string) => `${ESC}]133;${body}${BEL}`;
const NOTES_PATH = "/home/visual/notes.txt";

/**
 * #9938: open the in-terminal menu on a file path in the terminal's second
 * row. `marked` prints the row as the output of a finished `ls` the shell hook
 * marked; `select` selects the first row's text before the right-click.
 */
async function openTerminalMenuOnPath(
  page: Page,
  { select, marked }: { select: boolean; marked: boolean }
): Promise<string> {
  const tabId = await openTabKind(page, "terminal", {
    ...SCENARIO,
    settingsOverrides: { rightClickBehavior: "contextMenu" },
  });
  await page.locator(`[data-testid='tab-${tabId}']`).click();
  const trigger = page.locator(`[data-testid='terminal-context-trigger-${tabId}']`);
  await trigger.locator(".xterm-screen").waitFor();
  const text = marked
    ? `${osc133("A")}$ ${osc133("B")}ls\r\n${osc133("C")}${NOTES_PATH}\r\n${osc133("D;0")}` +
      `${osc133("A")}$ ${osc133("B")}`
    : `$ ls\r\n${NOTES_PATH}\r\n$ `;
  await page.evaluate(
    async ([id, data]) => {
      const content = window.__visual.store.getState().tabContent as unknown as Record<
        string,
        { sessionId?: string }
      >;
      const session = content[id]?.sessionId;
      if (!session) throw new Error(`tab ${id} has no session`);
      // UTF-8 safe base64 of the printed text.
      const bytes = new TextEncoder().encode(data);
      let bin = "";
      bytes.forEach((b) => (bin += String.fromCharCode(b)));
      await window.__visual.emit("terminal-output", { session_id: session, data: btoa(bin) });
    },
    [tabId, text]
  );
  await settle(page);
  // The rows are laid out by height: row n spans [top + n*h, top + (n+1)*h).
  const rowY = async (row: number) =>
    trigger.locator(".xterm-screen").evaluate((el, n) => {
      const r = el.getBoundingClientRect();
      const rows = el.closest(".xterm")?.querySelectorAll(".xterm-rows > div").length ?? 0;
      const h = rows > 0 ? r.height / rows : 17;
      return { x: r.left, y: r.top + h * (n + 0.5) };
    }, row);
  if (select) {
    // Select all through the menu itself: a mouse drag over xterm is timing-bound.
    const first = await rowY(0);
    await page.mouse.click(first.x + 30, first.y, { button: "right" });
    await page.locator("[data-testid='terminal-context-select-all']").click();
    await expect(page.locator(MENU)).toHaveCount(0);
  }
  await page.evaluate(
    ([id, path]) => {
      window.__visual.hoverTerminalLink(id, {
        uri: path,
        text: path,
        file: { path, kind: "file" },
      });
    },
    [tabId, NOTES_PATH]
  );
  const second = await rowY(1);
  await page.mouse.click(second.x + 30, second.y, { button: "right" });
  await page.locator(MENU).first().waitFor();
  return tabId;
}

test.describe("the terminal-tab menus fit the minimum window whole (#8978)", () => {
  test("the in-terminal menu on a file path", async ({ page }) => {
    const tabId = await openTabKind(page, "terminal", {
      ...SCENARIO,
      settingsOverrides: { rightClickBehavior: "contextMenu" },
    });
    await page.locator(`[data-testid='tab-${tabId}']`).click();
    // A path under the pointer adds Open file, Reveal in file browser, Copy path.
    await page.evaluate((id) => {
      window.__visual.hoverTerminalLink(id, {
        uri: "/home/visual/notes.txt",
        text: "/home/visual/notes.txt",
        file: { path: "/home/visual/notes.txt", kind: "file" },
      });
    }, tabId);
    await page
      .locator(`[data-testid='terminal-context-trigger-${tabId}']`)
      .click({ button: "right", position: { x: 200, y: 150 } });
    await expect(page.locator("[data-testid='terminal-context-open-file']")).toHaveCount(1);
    // Reveal and Copy path sit in Path ▸ (#9938).
    await expect(page.locator("[data-testid='terminal-context-path']")).toHaveCount(1);
    // Copy path leads; the off Copy selection row stays out, so it fits (#9864).
    await expect(page.locator("[data-testid='terminal-context-copy-selection']")).toHaveCount(0);
    await expectFits(page, "terminal menu on a path");
    await expectWhole(page, "terminal menu on a path", ["tab-context-close"]);
    await shoot(page, "terminal-menu-path");
  });

  // #9938: a path under the pointer with text selected, and a path inside a
  // marked command's output (with and without a selection), still fit whole.
  for (const { name, select, marked } of [
    { name: "path-selection", select: true, marked: false },
    { name: "path-command", select: false, marked: true },
    { name: "path-command-selection", select: true, marked: true },
  ]) {
    test(`the in-terminal menu on a ${name.replace(/-/g, ", ")}`, async ({ page }) => {
      const tabId = await openTerminalMenuOnPath(page, { select, marked });
      await expect(page.locator("[data-testid='terminal-context-open-file']")).toHaveCount(1);
      // Without a selection a macOS right-click still selects the word under
      // it (xterm), so only the selected cases pin the Copy selection row.
      if (select) {
        await expect(page.locator("[data-testid='terminal-context-copy-selection']")).toHaveCount(
          1
        );
      }
      // The path leads; a marked command's rows move into Output ▸.
      await expect(page.locator("[data-testid='terminal-context-path']")).toHaveCount(1);
      await expect(page.locator("[data-testid='terminal-context-copy-output']")).toHaveCount(0);
      expect(tabId).not.toBe("");
      await expectFits(page, `terminal menu on a ${name}`);
      await expectWhole(page, `terminal menu on a ${name}`, ["tab-context-close"]);
      await page
        .locator(MENU)
        .first()
        .evaluate((el) => el.scrollTo({ top: 0 }));
      await settle(page);
      await shoot(page, `terminal-menu-${name}`);

      // Every folded row stays one submenu away.
      const [trigger, rows] = marked
        ? [
            "tab-context-output",
            [
              "tab-context-copy",
              "tab-context-save",
              "tab-context-open-in-editor",
              "terminal-context-copy-output",
              "terminal-context-select-output",
              "tab-context-copy-last-output",
              "tab-context-select-last-output",
            ],
          ]
        : [
            "terminal-context-path",
            ["terminal-context-reveal-in-file-browser", "terminal-context-copy-path"],
          ];
      await page.locator(`[data-testid='${trigger}']`).click();
      const sub = page.locator(`[data-testid='${trigger}-submenu']`);
      await expect(sub).toBeVisible();
      const ids = await sub
        .locator("[role=menuitem]")
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
      expect(ids).toEqual(rows);
      if (marked) {
        await expect(sub.locator("[data-testid='terminal-context-copy-output']")).toContainText(
          "Copy this command's output"
        );
        await expect(
          sub.locator("[data-testid='terminal-context-copy-output']")
        ).not.toHaveAttribute("aria-disabled", "true");
      }
      const box = (await sub.boundingBox())!;
      expect(box.y + box.height, "the submenu inside the window").toBeLessThanOrEqual(
        WINDOW.height
      );
      expect(box.x + box.width, "the submenu inside the window").toBeLessThanOrEqual(WINDOW.width);
      await shoot(page, `terminal-menu-${name}-submenu`);
    });
  }

  test("Text size ▸ holds bigger, smaller and reset", async ({ page }) => {
    const tabId = await openTabKind(page, "terminal");
    await page.locator(`[data-testid='tab-${tabId}']`).click({ button: "right" });
    await page.locator("[data-testid='tab-context-text-size']").click();
    const sub = page.locator("[data-testid='tab-context-text-size-submenu']");
    await expect(sub).toBeVisible();
    const rows = await sub
      .locator("[role=menuitem]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
    expect(rows).toEqual([
      "tab-context-text-bigger",
      "tab-context-text-smaller",
      "tab-context-text-reset",
    ]);
    // Nothing to reset while the tab follows the setting.
    await expect(sub.locator("[data-testid='tab-context-text-reset']")).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    const box = (await sub.boundingBox())!;
    expect(box.y + box.height, "the submenu inside the window").toBeLessThanOrEqual(WINDOW.height);
    expect(box.x + box.width, "the submenu inside the window").toBeLessThanOrEqual(WINDOW.width);
    await shoot(page, "tab-menu-text-size");
  });

  test("Session ▸ holds broadcast, logging and recording, as the … menu words them (#9750)", async ({
    page,
  }) => {
    const tabId = await openTabKind(page, "terminal");
    await page.locator(`[data-testid='tab-${tabId}']`).click({ button: "right" });
    await page.locator("[data-testid='tab-context-session']").click();
    const sub = page.locator("[data-testid='tab-context-session-submenu']");
    await expect(sub).toBeVisible();
    const rows = await sub
      .locator("[role=menuitem], [role=menuitemcheckbox]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
    expect(rows).toEqual(["tab-context-broadcast", "tab-context-logging", "tab-context-record"]);
    await expect(sub.locator("[data-testid='tab-context-broadcast']")).toContainText(
      "Start broadcasting input…"
    );
    await expect(sub.locator("[data-testid='tab-context-logging']")).toContainText(
      "Log session output"
    );
    await expect(sub.locator("[data-testid='tab-context-record']")).toContainText(
      "Start recording in Shell"
    );
    // Every row with a key shows it, as in the "…" menu (#6524).
    await expect(
      sub.locator("[data-testid='tab-context-broadcast'] .ui-menu__shortcut")
    ).not.toHaveText("");
    const box = (await sub.boundingBox())!;
    expect(box.y + box.height, "the submenu inside the window").toBeLessThanOrEqual(WINDOW.height);
    expect(box.x + box.width, "the submenu inside the window").toBeLessThanOrEqual(WINDOW.width);
    await shoot(page, "tab-menu-session");
  });

  test("Output ▸ holds Copy all, Save to file…, Open in editor and the last command's rows (#9862)", async ({
    page,
  }) => {
    const tabId = await openTabKind(page, "terminal");
    await page.locator(`[data-testid='tab-${tabId}']`).click({ button: "right" });
    await page.locator("[data-testid='tab-context-output']").click();
    const sub = page.locator("[data-testid='tab-context-output-submenu']");
    await expect(sub).toBeVisible();
    const rows = await sub
      .locator("[role=menuitem]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
    expect(rows).toEqual([
      "tab-context-copy",
      "tab-context-save",
      "tab-context-open-in-editor",
      "tab-context-copy-last-output",
      "tab-context-select-last-output",
    ]);
    await expect(sub.locator("[data-testid='tab-context-copy']")).toHaveText("Copy all");
    await expect(sub.locator("[data-testid='tab-context-save']")).toHaveText("Save to file…");
    await expect(sub.locator("[data-testid='tab-context-open-in-editor']")).toHaveText(
      "Open in editor"
    );
    // This shell sends no command marks: the last command's rows are off and
    // say how to get them.
    for (const [id, label] of [
      ["tab-context-copy-last-output", "Copy last command output"],
      ["tab-context-select-last-output", "Select last command output"],
    ]) {
      const row = sub.locator(`[data-testid='${id}']`);
      await expect(row).toContainText(label);
      await expect(row).toHaveAttribute("aria-disabled", "true");
      await expect(row).toContainText(
        "Turn on the shell hook for this connection, or for new sessions in Settings ▸ Terminal."
      );
    }
    const box = (await sub.boundingBox())!;
    expect(box.y + box.height, "the submenu inside the window").toBeLessThanOrEqual(WINDOW.height);
    expect(box.x + box.width, "the submenu inside the window").toBeLessThanOrEqual(WINDOW.width);
    await shoot(page, "tab-menu-output");
  });
});
