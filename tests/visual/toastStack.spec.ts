/**
 * The toast stack in real rendering (#6795): what #6693 and #6718 changed, at
 * the minimum window and the usual one, in dark and light. The shots land in
 * `test-results/screens/toast-stack/`, with `index.json` beside them: what the
 * user sees and has to act on in each.
 *
 * - A bottom-right stack of three toasts, and the same stack after its middle
 *   toast grew. sonner places each toast at the height it measured on mount and
 *   does not measure again, so before #6693 a toast that grew ran into the next
 *   one. `toast.css` now lays the stack out in normal flow; the boxes are
 *   asserted not to overlap, so a regression fails here and not only in a
 *   screenshot.
 * - The compact one-line toast, docked over a tall dialog (#5715) and pinned
 *   above the connection editor's form (#5830), with its description on the
 *   title line (#6693).
 * - The result a dialog raises as it closes itself (#6718): it shows as a toast
 *   once the dialog has gone, instead of vanishing with the dialog.
 * - Five toasts at once (#8553): two failures followed by three info toasts
 *   keep both failures in view, the info toasts held back and counted by a
 *   "+N more" row; and when an undo offer keeps a failure out of view, the
 *   row says how many failed, the bell counts it and the row opens the history.
 * - A short window (#8766): at 800x600 the same three toasts show as one toast
 *   and a "+2 more" row, the stack covering at most 35 % of the terminal
 *   area's height; pressing the row expands the stack to three in place.
 * - The status bar bell with the count of notifications that came while the
 *   window was in the background, and the "Recent notifications" panel it
 *   opens (#6904): each notification with its time and the button still on
 *   offer, its Details and link, repeats folded as "×N" and a passed undo
 *   saying so (#9109).
 * - Navigation is the link (#9226): the workspace-saved and Show in Trash
 *   toasts, raised by their real call sites, draw "Show" as the link under the
 *   text and no action button.
 *
 * jsdom has no layout, so `toastStack.test.tsx` can only read the CSS rules;
 * this spec checks what they render to.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";
import { parkPointer } from "./parkPointer";

// This spec shows a failure toast on purpose: its shots show failure toasts in the stack (#10070).
test.use({ failureToastInShots: true });

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const DIR = join(SCREENS, "toast-stack");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;

/** Below this window height the stack shows one toast and "+N more" (#8766). */
const SHORT_WINDOW = 640;

/** The most of the terminal area's height a short window's stack may cover (#8766). */
const SHORT_COVER_CAP = 0.35;

const STATES = {
  "stack-short":
    "A short window: a connect failed, three tabs were closed and a file was saved. One toast " +
    "shows, with a '+2 more, 1 failed' row under it, so the terminal's prompt stays clear. " +
    "Is it clear that more are waiting, and that one failed?",
  stack:
    "Three things happened at once: a connect failed (Retry), three tabs were closed (Reopen " +
    "all) and a file was saved. Can each be read and its button reached?",
  "stack-grown":
    "The same stack after the middle toast grew, as when the stack undocks from a dialog: the " +
    "toasts still sit one above the other, nothing overlaps and Retry is whole.",
  docked:
    "Three tabs were closed while a tall dialog fills the window: the undo offer sits as one " +
    "line over the dialog head, 'Closed 3 tabs  Zsh, Bash, top', clear of the dialog's close " +
    "and of the head's text: the 'Shift+Esc … to close' hint reads in full.",
  pinned:
    "Three tabs were closed while the connection editor is open: the undo offer is pinned as " +
    "one line above the form, over the editor's title strip, and covers no field.",
  "dialog-result":
    "A shared password was changed and its dialog closed itself: the confirmation shows as a " +
    "toast after the dialog has gone.",
  "five-held":
    "Two connects failed, then three background events came: both failures stay in view with " +
    "the newest event, and a '+2 more' row under the stack says two are held back.",
  "five-hidden-failure":
    "Two failures, a warning, an undo offer and a plugin notice came: the stack shows three, " +
    "the row under it says '+2 more, 1 failed' with the failure glyph, and the bell counts the " +
    "failure out of view. The row ends in 'Dismiss all' (#9499). Is it clear that a failure " +
    "is hidden, where to find it, and that one press clears the stack?",
  "history-bell":
    "Four notifications came while termiHub was in the background: they are in the toast " +
    "stack, and the bell at the right of the status bar shows '4' (its name says '4 missed'). " +
    "The failure came three times and is one toast marked '×3' (#9228). " +
    "Can the bell be found and read?",
  history:
    "The bell was pressed: 'Recent notifications' lists the four missed ones first, each marked " +
    "'New', then the upload the user already saw, each with how long ago it came. The failure came three times and is one row marked '×3', with its Details " +
    "and 'Show output' link, and still offers Retry; the deleted connection still offers Undo; " +
    "the earlier delete's Undo has passed and says 'Undo no longer available'. Is each row's " +
    "state clear?",
  "navigation-link":
    "A workspace was saved while the Workspaces list was hidden, and a file went to a Trash " +
    "that can't put it back: each toast offers 'Show' / 'Show in Trash' as the link under its " +
    "text, not as a grey button (#9226). Is it clear the link takes you somewhere?",
} as const;
type State = keyof typeof STATES;

/** A shared credential the rotate dialog changes. */
const CREDENTIAL = "nc-ops";
const CREDENTIAL_NAME = "Ops team password";

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: WINDOWS.filter(
          (w) => name !== "stack-short" || w.height < SHORT_WINDOW
        ).flatMap((w) => THEMES.map((theme) => `${name}--${w.width}x${w.height}--${theme}.png`)),
      })),
      null,
      2
    )}\n`
  );
});

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, theme: string, scenario: VisualScenario = {}): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    { populated: true, terminal: true, ...scenario }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
}

/** The error a failed connect raises: it stays until dismissed and offers Retry. */
async function raiseConnectFailed(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const { toast } = await import("/app/src/components/ui/Toast/toast.ts");
    toast.error("Could not connect to “prod-db”", {
      description: "Connection refused by 10.0.4.12:22. Is the SSH server running?",
      duration: Infinity,
      testId: "visual-toast-error",
      action: { label: "Retry", onClick: () => {}, testId: "visual-toast-retry" },
    });
  });
}

/**
 * The undo offer for three closed tabs, as `showReopenToast` words it (#5828,
 * #6693). Raised directly so it stays up for the shot instead of timing out.
 */
async function raiseClosedTabs(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const { toast } = await import("/app/src/components/ui/Toast/toast.ts");
    toast.info("Closed 3 tabs", {
      description: "Zsh, Bash, top",
      duration: Infinity,
      testId: "visual-toast-closed",
      action: { label: "Reopen all", onClick: () => {} },
    });
  });
}

/** A plain confirmation. */
async function raiseSaved(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const { toast } = await import("/app/src/components/ui/Toast/toast.ts");
    toast.info("Saved “deploy.log”", {
      description: "to ~/Downloads",
      duration: Infinity,
      testId: "visual-toast-info",
    });
  });
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The toasts on screen, each with its box and the boxes of its parts. */
async function visibleToasts(
  page: Page
): Promise<{ text: string; box: Box; parts: { what: string; box: Box }[] }[]> {
  return page.evaluate(() => {
    const boxOf = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    return Array.from(document.querySelectorAll<HTMLElement>("[data-sonner-toast]"))
      .filter(
        (el) =>
          el.getAttribute("data-removed") !== "true" &&
          el.getAttribute("data-visible") !== "false" &&
          el.getBoundingClientRect().height > 0
      )
      .map((el) => ({
        text: (el.textContent ?? "").trim(),
        box: boxOf(el),
        parts: Array.from(
          el.querySelectorAll(
            "[data-title], [data-description], [data-button], [data-close-button]"
          )
        ).map((part) => ({
          what:
            ["data-title", "data-description", "data-close-button", "data-button"].find((a) =>
              part.hasAttribute(a)
            ) ?? "part",
          box: boxOf(part),
        })),
      }));
  });
}

/** Whether two boxes share more than a rounding pixel. */
function overlaps(a: Box, b: Box): boolean {
  const eps = 0.5;
  return (
    a.x < b.x + b.width - eps &&
    b.x < a.x + a.width - eps &&
    a.y < b.y + b.height - eps &&
    b.y < a.y + a.height - eps
  );
}

/** Whether `inner` lies inside `outer`, give or take a rounding pixel. */
function contains(outer: Box, inner: Box): boolean {
  const eps = 0.5;
  return (
    inner.x >= outer.x - eps &&
    inner.y >= outer.y - eps &&
    inner.x + inner.width <= outer.x + outer.width + eps &&
    inner.y + inner.height <= outer.y + outer.height + eps
  );
}

/**
 * In a short window the stack shows one toast and a "+N more" row that expands
 * it (#8766): press the row so the stack shows three again. No-op elsewhere.
 */
async function expandShortStack(page: Page): Promise<void> {
  await expect(page.locator(id("toast-more-button"))).toBeVisible();
  const row = page.locator(`${id("toast-more-button")}[data-expands="true"]`);
  if ((await row.count()) === 0) return;
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.click();
}

for (const viewport of WINDOWS) {
  for (const theme of THEMES) {
    test.describe(`toast stack ${viewport.width}x${viewport.height} ${theme}`, () => {
      test.use({ viewport, timezoneId: "UTC", locale: "en-US" });

      async function shot(page: Page, state: State): Promise<void> {
        await parkPointer(page);
        await settle(page);
        const path = join(DIR, `${state}--${viewport.width}x${viewport.height}--${theme}.png`);
        await page.screenshot({ path, animations: "disabled" });
        await test.info().attach(state, { path, contentType: "image/png" });
      }

      /** Every toast is whole in the window, holds its own parts, and overlaps no other. */
      async function expectNoOverlap(page: Page, count: number, state: State): Promise<void> {
        const toasts = await visibleToasts(page);
        expect(toasts, `${state}: toasts on screen`).toHaveLength(count);
        for (const t of toasts) {
          expect(t.box.x, `${state}: ${t.text}`).toBeGreaterThanOrEqual(0);
          expect(t.box.y, `${state}: ${t.text}`).toBeGreaterThanOrEqual(0);
          expect(t.box.x + t.box.width, `${state}: ${t.text}`).toBeLessThanOrEqual(viewport.width);
          expect(t.box.y + t.box.height, `${state}: ${t.text}`).toBeLessThanOrEqual(
            viewport.height
          );
          for (const part of t.parts) {
            expect(
              contains(t.box, part.box),
              `${state}: ${part.what} sticks out of "${t.text}"`
            ).toBe(true);
          }
        }
        for (let i = 0; i < toasts.length; i++) {
          for (let j = i + 1; j < toasts.length; j++) {
            expect(
              overlaps(toasts[i].box, toasts[j].box),
              `${state}: "${toasts[i].text}" overlaps "${toasts[j].text}"`
            ).toBe(false);
            for (const part of toasts[j].parts) {
              expect(
                overlaps(toasts[i].box, part.box),
                `${state}: "${toasts[i].text}" covers ${part.what} of "${toasts[j].text}"`
              ).toBe(false);
            }
            for (const part of toasts[i].parts) {
              expect(
                overlaps(toasts[j].box, part.box),
                `${state}: "${toasts[j].text}" covers ${part.what} of "${toasts[i].text}"`
              ).toBe(false);
            }
          }
        }
      }

      /** The one compact toast: a single line with its description beside the title. */
      async function expectCompact(page: Page, state: State): Promise<Box> {
        const toast = page.locator(`${id("visual-toast-closed")}`);
        await expect(toast).toBeVisible();
        await expect(toast).toContainText("Closed 3 tabs");
        await expect(toast).toContainText("Zsh, Bash, top");
        const title = (await toast.locator("[data-title]").boundingBox())!;
        const description = (await toast.locator("[data-description]").boundingBox())!;
        const box = (await toast.boundingBox())!;
        expect(description.width, `${state}: the description shows`).toBeGreaterThan(20);
        expect(
          Math.abs(title.y + title.height / 2 - (description.y + description.height / 2)),
          `${state}: the description is on the title line`
        ).toBeLessThanOrEqual(4);
        expect(description.x, `${state}: the description follows the title`).toBeGreaterThan(
          title.x + title.width - 1
        );
        expect(box.height, `${state}: one line`).toBeLessThanOrEqual(44);
        await expectNoOverlap(page, 1, state);
        return box;
      }

      test("a stack of three, and after its middle toast grew", async ({ page }) => {
        await boot(page, theme);
        await raiseConnectFailed(page);
        await raiseClosedTabs(page);
        await raiseSaved(page);
        const more = page.locator(id("toast-more-button"));
        if (viewport.height < SHORT_WINDOW) {
          // A short window (#8766): one toast and "+2 more", not three over the
          // terminal. The failure behind the undo offer is counted.
          await expect(more).toHaveText("+2 more, 1 failed");
          await expect(more).toHaveAttribute("aria-expanded", "false");
          // The plain confirmation is held back; sonner frees its slot once its
          // exit ends, and the undo offer takes it.
          await expect
            .poll(async () => (await visibleToasts(page)).map((t) => t.text.slice(0, 13)))
            .toEqual(["Closed 3 tabs"]);
          await settle(page);
          await expectNoOverlap(page, 1, "stack-short");
          const terminal = (await page.locator("main.terminal-view").boundingBox())!;
          const row = (await more.boundingBox())!;
          const [only] = await visibleToasts(page);
          const covered = Math.max(row.y + row.height, only.box.y + only.box.height) - only.box.y;
          expect(
            covered,
            `stack-short: the stack covers ${Math.round(covered)} of the terminal's ` +
              `${Math.round(terminal.height)} px`
          ).toBeLessThanOrEqual(terminal.height * SHORT_COVER_CAP);
          await shot(page, "stack-short");
          await more.click();
        } else {
          await expect(more).toHaveCount(0);
        }
        await expect.poll(async () => (await visibleToasts(page)).length).toBe(3);
        await expect(more).toHaveCount(0);
        await settle(page);
        // Oldest on top, newest nearest the bottom edge.
        const order = (await visibleToasts(page)).sort((a, b) => a.box.y - b.box.y);
        expect(order.map((t) => t.text.split("“")[0].slice(0, 12))).toEqual([
          "Could not co",
          "Closed 3 tab",
          "Saved ",
        ]);
        await expectNoOverlap(page, 3, "stack");
        // A failure toast draws the shared failure glyph, the crossed octagon,
        // like every other failure (#8221), never the crossed circle.
        const failed = page.locator(id("visual-toast-error"));
        await expect(failed.locator("[data-icon] svg.lucide-octagon-x")).toHaveCount(1);
        await expect(failed.locator("svg.lucide-circle-x")).toHaveCount(0);
        await shot(page, "stack");

        // The middle toast grows after it mounted, behind sonner's back: it
        // does not measure again, so only the flow layout keeps it clear.
        await page.locator(id("visual-toast-closed")).evaluate((el) => {
          const description = el.querySelector("[data-description]")!;
          const more = document.createElement("div");
          more.textContent =
            "Also closed: htop on build-box, journalctl -f on prod-db, the serial console on " +
            "/dev/ttyUSB0 and two more.";
          description.appendChild(more);
        });
        await settle(page);
        await expectNoOverlap(page, 3, "stack-grown");
        await expect(page.locator(id("visual-toast-retry"))).toBeVisible();
        await shot(page, "stack-grown");
      });

      test("five toasts: failures stay in view, the rest is counted (#8553)", async ({ page }) => {
        await boot(page, theme);
        await page.evaluate(async () => {
          const { toast } = await import("/app/src/components/ui/Toast/toast.ts");
          toast.failure({
            title: "Couldn't connect to “prod-db”",
            reason: "Connection refused by 10.0.4.12:22.",
            retry: () => {},
          });
          toast.failure({
            title: "Couldn't save “notes.md”",
            reason: "The disk is full.",
            retry: () => {},
          });
          for (const message of ["Transfer finished", "Reconnected to “db”", "Job “backup” ran"]) {
            // toast-policy: background — a visual fixture
            toast.info(message, { duration: Infinity });
          }
        });
        await expandShortStack(page);
        const more = page.locator(id("toast-more-button"));
        await expect(more).toHaveText("+2 more");
        // sonner frees the slots of the held-back toasts once their exit ends.
        await expect
          .poll(async () => (await visibleToasts(page)).map((t) => t.text).join(" | "))
          .toMatch(
            /Couldn't connect to “prod-db”.*\| .*Couldn't save “notes.md”|Couldn't save “notes.md”.*\| .*Couldn't connect to “prod-db”/
          );
        await settle(page);
        const held = await visibleToasts(page);
        await expectNoOverlap(page, 3, "five-held");
        // The row: "+2 more" and, with toasts to dismiss, "Dismiss all" (#9499).
        const row = (await page.locator(id("toast-more")).boundingBox())!;
        expect(row.y + row.height, "five-held: the row is in the window").toBeLessThanOrEqual(
          viewport.height
        );
        for (const t of held) {
          expect(overlaps(t.box, row), `five-held: the row covers "${t.text}"`).toBe(false);
        }
        // The row lines up with the toasts above it.
        expect(Math.abs(row.x - held[0].box.x), "five-held: the row's left edge").toBeLessThan(1);
        expect(
          Math.abs(row.x + row.width - (held[0].box.x + held[0].box.width)),
          "five-held: the row's right edge"
        ).toBeLessThan(1);
        await shot(page, "five-held");

        await page.evaluate(async () => {
          const { toast } = await import("/app/src/components/ui/Toast/toast.ts");
          toast.dismiss();
          toast.failure({ title: "Couldn't connect to “prod-db”", retry: () => {} });
          toast.failure({ title: "Couldn't save “notes.md”", retry: () => {} });
          toast.warning("2 tabs were not restored");
          // toast-policy: undo — a visual fixture
          toast.info("Closed 3 tabs", {
            duration: Infinity,
            action: { label: "Reopen all", onClick: () => {} },
          });
          // toast-policy: explains-outcome — a visual fixture
          toast.info("Blocked a plugin request", { duration: Infinity });
        });
        await expandShortStack(page);
        await expect(more).toHaveText("+2 more, 1 failed");
        await expect(more.locator("svg.lucide-octagon-x")).toHaveCount(1);
        await expect(page.locator(id("notification-bell-count"))).toHaveText("1");
        await expect
          .poll(async () => (await visibleToasts(page)).map((t) => t.text).join(" | "))
          .not.toContain("Blocked a plugin request");
        await expect.poll(async () => (await visibleToasts(page)).length).toBe(3);
        await settle(page);
        await expectNoOverlap(page, 3, "five-hidden-failure");
        await shot(page, "five-hidden-failure");
        // The row ends in Dismiss all (#9499), beside "+2 more, 1 failed".
        const dismissAll = page.locator(id("toast-dismiss-all"));
        await expect(dismissAll).toBeVisible();
        await expect(dismissAll).toHaveText("Dismiss all");
        const allRow = (await page.locator(id("toast-more")).boundingBox())!;
        const moreBox = (await more.boundingBox())!;
        const dismissBox = (await dismissAll.boundingBox())!;
        expect(contains(allRow, moreBox), "dismiss-all: '+N more' is in the row").toBe(true);
        expect(contains(allRow, dismissBox), "dismiss-all: 'Dismiss all' is in the row").toBe(true);
        expect(overlaps(moreBox, dismissBox), "dismiss-all: the two buttons overlap").toBe(false);
        await more.click();
        await expect(page.locator(id("notification-history"))).toBeVisible();
        await expect(page.locator(id("notification-bell-count"))).toHaveCount(0);

        // Dismiss all: every toast goes, and all stay in Recent notifications.
        await page.keyboard.press("Escape");
        await expect(page.locator(id("notification-history"))).toHaveCount(0);
        await dismissAll.click();
        await expect.poll(async () => (await visibleToasts(page)).length).toBe(0);
        await expect(page.locator(id("toast-more"))).toHaveCount(0);
        await page.locator(id("notification-bell")).click();
        await expect(
          page.locator(`${id("notification-history")} >> text=Blocked a plugin request`)
        ).toBeVisible();
      });

      test("the hidden 'Dismiss all' row takes no clicks (#9615)", async ({ page }) => {
        // A short window folds two toasts into one and "+1 more": no reveal row there.
        test.skip(viewport.height < SHORT_WINDOW, "the row shows '+N more' in a short window");
        await boot(page, theme);
        await page.evaluate(async () => {
          const { toast } = await import("/app/src/components/ui/Toast/toast.ts");
          for (const message of ["Transfer finished", "Reconnected to “db”"]) {
            // toast-policy: background — a visual fixture
            toast.info(message, { duration: Infinity });
          }
        });
        await expect.poll(async () => (await visibleToasts(page)).length).toBe(2);
        const row = page.locator(`${id("toast-more")}.th-toast-more--reveal`);
        const dismissAll = page.locator(id("toast-dismiss-all"));
        await expect(row).toHaveCount(1);

        /** The test id of the element a click at the centre of `testId`'s box lands on. */
        const hitAtCentreOf = (testId: string) =>
          page.evaluate((tid) => {
            const el = document.querySelector(`[data-testid="${tid}"]`)!;
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return hit?.closest("[data-testid]")?.getAttribute("data-testid") ?? null;
          }, testId);

        // Pointer away: the row is out of sight and out of hit testing, its
        // empty strip and its button alike, so the page below takes the click.
        await parkPointer(page);
        await expect(dismissAll).toBeHidden();
        await expect.poll(() => hitAtCentreOf("toast-more")).not.toMatch(/^toast-/);
        await expect.poll(() => hitAtCentreOf("toast-dismiss-all")).not.toMatch(/^toast-/);

        // Pointer on the stack: the button shows, and the pointer can cross
        // the gap down to it and press it.
        const toastBox = (await page.locator("[data-sonner-toast]").first().boundingBox())!;
        await page.mouse.move(toastBox.x + toastBox.width - 40, toastBox.y + toastBox.height / 2);
        await expect(dismissAll).toBeVisible();
        expect(await hitAtCentreOf("toast-dismiss-all")).toBe("toast-dismiss-all");
        const button = (await dismissAll.boundingBox())!;
        await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2, {
          steps: 8,
        });
        await expect(dismissAll).toBeVisible();
        await page.mouse.down();
        await page.mouse.up();
        await expect.poll(async () => (await visibleToasts(page)).length).toBe(0);
      });

      test("the bell and the recent notifications panel (#6904)", async ({ page }) => {
        await boot(page, theme);
        await page.evaluate(async () => {
          const { toast } = await import("/app/src/components/ui/Toast/toast.ts");
          const hasFocus = document.hasFocus.bind(document);
          // One came while the user looked: no "New" mark in the panel (#9232).
          document.hasFocus = () => true;
          // toast-policy: background — a transfer finished while in front
          toast.success("Uploaded “notes.txt”", { description: "to build-01:~/" });
          // The window is in the background while the rest come.
          document.hasFocus = () => false;
          // The same failure three times folds into one row, "×3" (#9109),
          // with its Details and link as the toast drew them.
          for (let i = 0; i < 3; i++) {
            toast.failure({
              title: "Couldn't stop tunnel “db”",
              reason: "Port 5432 is still in use by another process.",
              details: ["postgres (pid 4112) holds 127.0.0.1:5432"],
              link: { label: "Show output", onClick: () => {} },
              retry: () => {},
            });
          }
          // toast-policy: undo — an undo offer whose window has passed (#9109)
          toast.info("Deleted “staging-db”", {
            id: "visual-expired-undo",
            action: { label: "Undo", onClick: () => {}, expires: true },
          });
          toast.dismiss("visual-expired-undo");
          // toast-policy: background — a transfer finished off-screen
          toast.success("Downloaded “deploy.log”", { description: "to ~/Downloads" });
          // toast-policy: undo — offers Undo for what was just deleted
          toast.info("Deleted “prod-db”", {
            duration: Infinity,
            action: { label: "Undo", onClick: () => {}, expires: true },
          });
          document.hasFocus = hasFocus;
        });
        const bell = page.locator(id("notification-bell"));
        await expect(bell).toBeVisible();
        await expect(bell).toHaveAttribute("aria-label", /4 missed/);
        await expect(page.locator(id("notification-bell-count"))).toHaveText("4");
        // The stack folds the same three failures into one toast, "×3" (#9228).
        const stopToasts = page.locator("[data-sonner-toast]", {
          hasText: "Couldn't stop tunnel “db”",
        });
        await expect(stopToasts).toHaveCount(1);
        await expect(stopToasts.locator(id("toast-count"))).toHaveText("×3");
        // A short window shows only the newest toast, the undo offer, which
        // outranks the failure (#8553, #8766): the row under it counts the
        // held failure. Expand it so the folded failure is in view.
        if (viewport.height < SHORT_WINDOW) {
          await expect(page.locator(id("toast-more-button"))).toContainText("1 failed");
          await expandShortStack(page);
        }
        await expect
          .poll(async () => (await visibleToasts(page)).map((t) => t.text).join(" | "))
          .toContain("Couldn't stop tunnel “db”");
        await shot(page, "history-bell");

        await bell.click();
        const panel = page.locator(id("notification-history"));
        await expect(panel).toBeVisible();
        const rows = panel.locator(id("notification-history-entry"));
        await expect(rows).toHaveCount(5);
        // The four the bell counted say "New" and come first (#9232).
        await expect(panel.locator(id("notification-history-new"))).toHaveCount(4);
        await expect(rows.nth(4)).toContainText("Uploaded “notes.txt”");
        await expect(rows.nth(4).locator(id("notification-history-new"))).toHaveCount(0);
        await expect(rows.nth(0)).toContainText("Deleted “prod-db”");
        await expect(rows.nth(3)).toContainText("Couldn't stop tunnel “db”");
        // Its history row draws the same failure glyph as the toast (#8221).
        await expect(rows.nth(3).locator("svg.lucide-octagon-x")).toHaveCount(1);
        // The failure's Retry stands, and so does the undo offer's Undo: the
        // offer is only hidden while the panel is open (#5914).
        await expect(rows.nth(3).locator(id("notification-history-action"))).toHaveText("Retry");
        await expect(rows.nth(0).locator(id("notification-history-action"))).toHaveText("Undo");
        await expect(rows.nth(1).locator(id("notification-history-action"))).toHaveCount(0);
        // The repeated failure is one row, "×3", with the toast's Details and
        // link; the passed undo says so instead of losing its button (#9109).
        await expect(rows.nth(3).locator(id("notification-history-count"))).toHaveText("×3");
        await expect(rows.nth(3).locator(id("notification-history-details"))).toBeVisible();
        await expect(rows.nth(3).locator(id("notification-history-link"))).toHaveText(
          "Show output"
        );
        await expect(rows.nth(2).locator(id("notification-history-action"))).toHaveCount(0);
        await expect(rows.nth(2).locator(id("notification-history-expired"))).toHaveText(
          "Undo no longer available"
        );
        await expect(page.locator(id("notification-bell-count"))).toHaveCount(0);
        // Every row is whole inside the panel.
        const panelBox = (await panel.boundingBox())!;
        for (let i = 0; i < 5; i++) {
          const box = (await rows.nth(i).boundingBox())!;
          expect(contains(panelBox, box), `history: row ${i} sticks out of the panel`).toBe(true);
        }
        await shot(page, "history");
      });

      test("compact, docked over a tall dialog", async ({ page }) => {
        await boot(page, theme);
        if ((await page.locator("[data-testid^='tab-close-']").count()) === 0) {
          await page.locator(id("terminal-view-new-terminal")).click();
        }
        const zoomId = await page.evaluate(() => {
          const tab = document.querySelector<HTMLElement>("[data-testid^='tab-close-']");
          return tab?.getAttribute("data-testid")?.slice("tab-close-".length) ?? "";
        });
        expect(zoomId).not.toBe("");
        await page.evaluate((tid) => window.__visual.store.getState().setZoomedTabId(tid), zoomId);
        const dialog = page.locator(id("zoom-overlay"));
        await dialog.waitFor();
        await expect(page.locator("html")).toHaveClass(/th-toast-docked/);
        await raiseClosedTabs(page);
        const box = await expectCompact(page, "docked");
        // Over the dialog head, clear of its Restore button (#8864).
        const restore = (await dialog.locator(id("zoom-overlay-restore")).boundingBox())!;
        expect(overlaps(box, restore), "docked: the toast covers the dialog's Restore").toBe(false);
        // ...and clear of the head's text (#6797): the hint that tells a
        // keyboard user how to leave the overlay, and the tab's title.
        const hint = (await dialog.locator(id("zoom-overlay-hint")).boundingBox())!;
        expect(hint.width, "docked: the restore hint shows").toBeGreaterThan(20);
        expect(overlaps(box, hint), "docked: the toast covers the restore hint").toBe(false);
        const titleText = (await dialog.locator(".zoom-overlay__title").boundingBox())!;
        expect(overlaps(box, titleText), "docked: the toast covers the tab title").toBe(false);
        await shot(page, "docked");
      });

      test("compact, pinned above the connection editor", async ({ page }) => {
        await boot(page, theme);
        await page.evaluate(() => {
          void window.__visual.store.getState().openConnectionEditorTab("Work/Build Box");
        });
        await page.locator('.connection-editor:not([style*="display: none"])').waitFor();
        await settle(page);
        await raiseClosedTabs(page);
        await expect(page.locator("html")).toHaveClass(/th-toast-pinned/);
        const box = await expectCompact(page, "pinned");
        const form = (await page.locator("[data-toast-avoid-form]:visible").first().boundingBox())!;
        expect(box.y + box.height, "pinned: the toast ends above the form").toBeLessThanOrEqual(
          form.y + 0.5
        );
        await shot(page, "pinned");
      });

      test("navigation goes in the link, not the action slot (#9226)", async ({ page }) => {
        await boot(page, theme);
        await page.evaluate(async () => {
          const { confirmWorkspaceSaved } =
            await import("/app/src/components/WorkspaceSidebar/workspaceSaveConfirm.ts");
          const { offerTrashUndo } = await import("/app/src/utils/trashUndo.ts");
          window.__visual.store.setState({ sidebarView: "connections" } as never);
          confirmWorkspaceSaved({ id: "ws-nav", name: "Deploy", tabCount: 3, skippedTabs: [] });
          offerTrashUndo(
            [{ path: "/home/u/build.log", restorable: false } as never],
            () => undefined
          );
        });
        // A short window shows one toast and "+1 more": expand it to both.
        if (viewport.height < SHORT_WINDOW) await expandShortStack(page);
        // The harness runs as Windows, where the Trash is the Recycle Bin.
        const links: [string, string, string | RegExp][] = [
          ["workspace-saved-toast", "workspace-saved-toast-show", "Show"],
          ["file-trash-show", "file-trash-show-link", /^Show in (Trash|Recycle Bin)$/],
        ];
        for (const [toastId, linkId, label] of links) {
          const toast = page.locator(id(toastId));
          await expect(toast).toBeVisible();
          await expect(toast.locator(id(linkId))).toHaveText(label);
          await expect(toast.locator(id(linkId))).toHaveClass(/ui-btn--link/);
          await expect(toast.locator("[data-button]")).toHaveCount(0);
        }
        await expectNoOverlap(page, 2, "navigation-link");
        await shot(page, "navigation-link");
      });

      test("the result toast after a dialog closed itself", async ({ page }) => {
        await boot(page, theme, {
          editorPickers: true,
          credentialStore: { mode: "master_password", status: "unlocked" },
        });
        await page.evaluate(async () => {
          const state = window.__visual.store.getState() as unknown as {
            loadCredentialStoreStatus?: () => Promise<void>;
            openSettingsTab(target: { category: string }): void;
          };
          await state.loadCredentialStoreStatus?.();
          state.openSettingsTab({ category: "security" });
        });
        // "Change secret…" is in the row's shared menu (#9688).
        const more = page.locator(id(`shared-credential-${CREDENTIAL}-menu`));
        await more.scrollIntoViewIfNeeded();
        await more.click();
        await page.locator(id(`shared-credential-rotate-${CREDENTIAL}`)).click();
        await page.locator(id("shared-credential-secret")).fill("n3w-s3cret");
        await page.locator(id("shared-credential-confirm")).fill("n3w-s3cret");
        await page.locator(id("shared-credential-submit")).click();
        await expect(page.locator(id("shared-credential-dialog-title"))).toHaveCount(0);
        await expect(page.locator('[role="dialog"]')).toHaveCount(0);
        const result = page.locator("[data-sonner-toast]", {
          hasText: `“${CREDENTIAL_NAME}” updated for every connection that uses it.`,
        });
        await expect(result).toBeVisible();
        await expectNoOverlap(page, 1, "dialog-result");
        await shot(page, "dialog-result");
      });
    });
  }
}
