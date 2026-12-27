/**
 * #8930: the sidebar file browser of an SSH session whose link dropped. The
 * browser says the connection was lost, offers Reconnect (the editor banner's
 * action and glyph), and dims the last known listing. #9601: a failed session
 * reads "Connection failed" with Retry, as the terminal beside it does. Captured at 800x600 and
 * 1280x800, in dark and light; screenshots land in
 * screens/file-browser-session-link/.
 *
 * #8996: a listing that fails on the dropped link adds no second notice, and
 * a session lost for good offers "Start new shell" instead of Reconnect.
 *
 * #9176 (after #9131): with the link down, the lost-link line names the
 * session's transfers that wait for it, and the docked Transfers panel shows
 * the retried attempt ("Connection lost, retrying (2 of 3)…") and the parked
 * transfer ("Waiting for ci@build.example.com (SFTP) to reconnect"), both amber.
 * Screenshots of the panel land in screens/transfer-link-rows/.
 *
 * #9192: that waiting status is cut at the status cell's cap; a hover names
 * the whole label in the shared tooltip.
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
import { linkTransfers, RETRYING_NAME, WAITING_NAME } from "./harness/linkTransfers";
import type { VisualScenario } from "./harness/mockBackend";

const SIDEBAR = id("sidebar");
const REMOTE_DIR = "/srv/app";
/** The parked transfer's status: its host as the Transfers panel labels it (#9192). */
const WAITING_LABEL = "Waiting for ci@build.example.com (SFTP) to reconnect";

const STATES = {
  "link-down":
    "The SSH session behind the file browser dropped: is it clear the list is stale, and how to get it back?",
  "link-down-listing-failed":
    "A listing failed on the dropped link: is the loss named once, with one Retry?",
  "session-lost":
    "The live session can't be resumed: does the line offer a way back that works, not Reconnect?",
  "link-down-waiting-transfers":
    "Transfers wait for the dropped link: does the lost line name them and say they resume?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("file-browser-session-link", STATES);

const ROW_STATES = {
  "retrying-and-waiting":
    "The link dropped mid-transfer: is it clear one transfer is being retried and one waits for the reconnect?",
  "waiting-label-tooltip":
    "The waiting row's status is cut at its cap: does a hover name the whole label, not the engine's words?",
} as const;
type RowState = keyof typeof ROW_STATES;

const ROW_CAPTURES = new CaptureSet<RowState>("transfer-link-rows", ROW_STATES);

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

test.beforeAll(() => {
  CAPTURES.writeIndex();
  ROW_CAPTURES.writeIndex();
});

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`file browser session link at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("a failed session: the terminal's heading and Retry, dimmed listing", async ({
        page,
      }) => {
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
        // The terminal's words for a failed connection (#9601).
        await expect(banner.locator(".ui-pane-notice__heading")).toHaveText("Connection failed");
        await expect(banner).toContainText("The connection to build.example.com was lost.");
        await expect(banner).toContainText("Retry restores the session's tab and this list.");
        await expect(page.locator(id("file-browser-link-reconnect"))).toHaveText("Retry");
        await expect(page.locator(id("file-browser-list"))).toHaveAttribute("data-stale", "true");
        await restPointer(page);
        await CAPTURES.shoot(page, "link-down", win, theme, SIDEBAR, [LINK_TARGET_CUT]);
      });

      test("a listing fails on the dropped link: one notice, one Retry", async ({ page }) => {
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
        await expect(
          page.locator(SIDEBAR).getByRole("button", { name: /^(Retry|Reconnect)$/ })
        ).toHaveCount(1);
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

      test("a dropped session with waiting transfers: named in the line and the panel", async ({
        page,
      }) => {
        const tabId = await openSshFiles(page, theme);
        const sessionId = await page.evaluate(
          () =>
            (window.__visual.store.getState() as unknown as { sessionFileBrowserId: string | null })
              .sessionFileBrowserId
        );
        expect(sessionId, "the browsed session").not.toBeNull();
        await page.evaluate(
          (rows) => window.__visual.setTransfers(rows),
          linkTransfers(sessionId!)
        );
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
        await expect(banner).toContainText("2 transfers wait for the connection");
        await expect(banner).toContainText(RETRYING_NAME);
        await expect(banner).toContainText(WAITING_NAME);
        // #9405: the line says what the panel header says. Neither transfer
        // moves while the link is down, so neither reads "in progress".
        const line = page.locator(id("file-browser-transfer-summary"));
        await expect(line).toHaveText("2 waiting for reconnect");
        await expect(line).toHaveClass(/transfer-summary-chip--warning/);
        await restPointer(page);
        await CAPTURES.shoot(page, "link-down-waiting-transfers", win, theme, SIDEBAR, [
          LINK_TARGET_CUT,
        ]);

        const panel = page.locator(id("transfer-queue"));
        await expect(panel).toBeVisible();
        await expect(panel.locator(id("transfer-queue-summary"))).toHaveText(
          "2 waiting for reconnect"
        );
        const statuses = panel.locator(id("transfer-row-status"));
        await expect(
          statuses.filter({ hasText: "Connection lost, retrying (2 of 3)…" })
        ).toHaveCount(1);
        await expect(
          statuses.filter({ hasText: /^Waiting for \S*build\.example\.com.* to reconnect$/ })
        ).toHaveCount(1);
        await expect(panel.locator(".ui-progress--warning")).toHaveCount(2);
        await ROW_CAPTURES.shoot(page, "retrying-and-waiting", win, theme, id("transfer-queue"));

        // #9192: the waiting status is cut at the cell's cap. Its whole label
        // stays reachable: in the DOM (its accessible name) and, when cut, in
        // the shared tooltip on hover, never the engine's raw message.
        const waiting = statuses.filter({ hasText: /^Waiting for/ });
        const waitingText = waiting.locator(".transfer-row__status-text");
        await expect(waitingText).toHaveText(WAITING_LABEL);
        expect(await waiting.getAttribute("title"), "no native title").toBeNull();
        const cut = await waitingText.evaluate((el) => el.scrollWidth > el.clientWidth);
        if (win.width <= 800) expect(cut, "cut at the small window").toBe(true);
        if (cut) {
          // The first pointer contact arms the tooltip; it opens on the next move.
          const box = (await waitingText.boundingBox())!;
          await page.mouse.move(box.x + 4, box.y + box.height / 2);
          await page.mouse.move(box.x + 8, box.y + box.height / 2);
          await expect(page.getByRole("tooltip")).toHaveText(WAITING_LABEL);
        }
        await ROW_CAPTURES.shoot(page, "waiting-label-tooltip", win, theme, id("transfer-queue"));
      });
    });
  }
}
