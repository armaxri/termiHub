/**
 * #7185: the local file browser on Windows. The path bar starts with a
 * "This PC" drive menu listing the logical drives (a labelled disk, a USB
 * stick, a mapped network drive) and marks the current one. Entries the
 * backend flags with the Windows hidden attribute (NTUSER.DAT, AppData,
 * desktop.ini) are dimmed like dotfiles. Captured with a Windows user agent at
 * the default and the minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts fileBrowserDrives --workers=1`.
 * The shots land in `test-results/screens/file-browser-drives/`.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  showSidebar,
  store,
} from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";

const SIDEBAR = id("sidebar");
const MENU = "[role=menu]";

const STATES = {
  "drive-menu": "Reach another drive on Windows: are the drives listed, and which one am I on?",
  "drive-error":
    "The drives can't be read: does the menu say why, and can I try again without closing it?",
  "profile-hidden":
    "Browse a Windows profile folder: do NTUSER.DAT, AppData and desktop.ini read as hidden?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("file-browser-drives", STATES);

const WINDOWS_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/120.0.0.0 Safari/537.36";

const STAMP = "2026-11-02T09:30:00Z";

/** A Windows profile folder as the local listing sends it (#7185). */
const PROFILE = [
  { name: "AppData", dir: true, hidden: true },
  { name: "Desktop", dir: true },
  { name: "Documents", dir: true },
  { name: "Downloads", dir: true },
  { name: "desktop.ini", hidden: true },
  { name: "notes.txt" },
  { name: "NTUSER.DAT", hidden: true },
  { name: "ntuser.ini", hidden: true },
].map((row) => ({
  name: row.name,
  path: `C:/${row.name}`,
  isDirectory: row.dir ?? false,
  size: row.dir ? 0 : 2_048,
  modified: STAMP,
  permissions: null,
  writable: null,
  ...(row.hidden ? { hidden: true } : {}),
}));

const DRIVES = [
  { path: "C:/", letter: "C:", label: "Windows", kind: "fixed" },
  { path: "D:/", letter: "D:", label: "Data", kind: "fixed" },
  { path: "E:/", letter: "E:", label: null, kind: "removable" },
  { path: "Z:/", letter: "Z:", label: null, kind: "network" },
];

const SCENARIO: VisualScenario = {
  terminal: true,
  fileListing: true,
  answers: { local_list_dir: PROFILE, local_list_drives: DRIVES },
};

test.use({ userAgent: WINDOWS_UA });
test.beforeAll(() => CAPTURES.writeIndex());

/** The drive listing fails (#8319). */
const DRIVES_FAIL: VisualScenario = {
  terminal: true,
  fileListing: true,
  answers: { local_list_dir: PROFILE },
  rejects: { local_list_drives: "Access is denied. (os error 5)" },
};

/** Boot with a local terminal and show the Files sidebar. */
async function openFiles(page: Page, theme: string, scenario = SCENARIO): Promise<void> {
  await boot(page, scenario, theme);
  await store(
    page,
    "addTab",
    "Shell",
    "local",
    { type: "local", config: {} },
    {
      contentType: "terminal",
    }
  );
  await showSidebar(page, "files");
  await page.locator(id("file-browser-drives")).waitFor();
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`file browser drives at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("drive menu and an attribute-hidden listing", async ({ page }) => {
        await openFiles(page, theme);
        await page.locator(id("file-row-NTUSER.DAT")).waitFor();
        for (const name of ["AppData", "NTUSER.DAT", "desktop.ini"]) {
          await expect(page.locator(`${id(`file-row-${name}`)} .file-browser__name`)).toHaveClass(
            /file-browser__name--hidden/
          );
        }
        await expect(
          page.locator(`${id("file-row-Documents")} .file-browser__name`)
        ).not.toHaveClass(/file-browser__name--hidden/);
        await restPointer(page);
        await CAPTURES.shoot(page, "profile-hidden", win, theme, SIDEBAR);

        await page.locator(id("file-browser-drives")).click();
        await page.locator(id("file-browser-drive-Z:")).waitFor();
        await expect(page.locator(id("file-browser-drive-C:"))).toContainText("Windows (C:)");
        await expect(page.locator(id("file-browser-drive-E:"))).toContainText(
          "Removable Disk (E:)"
        );
        await expect(page.locator(id("file-browser-drive-Z:"))).toContainText("Network Drive (Z:)");
        await CAPTURES.shoot(page, "drive-menu", win, theme, MENU);
      });

      test("a failed drive list says why and offers Try again (#8319)", async ({ page }) => {
        await openFiles(page, theme, DRIVES_FAIL);
        await page.locator(id("file-browser-drives")).click();
        const error = page.locator(id("file-browser-drives-error"));
        await expect(error).toContainText("Couldn't read the drives");
        await expect(error).toContainText("Access is denied. (os error 5)");
        const retry = page.locator(id("file-browser-drives-retry"));
        await expect(retry).toHaveText("Try again");
        await expect(retry.locator(".lucide-refresh-cw")).toHaveCount(1);
        await CAPTURES.shoot(page, "drive-error", win, theme, MENU);
        // Try again reads the drives again and keeps the menu open.
        await retry.click();
        await expect(page.locator(MENU)).toBeVisible();
        await expect(error).toBeVisible();
      });
    });
  }
}
