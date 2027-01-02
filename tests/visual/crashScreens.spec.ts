/**
 * #7018, #9380: the crash screens, rendered from a child that really throws
 * (harness/crash-screens.html) at every `CrashFallback` size — `page` (the
 * root, on its first crash and once it keeps failing with "Reload without
 * reopening tabs", #9371), `region` (a split-view panel) and `dialog` (the
 * dialog layer) — at 800x600 and 1280x800 in dark and light. Each names what
 * crashed, keeps the stack behind "Show technical details", and offers its way
 * back plus Copy error details, Report a problem and Export diagnostics. The
 * layout is audited and a screenshot of each is saved to
 * `test-results/screens/crash-screens/<kind>-<window>-<theme>[-details].png`.
 * After Export diagnostics the root screen names the saved zip with Show in
 * folder, as Report a problem does (#10270):
 * `test-results/screens/crash-screens/root-exported-<window>-<theme>.png`.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts tests/visual/crashScreens.spec.ts --workers=1`.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import { auditLayout } from "./layoutAudit";
import { EMPTY_STATE_WINDOWS, SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "crash-screens");
const THEMES = ["dark", "light"] as const;
const id = (testId: string) => `[data-testid="${testId}"]`;

/** The default window and the app's minimum window. */
const WINDOWS = EMPTY_STATE_WINDOWS;

interface Kind {
  kind: "root" | "root-loop" | "panel" | "dialog";
  size: "page" | "region" | "dialog";
  testId: string;
  /** Where the crash is named: the screen's heading, or the dialog's title. */
  title: string;
  hint: string;
  action: string;
  glyph: string;
  /** The second way back offered once the crash keeps failing (#9371). */
  keepsFailingAction?: string;
}

const KINDS: readonly Kind[] = [
  {
    kind: "root",
    size: "page",
    testId: "root-crash",
    title: "termiHub's window crashed",
    hint: "Sessions in this window ended.",
    action: "Reload window",
    // Reload is the counter-clockwise arrow; Retry is the refresh glyph.
    glyph: "lucide-rotate-ccw",
  },
  {
    kind: "root-loop",
    size: "page",
    testId: "root-crash",
    title: "termiHub's window crashed",
    hint: "This keeps failing: report it, then reload without reopening tabs.",
    action: "Reload window",
    glyph: "lucide-rotate-ccw",
    keepsFailingAction: "Reload without reopening tabs",
  },
  {
    kind: "panel",
    size: "region",
    testId: "panel-error-boundary",
    title: "The panel with “prod-db” crashed",
    hint: "Your other sessions are still running.",
    action: "Retry",
    glyph: "lucide-refresh-cw",
  },
  {
    kind: "dialog",
    size: "dialog",
    testId: "dialog-crash",
    title: "A dialog crashed",
    hint: "Your sessions and panels are still running.",
    action: "Close",
    glyph: "lucide-x",
  },
];

for (const win of WINDOWS) {
  test.describe(`at ${win.name}`, () => {
    test.use({ viewport: { width: win.width, height: win.height } });

    for (const theme of THEMES) {
      for (const k of KINDS) {
        test(`the ${k.kind} crash screen fits at ${win.name} in ${theme}`, async ({ page }) => {
          await checkCrashScreen(page, k, win.name, theme);
        });
      }

      test(`the root crash screen names its export at ${win.name} in ${theme}`, async ({
        page,
      }) => {
        await checkRootExport(page, win.name, theme);
      });
    }
  });
}

async function checkCrashScreen(
  page: Page,
  { kind, size, testId, title, hint, action, glyph, keepsFailingAction }: Kind,
  windowName: string,
  theme: (typeof THEMES)[number]
): Promise<void> {
  await page.goto(`/tests/visual/harness/crash-screens.html?theme=${theme}&kind=${kind}`);
  const screen = page.locator(id(testId));
  await expect(screen).toBeVisible();
  await expect(screen).toHaveAttribute("data-size", size);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  // The dialog's crash is named by the Modal's title, not repeated inside.
  const named = kind === "dialog" ? page.locator(id("dialog-crash-modal")) : screen;
  await expect(named).toContainText(title);
  await expect(page.locator(id(`${testId}-hint`))).toContainText(hint);
  await expect(page.locator(id(`${testId}-action`))).toHaveText(action);
  const second = page.locator(id(`${testId}-keeps-failing-action`));
  if (keepsFailingAction) {
    await expect(second).toHaveText(keepsFailingAction);
    await expect(second.locator("svg.lucide-list-x")).toHaveCount(1);
  } else {
    await expect(second).toHaveCount(0);
  }
  await expect(page.locator(`${id(`${testId}-action`)} svg.${glyph}`)).toHaveCount(1);
  for (const suffix of ["copy", "report", "export"]) {
    await expect(page.locator(id(`${testId}-${suffix}`))).toBeVisible();
  }
  // One glyph per action (#8573): the same as the viewer, Settings and the menu.
  await expect(page.locator(`${id(`${testId}-report`)} svg.lucide-bug`)).toHaveCount(1);
  await expect(page.locator(`${id(`${testId}-export`)} svg.lucide-file-archive`)).toHaveCount(1);
  // The stack is behind the disclosure, not dumped first.
  await expect(page.getByText("TerminalToolbar.tsx:142:31")).toBeHidden();
  if (kind === "panel") await expect(page.locator(id("healthy-panel"))).toBeVisible();

  const issues = await page.evaluate(auditLayout, {
    root: kind === "dialog" ? id("dialog-crash-modal") : id(testId),
    styledClasses: STYLED_CLASSES,
  });
  expect(issues, JSON.stringify(issues, null, 2)).toEqual([]);
  const shot = join(DIR, `${kind}-${windowName}-${theme}`);
  await page.screenshot({ path: `${shot}.png` });

  await page
    .locator(id(`${testId}-details`))
    .locator("summary")
    .click();
  await expect(page.getByText("TerminalToolbar.tsx:142:31")).toBeVisible();
  await page.screenshot({ path: `${shot}-details.png` });
}

/** The root screen after Export diagnostics: the saved zip with Show in folder (#10270). */
async function checkRootExport(
  page: Page,
  windowName: string,
  theme: (typeof THEMES)[number]
): Promise<void> {
  await page.goto(`/tests/visual/harness/crash-screens.html?theme=${theme}&kind=root`);
  await expect(page.locator(id("root-crash"))).toBeVisible();
  await page.locator(id("root-crash-export")).click();
  await page.locator(id("diagnostics-export-dialog")).waitFor();
  await page.locator(id("diagnostics-export-save")).click();
  await expect(page.locator(id("diagnostics-export-dialog"))).toHaveCount(0);

  const saved = page.locator(id("root-crash-saved-export"));
  await expect(saved).toContainText("Saved termihub-diagnostics-2027-01-02.zip (4 files)");
  await expect(saved).not.toContainText("Downloads");
  const reveal = page.locator(id("root-crash-reveal-export"));
  await expect(reveal.locator("svg.lucide-folder-open")).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  const issues = await page.evaluate(auditLayout, {
    root: id("root-crash"),
    styledClasses: STYLED_CLASSES,
  });
  expect(issues, JSON.stringify(issues, null, 2)).toEqual([]);
  await page.screenshot({ path: join(DIR, `root-exported-${windowName}-${theme}.png`) });

  await reveal.click();
  await expect
    .poll(() => page.evaluate(() => (window as { __revealedFolders?: string[] }).__revealedFolders))
    .toEqual(["C:/Users/visual/Downloads"]);
  await expect(page.locator(id("root-crash-export-status"))).toHaveText("");
}
