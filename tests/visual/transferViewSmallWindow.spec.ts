/**
 * #9054: at 800x600 the stacked transfer panes showed one file row each, under
 * about five rows of controls, while the File browser stayed open beside them
 * with the same local listing.
 *
 * - In a window too narrow for the sidebar beside two side-by-side panes, the
 *   transfer view takes the sidebar's place: the sidebar becomes the drawer
 *   the activity bar opens (#8770), and the panes sit side by side, each
 *   showing at least {@link MIN_ROWS} of the fixture's {@link ENTRY_COUNT} rows.
 * - Where the view still stacks the panes (here: beside an empty split at
 *   1280x800 with the sidebar open), each pane drops the controls it does not
 *   need: the local pane's "Local" heading goes, and the path bar and the
 *   Back / Forward / Up / Refresh row share one line, so each pane still shows
 *   at least {@link MIN_ROWS} rows. The search folds to the shared search's
 *   icon at the end of that line until it is used (#9061), one more row each.
 *
 * Screenshots land in screens/transfer-view-small-window/ for human review.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts transferViewSmallWindow --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const tid = (page: Page, id: string) => page.locator(`[data-testid="${id}"]`);

/** Entries each pane lists: more than either pane can show at once. */
const ENTRY_COUNT = 14;
/** The fewest rows each pane must show whole. */
const MIN_ROWS = 6;

function entries(dir: string, stem: string) {
  return Array.from({ length: ENTRY_COUNT }, (_, i) => {
    const isDirectory = i < 4;
    const name = isDirectory ? `${stem}-dir-${i}` : `${stem}-${String(i).padStart(2, "0")}.log`;
    return {
      name,
      path: `${dir}/${name}`,
      isDirectory,
      size: isDirectory ? 0 : 1_000 + i * 37,
      modified: "2026-12-26T03:11:24Z",
      permissions: isDirectory ? "drwxr-xr-x" : "-rw-r--r--",
      writable: true,
    };
  });
}

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  answers: {
    local_list_dir: entries("/home/visual", "local"),
    session_list_files: entries("/srv/app", "remote"),
    session_supports_transfer_queue: true,
    session_keeps_raw_names: false,
  },
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await settle(page);
  const file = join(SCREENS, "transfer-view-small-window", `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(name, { path: file, contentType: "image/png" });
}

/**
 * Open the File browser in the sidebar, then the transfer view paired with an
 * SSH session; `split` adds an empty panel beside it, which takes the focus.
 */
async function openPaired(page: Page, split = false): Promise<void> {
  await page.addInitScript((sc) => {
    window.__VISUAL_SCENARIO__ = sc;
  }, SCENARIO);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.evaluate((withSplit) => {
    const store = window.__visual.store as unknown as {
      getState(): {
        tabContent: Record<string, unknown>;
        setSidebarView(view: string): void;
        sidebarView: string;
        sidebarCollapsed: boolean;
        splitPanel(direction: "horizontal"): void;
        openTransferViewTab(meta: {
          remoteTabId: string | null;
          localPath?: string;
          remotePath?: string;
        }): void;
      };
      setState(patch: Record<string, unknown>): void;
    };
    store.setState({ sidebarView: "files", sidebarCollapsed: false });
    store.setState({
      tabContent: {
        ...store.getState().tabContent,
        "tab-ssh": {
          id: "tab-ssh",
          sessionId: "s1",
          title: "files.example.com",
          connectionType: "ssh",
          contentType: "terminal",
          config: { type: "ssh", config: { host: "files.example.com" } },
        },
      },
    });
    store.getState().openTransferViewTab({
      remoteTabId: "tab-ssh",
      localPath: "/home/visual",
      remotePath: "/srv/app",
    });
    if (withSplit) store.getState().splitPanel("horizontal");
  }, split);
  await tid(page, "transfer-pane-remote-row-remote-dir-0").waitFor();
  await tid(page, "transfer-pane-local-row-local-dir-0").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

/** How many of a pane's rows its list shows whole. */
async function wholeRows(page: Page, side: "local" | "remote"): Promise<number> {
  return tid(page, `transfer-pane-${side}-list`).evaluate((list) => {
    const box = list.getBoundingClientRect();
    return Array.from(list.querySelectorAll(".transfer-pane__row")).filter((row) => {
      const r = row.getBoundingClientRect();
      return r.height > 0 && r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5;
    }).length;
  });
}

/** Each pane shows at least {@link MIN_ROWS} rows, and stays inside the window. */
async function expectRowsPerPane(page: Page): Promise<void> {
  const viewport = page.viewportSize()!;
  for (const side of ["local", "remote"] as const) {
    expect(await wholeRows(page, side), `${side} pane shows ${MIN_ROWS}+ rows`).toBeGreaterThan(
      MIN_ROWS - 1
    );
    const pane = (await tid(page, `transfer-pane-${side}`).boundingBox())!;
    expect(pane.x + pane.width, `${side} pane inside the window`).toBeLessThanOrEqual(
      viewport.width + 1
    );
    expect(pane.y + pane.height, `${side} pane inside the window`).toBeLessThanOrEqual(
      viewport.height + 1
    );
  }
}

/** Whether the remote pane sits beside the local one (not below it). */
async function sideBySide(page: Page): Promise<boolean> {
  const local = (await tid(page, "transfer-pane-local").boundingBox())!;
  const remote = (await tid(page, "transfer-pane-remote").boundingBox())!;
  return remote.x >= local.x + local.width - 1 && Math.abs(remote.y - local.y) < 1;
}

test("an 800x600 window gives the transfer view the sidebar's room (#9054)", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await openPaired(page);

  // The File browser is not drawn beside the view; the panes sit side by side.
  await expect(page.locator(".sidebar")).toHaveCount(0);
  expect(await sideBySide(page), "the panes sit side by side").toBe(true);
  await expectRowsPerPane(page);
  await shot(page, testInfo, "800x600");

  // The activity bar still opens the File browser, as a drawer over the view.
  await tid(page, "activity-bar-file-browser").click();
  await expect(tid(page, "sidebar-drawer")).toBeVisible();
  // #9875: the drawer's placeholder is no dead end: this computer is one click away.
  await expect(
    tid(page, "sidebar-drawer").locator('[data-testid="file-browser-placeholder-browse-local"]')
  ).toHaveText("Browse this computer");
  await shot(page, testInfo, "800x600-drawer");
  await page.keyboard.press("Escape");
  await expect(tid(page, "sidebar-drawer")).toHaveCount(0);
});

test("a 1280x800 window keeps the sidebar beside the side-by-side panes (#9054)", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPaired(page);
  await expect(page.locator(".sidebar")).toBeVisible();
  expect(await sideBySide(page), "the panes sit side by side").toBe(true);
  await expectRowsPerPane(page);
  // Side by side, the search is the open field, as in the File browser (#9061).
  for (const side of ["local", "remote"] as const) {
    await expect(tid(page, `transfer-pane-${side}-filter`)).toBeVisible();
    await expect(tid(page, `transfer-pane-${side}-filter-toggle`)).toBeHidden();
  }
  await shot(page, testInfo, "1280x800");
});

test("stacked panes drop the heading and share the path and action line (#9054)", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPaired(page, true);
  await expect(page.locator(".sidebar")).toBeVisible();
  expect(await sideBySide(page), "the panes stack beside the split").toBe(false);

  // No "Local" heading: the path bar's first segment says which side it is.
  await expect(
    page.locator("[data-testid=transfer-pane-local] .transfer-pane__title")
  ).toBeHidden();
  // The remote picker stays: it is the remote pane's control, not a heading.
  await expect(tid(page, "transfer-view-remote-picker")).toBeVisible();
  for (const side of ["local", "remote"] as const) {
    const pane = `[data-testid=transfer-pane-${side}]`;
    const path = (await page.locator(`${pane} .transfer-pane__path`).boundingBox())!;
    const back = (await tid(page, `transfer-pane-${side}-back`).boundingBox())!;
    expect(Math.abs(back.y + back.height / 2 - (path.y + path.height / 2)), side).toBeLessThan(4);
  }
  await expectRowsPerPane(page);
  await shot(page, testInfo, "stacked-1280x800");

  // #9061: the search is an icon at the end of the same line until it is used.
  for (const side of ["local", "remote"] as const) {
    const field = tid(page, `transfer-pane-${side}-filter`);
    const toggle = tid(page, `transfer-pane-${side}-filter-toggle`);
    await expect(field).toBeHidden();
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAccessibleName("Search files");
    const back = (await tid(page, `transfer-pane-${side}-back`).boundingBox())!;
    const icon = (await toggle.boundingBox())!;
    expect(Math.abs(icon.y + icon.height / 2 - (back.y + back.height / 2)), side).toBeLessThan(4);
    expect(icon.x, `${side} icon after the actions`).toBeGreaterThan(back.x);

    // Opened, the field takes its own row: the folded icon saved that row.
    const folded = await wholeRows(page, side);
    await toggle.click();
    await expect(field).toBeVisible();
    await expect(field).toBeFocused();
    await expect(field).toHaveAccessibleName("Search files");
    await settle(page);
    expect(await wholeRows(page, side), `${side} folded search saves a row`).toBeLessThan(folded);
    if (side === "local") await shot(page, testInfo, "stacked-1280x800-search-open");

    // Escape on the empty field folds it back, the focus on the icon.
    await page.keyboard.press("Escape");
    await expect(field).toBeHidden();
    await expect(toggle).toBeFocused();

    // A query keeps it open, focused or not.
    await toggle.click();
    await field.fill("dir");
    await tid(page, `transfer-pane-${side}-back`).focus();
    await expect(field).toBeVisible();
    await field.fill("");
    await tid(page, `transfer-pane-${side}-refresh`).focus();
    await expect(field).toBeHidden();
  }
});

test("the File browser beside a transfer view says its files are in the panes (#9288)", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPaired(page);
  const sidebar = page.locator(".sidebar");
  await expect(sidebar).toBeVisible();
  // A transfer tab has no session of its own: never "Waiting for the connection".
  const placeholder = sidebar.locator('[data-testid="file-browser-placeholder"]');
  await expect(placeholder.locator(".ui-empty__title")).toHaveText(
    "This tab's files are in its two panes"
  );
  await expect(
    placeholder.locator('[data-testid="file-browser-placeholder-browse-local"]')
  ).toBeVisible();
  await expect(sidebar).not.toContainText("Waiting for the connection");
  await shot(page, testInfo, "1280x800-sidebar-placeholder");
});
