/**
 * #8930: the sidebar file browser of an SSH session whose link dropped. The
 * browser says the connection was lost, offers Reconnect (the editor banner's
 * action and glyph), and dims the last known listing. Captured at 800x600 and
 * 1280x800, in dark and light; screenshots land in
 * screens/file-browser-session-link/.
 *
 * #8996: a listing that fails on the dropped link adds no second notice, and
 * a session lost for good offers "Start new shell" instead of Reconnect.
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
import { LINK_TARGET_CUT, LISTING_NAMES, listingIn } from "./harness/fileListing";
import type { VisualScenario } from "./harness/mockBackend";

const SIDEBAR = id("sidebar");
const REMOTE_DIR = "/srv/app";

const STATES = {
  "link-down":
    "The SSH session behind the file browser dropped: is it clear the list is stale, and how to get it back?",
  "link-down-listing-failed":
    "A listing failed on the dropped link: is the loss named once, with one Reconnect?",
  "session-lost":
    "The live session can't be resumed: does the line offer a way back that works, not Reconnect?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("file-browser-session-link", STATES);

/** An SSH terminal whose session lists files. */
const SCENARIO: VisualScenario = {
  terminal: true,
  builtinTypes: true,
  answers: { session_list_files: listingIn(REMOTE_DIR) },
  // The backend's region: the sidebar shows the session's listing.
  fileBrowserView: {
    mode: "session",
    local: { path: "/", entries: [], loading: false, error: null },
    session: { path: REMOTE_DIR, entries: listingIn(REMOTE_DIR), loading: false, error: null },
    clipboard: null,
  },
};

/** Boot, open the SSH terminal, show its listing in the Files sidebar; return the tab id. */
async function openSshFiles(page: Page, theme: string): Promise<string> {
  await boot(page, SCENARIO, theme);
  await store(
    page,
    "addTab",
    "build.example.com",
    "ssh",
    { type: "ssh", config: { host: "build.example.com", port: 22, username: "ci" } },
    { contentType: "terminal" }
  );
  const tabId = await page.evaluate(() => {
    const state = window.__visual.store.getState() as unknown as {
      tabContent: Record<string, { id: string; contentType: string }>;
    };
    return Object.values(state.tabContent).find((t) => t.contentType === "terminal")?.id ?? null;
  });
  expect(tabId, "the SSH terminal tab").not.toBeNull();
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
  await expect(page.locator(SIDEBAR).getByText(LISTING_NAMES.notes)).toBeVisible();
  return tabId as string;
}

test.beforeAll(() => CAPTURES.writeIndex());

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`file browser session link at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("a dropped session: lost line with Reconnect, dimmed listing", async ({ page }) => {
        const tabId = await openSshFiles(page, theme);
        await page.evaluate(
          (tid) =>
            window.__visual.setSessions({
              [tid]: {
                status: "failed",
                error: "timed out",
                reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
              },
            }),
          tabId
        );
        const banner = page.locator(id("file-browser-link-banner"));
        await expect(banner).toContainText("The connection to build.example.com was lost.");
        await expect(page.locator(id("file-browser-link-reconnect"))).toBeVisible();
        await expect(page.locator(id("file-browser-list"))).toHaveAttribute("data-stale", "true");
        await restPointer(page);
        await CAPTURES.shoot(page, "link-down", win, theme, SIDEBAR, [LINK_TARGET_CUT]);
      });

      test("a listing fails on the dropped link: one notice, one Reconnect", async ({ page }) => {
        const tabId = await openSshFiles(page, theme);
        await page.evaluate(
          (tid) =>
            window.__visual.setSessions({
              [tid]: {
                status: "failed",
                error: "timed out",
                reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
              },
            }),
          tabId
        );
        await expect(page.locator(id("file-browser-link-banner"))).toBeVisible();
        // The next listing fails for the lost connection.
        await page.evaluate(() => {
          const scenario = window.__VISUAL_SCENARIO__!;
          delete scenario.answers!.session_list_files;
          scenario.rejects = {
            session_list_files: { code: "connection_lost", message: "SFTP not connected" },
          };
          window.__VISUAL_INVOKED__ = [];
        });
        await store(page, "refreshSession");
        await expect
          .poll(() => page.evaluate(() => window.__VISUAL_INVOKED__ ?? []))
          .toContain("session_list_files");
        await expect(page.locator(`${SIDEBAR} .file-browser__error`)).toHaveCount(0);
        await expect(page.locator(SIDEBAR).getByRole("button", { name: /Reconnect/ })).toHaveCount(
          1
        );
        await restPointer(page);
        await CAPTURES.shoot(page, "link-down-listing-failed", win, theme, SIDEBAR, [
          LINK_TARGET_CUT,
        ]);
      });

      test("a session lost for good: Start new shell, no Reconnect", async ({ page }) => {
        const tabId = await openSshFiles(page, theme);
        await page.evaluate(
          (tid) =>
            window.__visual.setSessions({
              [tid]: {
                status: "sessionLost",
                endReason: "error",
                reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
              },
            }),
          tabId
        );
        const banner = page.locator(id("file-browser-link-banner"));
        await expect(banner).toContainText("The session on build.example.com can't be resumed.");
        await expect(page.locator(id("file-browser-link-new-shell"))).toHaveText("Start new shell");
        await expect(page.locator(id("file-browser-link-reconnect"))).toHaveCount(0);
        await restPointer(page);
        await CAPTURES.shoot(page, "session-lost", win, theme, SIDEBAR, [LINK_TARGET_CUT]);
      });
    });
  }
}
