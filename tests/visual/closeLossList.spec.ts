/**
 * The shared close loss list (#9148) and the window close's one-row footer
 * (#9151), in the rendered app at the minimum window and the usual one:
 *
 * - Close window with a window to move to: Cancel, the red close and Move tabs
 *   share one row; each unsaved editor row has Save, and "Save all" sits above
 *   the list.
 * - Quit: Cancel, the red quit and "Save all and quit" share one row.
 * - Quit with a live remote desktop (#9556): its row says it only disconnects
 *   and the remote programs keep running, beside a terminal that ends.
 * - Quit with two windows (#9150): one dialog, the rows grouped under each
 *   window's heading, the same footer.
 * - Quit with a live remote desktop and a file browser (#9592): their rows only
 *   disconnect (the unplug on a neutral pill, red while an upload stops), and
 *   the red quit counts them apart from the sessions it ends.
 * - Closing several tabs: the same rows, Save on each editor, and Cancel, the
 *   red close and "Save all and close" on one row. A save that failed offers
 *   "Show editor" on its row (#9231).
 *
 * Screenshots land in `test-results/screens/close-loss/`.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts closeLossList --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import type { CloseLossRows, WindowCloseRequest } from "@/types/window";

import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "close-loss");
const id = (testId: string) => `[data-testid="${testId}"]`;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page): Promise<void> {
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(() => window.__visual.applyTheme("dark"));
}

/** Set a store field (a pending close request) and wait for its dialog. */
async function raise(page: Page, field: string, value: unknown, dialog: string): Promise<Locator> {
  await page.evaluate(({ f, v }) => window.__visual.store.setState({ [f]: v } as never), {
    f: field,
    v: value,
  });
  const root = page.locator(id(dialog));
  await root.waitFor();
  await settle(page);
  return root;
}

/** Every button keeps its label on one line, all share one row, inside the window. */
async function expectOneRow(page: Page, buttons: Locator[], width: number): Promise<void> {
  const lineHeight = (await buttons[0].boundingBox())!.height;
  for (const button of buttons) {
    await expect(button).toBeVisible();
    const clipped = await button.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(clipped).toBe(false);
    expect(Math.abs((await button.boundingBox())!.height - lineHeight)).toBeLessThanOrEqual(1);
  }
  const tops = await Promise.all(buttons.map(async (b) => (await b.boundingBox())!.y));
  for (const top of tops) expect(Math.abs(top - tops[0])).toBeLessThanOrEqual(1);
  const box = (await page.locator(".ui-modal").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
}

/** One running build, one idle shell, one background session and two unsaved editors. */
function closeMix(mode: "close" | "quit"): WindowCloseRequest {
  return {
    mode,
    sessions: [
      {
        tabId: "t1",
        sessionId: "s1",
        title: "build",
        connectionType: "local",
        contentType: "terminal",
        outcome: "terminate",
        activity: { state: "running", program: "make" },
      },
      {
        tabId: "t2",
        sessionId: "s2",
        title: "zsh",
        connectionType: "local",
        contentType: "terminal",
        outcome: "terminate",
        activity: { state: "idle" },
      },
      {
        tabId: "t3",
        sessionId: "s3",
        title: "prod.example.com",
        connectionType: "ssh",
        contentType: "terminal",
        outcome: "detach",
      },
    ],
    otherWindows: mode === "close" ? [{ label: "main" }] : [],
    dirtyEditors: [
      { tabId: "e1", title: "deploy.yaml", movable: true },
      { tabId: "e2", title: "nginx.conf", movable: true },
    ],
  };
}

const TAB_ROWS: CloseLossRows = {
  sessions: [
    {
      tabId: "t1",
      sessionId: "s1",
      title: "build",
      connectionType: "local",
      contentType: "terminal",
      outcome: "terminate",
      activity: { state: "running", program: "make" },
    },
  ],
  editors: [
    { tabId: "e1", title: "deploy.yaml" },
    { tabId: "e2", title: "nginx.conf" },
  ],
};

for (const [width, height] of [
  [1280, 800],
  [800, 600],
] as const) {
  test.describe(`close loss list at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test("close window: Cancel, the red close and Move tabs on one row (#9151)", async ({
      page,
    }) => {
      await boot(page);
      const dialog = await raise(
        page,
        "pendingWindowClose",
        closeMix("close"),
        "close-window-decision-dialog"
      );
      await expect(page.locator(id("close-window-decision-lead"))).toHaveText(
        "Move the tabs to keep everything, or close the window and lose what's marked below."
      );
      await expect(dialog.locator(id("close-loss-save"))).toHaveCount(2);
      await expect(dialog.locator(id("close-loss-save-all"))).toBeVisible();
      await expectOneRow(
        page,
        [
          page.locator(id("close-window-decision-cancel")),
          page.locator(id("close-window-decision-end")),
          page.locator(id("close-window-decision-move")),
        ],
        width
      );
      await page.screenshot({ path: join(DIR, `close-window--${width}x${height}.png`) });
      // The rows follow the red button: the editors are then discarded.
      await page.locator(id("close-window-decision-end")).hover();
      await expect(dialog.locator(id("close-loss-outcome-discard"))).toHaveCount(2);
      await page.screenshot({ path: join(DIR, `close-window-closing--${width}x${height}.png`) });
    });

    test("quit: Cancel, the red quit and Save all and quit on one row", async ({ page }) => {
      await boot(page);
      const dialog = await raise(
        page,
        "pendingWindowClose",
        closeMix("quit"),
        "close-window-decision-dialog"
      );
      await expect(dialog.locator(id("close-loss-save"))).toHaveCount(2);
      await expect(page.locator(id("close-window-decision-save-all"))).toHaveText(
        "Save all and quit"
      );
      await expectOneRow(
        page,
        [
          page.locator(id("close-window-decision-cancel")),
          page.locator(id("close-window-decision-end")),
          page.locator(id("close-window-decision-save-all")),
        ],
        width
      );
      await page.screenshot({ path: join(DIR, `quit--${width}x${height}.png`) });
    });

    test("quit with a live remote desktop: its row only disconnects (#9556)", async ({ page }) => {
      await boot(page);
      const request: WindowCloseRequest = {
        mode: "quit",
        sessions: [
          {
            tabId: "rd1",
            sessionId: "rd-s1",
            title: "desk.example",
            connectionType: "rdp",
            contentType: "remote-desktop",
            outcome: "terminate",
          },
          {
            tabId: "t1",
            sessionId: "s1",
            title: "build",
            connectionType: "local",
            contentType: "terminal",
            outcome: "terminate",
            activity: { state: "running", program: "make" },
          },
        ],
        otherWindows: [],
        dirtyEditors: [],
      };
      const dialog = await raise(
        page,
        "pendingWindowClose",
        request,
        "close-window-decision-dialog"
      );
      const rows = dialog.locator(id("close-loss-session-row"));
      await expect(rows).toHaveCount(2);
      const desk = rows.filter({ hasText: "desk.example" });
      await expect(desk.locator(id("close-loss-outcome-terminate"))).toHaveText(
        "Disconnects — remote programs keep running"
      );
      await expect(
        rows.filter({ hasText: "build" }).locator(id("close-loss-outcome-terminate"))
      ).toContainText("Ends");
      await page.screenshot({ path: join(DIR, `quit-remote-desktop--${width}x${height}.png`) });
    });

    test("quit with two windows: one dialog, grouped by window (#9150)", async ({ page }) => {
      await boot(page);
      // Window 2 sent what it would lose to this window, which leads the quit.
      await page.evaluate(
        (losses) => window.__visual.store.setState({ quitWindowLosses: losses } as never),
        [
          {
            label: "win-2",
            request: {
              mode: "quit",
              otherWindows: [],
              sessions: [
                {
                  tabId: "t1",
                  sessionId: "w2",
                  title: "deploy",
                  connectionType: "ssh",
                  contentType: "terminal",
                  outcome: "terminate",
                  activity: { state: "running", program: "tail -f app.log" },
                },
              ],
              dirtyEditors: [{ tabId: "e1", title: "release-notes.md" }],
            },
          },
        ]
      );
      const dialog = await raise(
        page,
        "pendingWindowClose",
        closeMix("quit"),
        "close-window-decision-dialog"
      );
      await expect(page.locator(id("close-window-decision-dialog"))).toHaveCount(1);
      await expect(dialog.locator(id("close-loss-heading"))).toHaveText([
        "Main window (this window)",
        "Window 2",
      ]);
      await expect(dialog.locator(id("close-window-decision-window"))).toHaveCount(2);
      await expect(dialog.locator(id("close-loss-save"))).toHaveCount(3);
      await expect(page.locator(id("close-window-decision-end"))).toHaveText(
        "Quit, end 3 sessions and discard 3 editors"
      );
      await expectOneRow(
        page,
        [
          page.locator(id("close-window-decision-cancel")),
          page.locator(id("close-window-decision-end")),
          page.locator(id("close-window-decision-save-all")),
        ],
        width
      );
      await page.screenshot({ path: join(DIR, `quit-two-windows--${width}x${height}.png`) });
    });

    test("quit with a live remote desktop: its row and the red quit say it disconnects (#9592)", async ({
      page,
    }) => {
      await boot(page);
      const request: WindowCloseRequest = {
        mode: "quit",
        otherWindows: [],
        sessions: [
          {
            tabId: "t1",
            sessionId: "s1",
            title: "build",
            connectionType: "local",
            contentType: "terminal",
            outcome: "terminate",
            activity: { state: "running", program: "make" },
          },
          {
            tabId: "d1",
            sessionId: null,
            title: "office-desktop",
            connectionType: "rdp",
            contentType: "remote-desktop",
            outcome: "terminate",
          },
          {
            tabId: "f1",
            sessionId: null,
            title: "ftp.example.com",
            connectionType: "ftp",
            contentType: "file-browser",
            outcome: "terminate",
            paneTransfer: "uploading “site.zip” (40%)",
          },
        ],
      };
      const dialog = await raise(
        page,
        "pendingWindowClose",
        request,
        "close-window-decision-dialog"
      );
      await expect(dialog.locator(id("close-loss-outcome-terminate"))).toHaveCount(1);
      const disconnects = dialog.locator(id("close-loss-outcome-disconnect"));
      await expect(disconnects).toHaveText([
        "Disconnects — remote programs keep running",
        "Disconnects — stops uploading “site.zip” (40%)",
      ]);
      await expect(disconnects.nth(0)).toHaveClass(/close-loss__pill--neutral/);
      await expect(disconnects.nth(1)).toHaveClass(/close-loss__pill--lose/);
      await expect(page.locator(id("close-window-decision-end"))).toHaveText(
        "Quit, end 1 session and disconnect 2"
      );
      await expectOneRow(
        page,
        [
          page.locator(id("close-window-decision-cancel")),
          page.locator(id("close-window-decision-end")),
        ],
        width
      );
      await page.screenshot({ path: join(DIR, `quit-remote-desktop--${width}x${height}.png`) });
    });

    test("close tabs: Save on each editor and Save all and close", async ({ page }) => {
      await boot(page);
      const dialog = await raise(
        page,
        "pendingSessionCloseConfirm",
        {
          kind: "tabs",
          panelId: "p1",
          tabIds: ["t1", "e1", "e2"],
          liveCount: 1,
          runningCount: 1,
          dirtyCount: 2,
          tabCount: 3,
          rows: TAB_ROWS,
        },
        "confirm-session-close-dialog"
      );
      await expect(dialog).toContainText("Closing loses what's marked below.");
      await expect(dialog.locator(id("close-loss-save"))).toHaveCount(2);
      await expect(page.locator(id("confirm-dialog-confirm"))).toHaveText("Save all and close");
      await expectOneRow(
        page,
        [
          page.locator(id("confirm-dialog-cancel")),
          page.locator(id("confirm-dialog-alternate")),
          page.locator(id("confirm-dialog-confirm")),
        ],
        width
      );
      // A save that cannot write keeps the dialog and says why on its row.
      await page.locator(id("close-loss-save")).first().click();
      await expect(dialog.locator(id("close-loss-save-error"))).toHaveText(
        /Open the editor to save it\./
      );
      await expect(dialog).toBeVisible();
      // The failed row offers Show editor beside Save, both whole and inside the
      // dialog (#9231); the other row does not.
      const show = dialog.locator(id("close-loss-show-editor"));
      await expect(show).toHaveCount(1);
      await expect(show).toHaveText("Show editor");
      const modal = (await page.locator(".ui-modal").boundingBox())!;
      for (const button of [show, dialog.locator(id("close-loss-save")).first()]) {
        await expect(button).toBeVisible();
        expect(await button.evaluate((el) => el.scrollWidth > el.clientWidth + 1)).toBe(false);
        const box = (await button.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(modal.x + modal.width);
      }
      await page.screenshot({ path: join(DIR, `close-tabs--${width}x${height}.png`) });
    });
  });
}
