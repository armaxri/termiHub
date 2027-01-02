/**
 * #10184: Move to… / Copy to… of a file on a server. Under the path field
 * the dialog lists Up and the current folder's sub-folders, the host's file
 * bookmarks and its recent destinations; a click on a folder names it in the
 * field. While the field names the folder the file is already in, Move is
 * off and says why. Captured at 800x600 and 1280x800, in dark and light;
 * screenshots land in screens/file-browser-move-to/.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts fileBrowserMoveTo --workers=1`.
 */

import { expect, test, type Page } from "./visualTest";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  showSidebar,
  store,
} from "./captureKit";
import { LISTING_NAMES, listingIn } from "./harness/fileListing";
import type { VisualScenario } from "./harness/mockBackend";
import { parkPointer } from "./parkPointer";

const DIALOG = id("move-to-dialog");
const REMOTE_DIR = "/srv/app";
/** The bookmark scope of the SSH tab below (`fileBookmarkScope`). */
const SCOPE = "host:ssh:ci@build.example.com:22";

const STATES = {
  "same-folder":
    "Open Move to… on a file on a server: can I see where I can move it, and why Move is off here?",
  "folder-picked":
    "Pick a sub-folder in Move to…: is it clear which folder the file goes to, and that Move is on?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("file-browser-move-to", STATES);

/** An SSH terminal whose session lists files, with two bookmarks on the host. */
const SCENARIO: VisualScenario = {
  terminal: true,
  builtinTypes: true,
  answers: {
    session_list_files: listingIn(REMOTE_DIR),
    list_file_browser_bookmarks: [
      { id: "bm-www", scope: SCOPE, path: "/var/www", name: "www", createdAt: "" },
      { id: "bm-backups", scope: SCOPE, path: "/srv/backups", name: "Backups", createdAt: "" },
    ],
  },
  fileBrowserView: {
    mode: "session",
    local: { path: "/", entries: [], loading: false, error: null },
    session: { path: REMOTE_DIR, entries: listingIn(REMOTE_DIR), loading: false, error: null },
    clipboard: null,
  },
};

test.beforeAll(() => CAPTURES.writeIndex());

/** Boot with an SSH terminal browsing `/srv/app`, with a recent destination on the host. */
async function openSshFiles(page: Page, theme: string): Promise<void> {
  await page.addInitScript((scope) => {
    window.localStorage.setItem(
      "termihub.moveDestinations",
      JSON.stringify({ [scope]: ["/srv/archive/2026"] })
    );
  }, SCOPE);
  await boot(page, SCENARIO, theme);
  await store(
    page,
    "addTab",
    "build.example.com",
    "ssh",
    { type: "ssh", config: { host: "build.example.com", port: 22, username: "ci" } },
    { contentType: "terminal" }
  );
  await showSidebar(page, "files");
  // The harness's SSH type does not advertise file browsing; the app's does.
  await page.evaluate(() => {
    const st = window.__visual.store as unknown as {
      getState: () => { connectionTypes: { typeId: string; capabilities: object }[] };
      setState: (patch: object) => void;
    };
    st.setState({
      connectionTypes: st
        .getState()
        .connectionTypes.map((t) =>
          t.typeId === "ssh" ? { ...t, capabilities: { ...t.capabilities, fileBrowser: true } } : t
        ),
    });
  });
  await expect(page.locator(id(`file-row-${LISTING_NAMES.notes}`))).toBeVisible();
}

/** Open Move to… from the notes file's row menu. */
async function openMoveTo(page: Page): Promise<void> {
  const name = LISTING_NAMES.notes;
  await page.locator(id(`file-row-${name}`)).hover();
  await page.locator(id(`file-row-menu-${name}`)).click();
  await page.locator(id("file-menu-move-to")).click();
  await expect(page.locator(DIALOG)).toBeVisible();
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`Move to… on a server at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("opens on the file's own folder: the picker, and Move off with its reason", async ({
        page,
      }) => {
        await openSshFiles(page, theme);
        await openMoveTo(page);
        const dialog = page.locator(DIALOG);
        await expect(dialog.locator(id("move-to-folder-up"))).toBeVisible();
        await expect(dialog.locator(id("move-to-folder-entry"))).toHaveCount(5);
        await expect(dialog.locator(id("move-to-bookmark"))).toHaveCount(2);
        await expect(dialog.locator(id("move-to-recent"))).toHaveText("/srv/archive/2026");
        await expect(dialog.locator(id("move-to-same-folder"))).toHaveText(
          "The items are already in this folder"
        );
        await expect(dialog.locator(id("move-to-submit"))).toHaveAttribute("aria-disabled", "true");
        await parkPointer(page);
        await CAPTURES.shoot(page, "same-folder", win, theme, DIALOG);
      });

      test("a sub-folder picked: named in the field, drawn selected, Move on", async ({ page }) => {
        await openSshFiles(page, theme);
        await openMoveTo(page);
        const dialog = page.locator(DIALOG);
        await dialog.getByRole("button", { name: "releases, folder" }).click();
        await expect(dialog.locator(id("move-to-destination"))).toHaveValue(
          `${REMOTE_DIR}/releases`
        );
        await expect(dialog.locator(id("move-to-same-folder"))).toHaveCount(0);
        await expect(dialog.locator(id("move-to-submit"))).not.toHaveAttribute(
          "aria-disabled",
          "true"
        );
        await parkPointer(page);
        await CAPTURES.shoot(page, "folder-picked", win, theme, DIALOG);
      });
    });
  }
}
