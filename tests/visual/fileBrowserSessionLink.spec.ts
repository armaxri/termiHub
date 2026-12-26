/**
 * #8930: the sidebar file browser of an SSH session whose link dropped. The
 * browser says the connection was lost, offers Reconnect (the editor banner's
 * action and glyph), and dims the last known listing. Captured at 800x600 and
 * 1280x800, in dark and light; screenshots land in
 * screens/file-browser-session-link/.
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
import { LISTING_NAMES, listingIn } from "./harness/fileListing";
import type { VisualScenario } from "./harness/mockBackend";

const SIDEBAR = id("sidebar");
const REMOTE_DIR = "/srv/app";

const STATES = {
  "link-down":
    "The SSH session behind the file browser dropped: is it clear the list is stale, and how to get it back?",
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
        await CAPTURES.shoot(page, "link-down", win, theme, SIDEBAR);
      });
    });
  }
}
