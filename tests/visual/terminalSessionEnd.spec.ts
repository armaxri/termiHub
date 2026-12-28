/**
 * #7931: the terminal's drop and end states, so a reviewer can grade the
 * recovery surfaces from screenshots. Each state is the `session-lifecycle`
 * record the backend folds (the mock pushes it through `__visual.setSessions`,
 * no network): the reconnect strip while auto-reconnect runs, the give-up
 * after the last attempt, the server closing the link and a timeout, a drop
 * with auto-reconnect off, a rejected sign-in, a session lost after the link
 * came back, a local process that exited non-zero, a Docker shell the image
 * lacks that exited at once (#8753), an unplugged serial device,
 * a session another desktop took over, the view-mode banner after the strip is
 * dismissed (#8040), and the same ends on background tabs
 * (their tab-strip marks; the connecting mark under reduced motion).
 *
 * At the default and the minimum window, in dark and light, audited for layout.
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts terminalSessionEnd.spec --workers=1`.
 * The shots land in `test-results/screens/terminal-session-end/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  type CaptureWindow,
} from "./captureKit";

const STATES = {
  "reconnect-strip":
    "My SSH link dropped and auto-reconnect is running: what happened, which attempt is this, can I retry now or stop?",
  "retries-exhausted":
    "Every reconnect attempt failed: why did it end, and how do I try again from here?",
  "server-closed": "The server closed my SSH session: is it clear the server ended it, what now?",
  "view-mode":
    "I dismissed the session-end strip to read the scrollback: does the banner still say it ended, and look like the strip it replaced?",
  "timed-out": "My SSH session timed out: is it clear it timed out rather than ended, what now?",
  "auto-reconnect-off":
    "The link dropped on a connection with auto-reconnect off: why did nothing retry, and where do I turn it on?",
  "auth-failed":
    "The server rejected my password while reconnecting: what failed, and how do I enter a new one?",
  "session-lost":
    "The agent link came back but my shell is gone: is it clear the session ended, how do I start a new one?",
  exited:
    "My local shell's process exited with code 1: is it clear it exited, how do I restart it?",
  "shell-start-failed":
    "My Docker connection's Shell is zsh, which the Alpine image lacks: is it clear the shell never started, and that the fix is the Shell setting, not Restart?",
  "serial-unplugged":
    "I unplugged the serial device: is the tab waiting for it, and does it say my typing is paused?",
  evicted: "Another desktop took this session over: is it still running, and how do I reclaim it?",
  "background-tabs":
    "Several background tabs ended in different ways: can I tell from the tab strip which dropped, exited, failed or is still connecting?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("terminal-session-end", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

const NOTICE = id("terminal-disconnect-overlay");
/** The terminal element while its input is paused: its cursor is hidden (#9117). */
const INPUT_PAUSED = '[data-input-paused="true"]';

/** The saved SSH connection of the wire fixture, so the editor link has a target. */
const BUILD_BOX = "Work/Build Box";

const SSH = {
  type: "ssh",
  config: { host: "build.example.com", port: 22, username: "ci", autoReconnect: true },
};
const SSH_NO_RECONNECT = {
  type: "ssh",
  config: { host: "build.example.com", port: 22, username: "ci", autoReconnect: false },
};
const SSH_PASSWORD = {
  type: "ssh",
  config: {
    host: "build.example.com",
    port: 22,
    username: "ci",
    authMethod: "password",
    autoReconnect: true,
  },
};
const SERIAL = {
  type: "serial",
  config: { port: "/dev/tty.usbserial-A10K3P2Q", baudRate: 115200 },
};
const LOCAL = { type: "local", config: {} };
const DOCKER_ZSH = { type: "docker", config: { image: "alpine:3.20", shell: "zsh" } };

const ESC = "\x1b[";
const PROMPT = `${ESC}1;32mci@build-01${ESC}0m:${ESC}1;34m~/app${ESC}0m$ `;

/** Output the drop leaves in the scrollback, so the shot shows it stays readable. */
const SCROLLBACK = [
  `${PROMPT}cargo build --release`,
  `${ESC}1;32m   Compiling${ESC}0m termihub-core v0.1.0`,
  `${ESC}1;32m   Compiling${ESC}0m termihub v0.1.0`,
  `${ESC}1;32m    Finished${ESC}0m release [optimized] target(s) in 41.27s`,
  `${PROMPT}tail -f /var/log/app.log`,
  "09:15:02 INFO  GET  /products        200  12ms",
  "09:15:03 INFO  GET  /products/42     200   8ms",
  "09:15:05 WARN  slow query: stock lookup took 312ms",
  "",
].join("\r\n");

/**
 * #8040: every notice is the one pane notice, so the icon, the heading and the
 * dismiss control measure the same in every state.
 */
async function expectOnePaneNotice(page: Page, notice: string): Promise<void> {
  const look = await page.locator(notice).evaluate((el) => {
    const icon = el.querySelector(".ui-pane-notice__icon > *")?.getBoundingClientRect();
    const heading = el.querySelector(".ui-pane-notice__heading");
    const style = heading ? getComputedStyle(heading) : null;
    return {
      pane: el.classList.contains("ui-pane-notice"),
      icon: icon ? [Math.round(icon.width), Math.round(icon.height)] : null,
      heading: style ? [style.fontSize, style.fontWeight] : null,
    };
  });
  expect(look.pane, "the notice is the shared pane notice").toBe(true);
  expect(look.icon, "one icon size").toEqual([16, 16]);
  expect(look.heading?.[1], "a semibold heading").toBe("600");
}

/**
 * #8496: a failure's cause reads one way in every strip, as on the connect
 * screen: the shared cause block (a one-line hint, the backend's words behind
 * "Details"), never a bordered error box or a bare error line.
 */
async function expectOneCausePresentation(page: Page, cause: string): Promise<void> {
  await expect(page.locator(cause)).toHaveClass(/terminal-failure-cause/);
  await expect(page.locator(`${NOTICE} .terminal-disconnect-overlay__error-box`)).toHaveCount(0);
  await expect(page.locator(NOTICE)).not.toContainText("thub-code");
}

/**
 * #8763: in a narrow pane (800x600 with the sidebar open) the actions move to
 * a row under the text, starting at the text's left edge, so the text gets
 * the full width and the strip stays short. At the default window they stay
 * beside the text, as before.
 */
async function expectActionsFitThePane(page: Page, win: CaptureWindow, maxNarrowHeight: number) {
  const box = await page.locator(NOTICE).evaluate((el) => {
    const rect = (sel: string) => {
      const r = el.querySelector(sel)!.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width };
    };
    return {
      height: el.getBoundingClientRect().height,
      body: rect(".ui-pane-notice__body"),
      actions: rect(".ui-pane-notice__actions"),
    };
  });
  if (win.width >= 1280) {
    expect(box.actions.left, "the actions sit beside the text").toBeGreaterThanOrEqual(
      box.body.right
    );
    return;
  }
  expect(box.actions.top, "the actions sit under the text").toBeGreaterThanOrEqual(box.body.bottom);
  expect(Math.abs(box.actions.left - box.body.left), "aligned to the text start").toBeLessThan(2);
  expect(box.body.width, "the text takes the full width").toBeGreaterThan(300);
  expect(box.height, "the strip stays short").toBeLessThanOrEqual(maxNarrowHeight);
}

/** The lucide glyph name an icon draws (`lucide-wifi-off`), from its classes. */
async function glyphOf(page: Page, selector: string): Promise<string | undefined> {
  const classes = (await page.locator(selector).first().getAttribute("class")) ?? "";
  return classes.split(/\s+/).find((c) => c.startsWith("lucide-"));
}

/**
 * #8279: an ended tab's mark draws the icon its pane's notice draws for the
 * same cause, so the tab never says "you disconnected" over a dropped link.
 */
async function expectTabMarkMatchesPane(page: Page, tab: string, paneIcon: string): Promise<void> {
  const pane = await glyphOf(page, paneIcon);
  expect(pane, "the pane draws an icon").toBeTruthy();
  expect(await glyphOf(page, `${id(`tab-state-dot-${tab}`)} svg`), "tab mark == pane icon").toBe(
    pane
  );
}

/** A connected record, the state every tab starts from. */
const CONNECTED = { status: "connected", reconnect: { phase: "idle", attempt: 0, delayMs: 0 } };

/** Open a terminal tab and return its id. */
async function openTab(
  page: Page,
  title: string,
  config: { type: string; config: Record<string, unknown> },
  options: Record<string, unknown> = {}
): Promise<string> {
  return page.evaluate(
    ([t, cfg, opts]) =>
      window.__visual.store
        .getState()
        .addTab(t, cfg.type, cfg, { contentType: "terminal", ...opts }) as string,
    [title, config, options] as const
  );
}

/** The backend session id the tab is bound to, once its connect resolved. */
async function sessionOf(page: Page, tabId: string): Promise<string> {
  await expect
    .poll(() =>
      page.evaluate(
        (t) =>
          (
            window.__visual.store.getState() as unknown as {
              tabContent: Record<string, { sessionId?: string | null }>;
            }
          ).tabContent[t]?.sessionId ?? null,
        tabId
      )
    )
    .not.toBeNull();
  return page.evaluate(
    (t) =>
      (
        window.__visual.store.getState() as unknown as {
          tabContent: Record<string, { sessionId: string }>;
        }
      ).tabContent[t].sessionId,
    tabId
  );
}

/** The tab's xterm buffer as one string, whitespace removed (so wrapping does not matter). */
function shownText(page: Page, tabId: string): Promise<string> {
  return page.evaluate((sel) => {
    interface XtermLike {
      buffer: {
        active: {
          length: number;
          getLine(i: number): { translateToString(trim: boolean): string } | undefined;
        };
      };
    }
    const el = document.querySelector(sel) as (Element & { _xtermInstance?: XtermLike }) | null;
    const buffer = el?._xtermInstance?.buffer.active;
    if (!buffer) return "";
    return Array.from({ length: buffer.length }, (_, i) =>
      buffer.getLine(i)?.translateToString(true)
    )
      .join("")
      .replace(/\s/g, "");
  }, `[data-testid="terminal-renderer-${tabId}"]`);
}

/**
 * Write `text` into the tab's terminal and wait until it shows (#7980).
 *
 * The output listener attaches just after the connect resolves, so an emit can
 * land before it and be dropped. A terminal that never got output never moves
 * its cursor, so xterm never places its input textarea, which the layout audit
 * then reports as a control squeezed to 0x0. Emit until the text is in the
 * buffer; each try first waits a moment for the last emit, so it lands once.
 */
async function output(page: Page, tabId: string, text: string): Promise<void> {
  const session = await sessionOf(page, tabId);
  await expect(page.locator(id(`terminal-renderer-${tabId}`))).toBeAttached();
  // Let the terminal mount and fit before the output arrives.
  await page.waitForTimeout(400);
  // The last line the text prints, as `shownText` reads it.
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\x1b\[[0-9;]*m/g, "").split("\r\n");
  const marker = plain
    .filter((line) => line.trim() !== "")
    .at(-1)!
    .replace(/\s/g, "");
  const emit = () =>
    page.evaluate(
      ([sid, data]) => {
        const bytes = new TextEncoder().encode(data);
        const base64 = btoa(String.fromCharCode(...bytes));
        return window.__visual.emit("terminal-output", { session_id: sid, data: base64 });
      },
      [session, text] as const
    );
  await emit();
  await expect
    .poll(
      async () => {
        await page.waitForTimeout(300);
        const shown = await shownText(page, tabId);
        if (!shown.includes(marker)) await emit();
        return shown;
      },
      { message: "the terminal to show its output", timeout: 15_000 }
    )
    .toContain(marker);
}

/** Push the `session-lifecycle` records, by tab id. */
async function setSessions(page: Page, sessions: Record<string, unknown>): Promise<void> {
  await page.evaluate((s) => window.__visual.setSessions(s), sessions);
}

/**
 * End the tab's session as the backend does on a drop (#9140): `terminal-exit`
 * with no exit code and the cause, so the terminal lets go of its session and
 * its input pauses (#9117).
 */
async function dropSession(page: Page, tabId: string, endCause: string): Promise<void> {
  await page.evaluate(([t, cause]) => window.__visual.endSession(t, { endCause: cause }), [
    tabId,
    endCause,
  ] as const);
}

/** Boot, open one terminal tab with scrollback, and return its id. */
async function bootTab(
  page: Page,
  theme: string,
  title: string,
  config: { type: string; config: Record<string, unknown> },
  options: Record<string, unknown> = {},
  scrollback = SCROLLBACK
): Promise<string> {
  await boot(page, { populated: true, terminal: true }, theme);
  const tabId = await openTab(page, title, config, options);
  await output(page, tabId, scrollback);
  await setSessions(page, { [tabId]: CONNECTED });
  return tabId;
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`terminal session end at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("reconnect strip", async ({ page }) => {
        const tab = await bootTab(page, theme, "Build Box", SSH, { connectionId: BUILD_BOX });
        // A live session takes input: its cursor shows as configured (#9117).
        await expect(page.locator(INPUT_PAUSED)).toHaveCount(0);
        await dropSession(page, tab, "io_error");
        await setSessions(page, {
          [tab]: {
            status: "reconnecting",
            reconnect: { phase: "waiting", attempt: 2, delayMs: 30_000 },
            endCause: "io_error",
            lastAttemptError:
              "[thub-code:refused] build.example.com:22: Connection refused (os error 61)",
          },
        });
        const strip = page.locator(NOTICE);
        await expect(strip).toHaveAttribute("data-variant", "strip");
        // Named through the one reconnecting helper, as every reconnect screen (#9782).
        await expect(strip.locator(".ui-pane-notice__heading")).toHaveText(
          "Reconnecting to build.example.com…"
        );
        await expect(page.locator(id("terminal-auto-reconnect-countdown"))).toContainText(
          /attempt 3 of \d+/i
        );
        await expect(page.locator(id("terminal-auto-reconnect-retry-now-btn"))).toBeVisible();
        await expect(page.locator(id("terminal-auto-reconnect-cancel-btn"))).toBeVisible();
        await expect(page.locator(id("terminal-reconnect-last-attempt-reason"))).toBeVisible();
        await expectOneCausePresentation(page, id("terminal-reconnect-last-attempt-reason"));
        await expect(page.locator(id("terminal-connection-error-details"))).toBeVisible();
        // A refused attempt offers the connect screen's Edit connection (#8496).
        await expect(page.locator(id("terminal-reconnect-edit-btn"))).toBeVisible();
        // Retry now resolves the wait: primary, first (#8040).
        await expect(page.locator(id("terminal-auto-reconnect-retry-now-btn"))).toHaveClass(
          /ui-btn--primary/
        );
        await expect(page.locator(id("terminal-reconnect-detail"))).toHaveText(
          "Running programs are lost; input is paused: keys you press now are not sent."
        );
        // Input is paused while the reconnect runs: the cursor is hidden (#9117).
        await expect(page.locator(INPUT_PAUSED)).toHaveCount(1);
        await expectOnePaneNotice(page, NOTICE);
        // Four text rows (the countdown, the cause, its Details, what is lost)
        // and the action row; it was about 290 px tall with the actions beside.
        await expectActionsFitThePane(page, win, 140);
        await restPointer(page);
        await CAPTURES.shoot(page, "reconnect-strip", win, theme, NOTICE);
      });

      test("retries exhausted", async ({ page }) => {
        const tab = await bootTab(page, theme, "Build Box", SSH, { connectionId: BUILD_BOX });
        await setSessions(page, {
          [tab]: {
            status: "failed",
            reconnect: { phase: "gaveup", attempt: 10, delayMs: 0 },
            endReason: "error",
            endCause: "io_error",
            error: "[thub-code:refused] build.example.com:22: Connection refused (os error 61)",
          },
        });
        const notice = page.locator(NOTICE);
        await expect(notice).toHaveAttribute("data-variant", "failed");
        // #9544: the shared note says how often termiHub tried.
        await expect(page.locator(id("terminal-disconnect-reconnect-gave-up"))).toHaveText(
          "termiHub tried 10 times and stopped."
        );
        await expect(notice).not.toContainText("All reconnect attempts were exhausted.");
        await expect(notice).toContainText("Press Enter to retry.");
        await expectOneCausePresentation(page, id("terminal-disconnect-error-box"));
        await expect(page.locator(id("terminal-connection-error-details"))).toBeVisible();
        await expect(page.locator(id("terminal-disconnect-edit-btn"))).toBeVisible();
        await expect(page.locator(id("terminal-disconnect-reconnect-btn"))).toHaveClass(
          /ui-btn--primary/
        );
        await restPointer(page);
        await CAPTURES.shoot(page, "retries-exhausted", win, theme, NOTICE);
      });

      for (const [state, endCause, words] of [
        ["server-closed", "remote_closed", /server/i],
        ["timed-out", "timeout", /timed out/i],
      ] as const) {
        test(state, async ({ page }) => {
          const tab = await bootTab(page, theme, "Build Box", SSH, { connectionId: BUILD_BOX });
          await setSessions(page, {
            [tab]: {
              status: "disconnected",
              reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
              endReason: "unexpected",
              endCause,
              exit: { reason: "dropped", code: null },
            },
          });
          const notice = page.locator(NOTICE);
          await expect(notice).toHaveAttribute("data-variant", "disconnected");
          await expect(notice).toContainText(words);
          await expect(page.locator(id("terminal-disconnect-reconnect-btn"))).toHaveAttribute(
            "data-action",
            "reconnect"
          );
          await expectOnePaneNotice(page, NOTICE);
          // #8279: a link the server closed or that timed out is a dropped
          // link on the tab too: wifi-off in the alert colour, never the unplug.
          await expectTabMarkMatchesPane(page, tab, `${id("terminal-disconnect-icon-link")}`);
          await expect(page.locator(`${id(`tab-state-dot-${tab}`)} svg.lucide-unplug`)).toHaveCount(
            0
          );
          await restPointer(page);
          await CAPTURES.shoot(page, state, win, theme, NOTICE);
        });
      }

      test("view mode", async ({ page }) => {
        const tab = await bootTab(page, theme, "Build Box", SSH, { connectionId: BUILD_BOX });
        await expect(page.locator(INPUT_PAUSED)).toHaveCount(0);
        await dropSession(page, tab, "remote_closed");
        await setSessions(page, {
          [tab]: {
            status: "disconnected",
            reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
            endReason: "unexpected",
            endCause: "remote_closed",
            exit: { reason: "dropped", code: null },
          },
        });
        await page.locator(id("terminal-disconnect-dismiss-btn")).click();
        const banner = id("terminal-view-mode-banner");
        await expect(page.locator(banner)).toContainText(/server/i);
        await expect(page.locator(id("terminal-view-mode-reconnect-btn"))).toHaveClass(
          /ui-btn--primary/
        );
        await expectOnePaneNotice(page, banner);
        // Reading the scrollback of an ended session: no live cursor (#9117).
        await expect(page.locator(INPUT_PAUSED)).toHaveCount(1);
        await restPointer(page);
        await CAPTURES.shoot(page, "view-mode", win, theme, banner);
      });

      test("auto-reconnect off", async ({ page }) => {
        const tab = await bootTab(page, theme, "Build Box", SSH_NO_RECONNECT, {
          connectionId: BUILD_BOX,
        });
        await setSessions(page, {
          [tab]: {
            status: "disconnected",
            reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
            endReason: "unexpected",
            endCause: "io_error",
            exit: { reason: "dropped", code: null },
          },
        });
        await expect(page.locator(id("terminal-disconnect-auto-reconnect-off"))).toBeVisible();
        await expect(page.locator(id("terminal-disconnect-turn-on-auto-reconnect"))).toBeVisible();
        await restPointer(page);
        await CAPTURES.shoot(page, "auto-reconnect-off", win, theme, NOTICE);
      });

      test("auth failed", async ({ page }) => {
        const tab = await bootTab(page, theme, "Build Box", SSH_PASSWORD, {
          connectionId: BUILD_BOX,
        });
        await setSessions(page, {
          [tab]: {
            status: "authFailed",
            reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
            endReason: "error",
            error: "Permission denied (publickey,password).",
          },
        });
        const notice = page.locator(NOTICE);
        await expect(notice).toContainText("Sign-in rejected");
        await expect(page.locator(id("terminal-credential-reentry-open-btn"))).toBeVisible();
        await expectOneCausePresentation(page, id("terminal-disconnect-error-box"));
        await expectActionsFitThePane(page, win, 120);
        await restPointer(page);
        await CAPTURES.shoot(page, "auth-failed", win, theme, NOTICE);
      });

      test("session lost", async ({ page }) => {
        const tab = await bootTab(page, theme, "Build Box", SSH, { connectionId: BUILD_BOX });
        await setSessions(page, {
          [tab]: {
            status: "sessionLost",
            reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
            endReason: "error",
            error: "The agent restarted, so the shell it ran has ended.",
          },
        });
        await expect(page.locator(id("terminal-session-lost"))).toBeVisible();
        await expect(page.locator(id("terminal-session-lost-new-shell-btn"))).toBeVisible();
        // Says what Enter does, as every session-end notice does (#9117).
        await expect(page.locator(NOTICE)).toContainText("Press Enter to start a new shell.");
        await expectOneCausePresentation(page, id("terminal-session-lost-error-box"));
        // A lost session draws the dropped-link icon, never Disconnect's unplug.
        await expect(
          page.locator(`${id("terminal-session-lost-icon")}.lucide-wifi-off`)
        ).toHaveCount(1);
        // #8279: the tab draws the same dropped-link icon as the notice.
        await expectTabMarkMatchesPane(page, tab, id("terminal-session-lost-icon"));
        // #8641: and names it as the notice does, "Session lost", not "Session ended".
        await expect(page.locator(id(`tab-state-dot-${tab}`))).toHaveAttribute(
          "aria-label",
          "Session lost"
        );
        await restPointer(page);
        await CAPTURES.shoot(page, "session-lost", win, theme, NOTICE);
      });

      test("exited", async ({ page }) => {
        const tab = await bootTab(
          page,
          theme,
          "Zsh",
          LOCAL,
          {},
          [
            `${ESC}1;32mdev@laptop${ESC}0m ~/app % ./scripts/check.sh`,
            "Checking formatting... ok",
            "Checking lint...",
            `${ESC}31merror${ESC}0m: 3 problems found`,
            "",
          ].join("\r\n")
        );
        await setSessions(page, {
          [tab]: {
            status: "disconnected",
            reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
            endReason: "unexpected",
            exit: { reason: "clean", code: 1 },
          },
        });
        const notice = page.locator(NOTICE);
        await expect(notice).toHaveAttribute("data-variant", "disconnected");
        await expect(page.locator(id("terminal-disconnect-reconnect-btn"))).toHaveAttribute(
          "data-action",
          "restart"
        );
        // #8644: an exit is no disconnect; one dismiss label for every end.
        await expect(page.locator(id("terminal-disconnect-dismiss-btn"))).toHaveAttribute(
          "aria-label",
          "Dismiss and view scrollback"
        );
        // #9387: the status bar's shell chip says the process exited, greyed.
        const shellChip = page.locator(id("status-bar-local-shell"));
        await expect(shellChip).toContainText("· Process exited");
        await expect(shellChip).toHaveAttribute("data-down", "true");
        await restPointer(page);
        await CAPTURES.shoot(page, "exited", win, theme, NOTICE);
      });

      test("shell start failed", async ({ page }) => {
        const tab = await bootTab(
          page,
          theme,
          "Alpine",
          DOCKER_ZSH,
          { connectionId: "Work/Alpine" },
          'OCI runtime exec failed: exec: "zsh": executable file not found in $PATH\r\n'
        );
        // The shell exits right after it started (#8753): command not found.
        await setSessions(page, {
          [tab]: {
            ...CONNECTED,
            exit: { reason: "clean", code: 127 },
          },
        });
        const notice = page.locator(NOTICE);
        await expect(notice).toHaveAttribute("data-variant", "failed");
        await expect(notice).toContainText("Couldn't start the shell");
        await expect(notice).toContainText("“zsh” is not in this container");
        await expectOnePaneNotice(page, NOTICE);
        await expectOneCausePresentation(page, id("terminal-disconnect-error-box"));
        // Edit connection is the fix, so it leads; Restart is secondary.
        await expect(page.locator(id("terminal-disconnect-edit-btn"))).toBeFocused();
        await expect(page.locator(id("terminal-disconnect-reconnect-btn"))).toHaveText("Restart");
        await restPointer(page);
        await CAPTURES.shoot(page, "shell-start-failed", win, theme, NOTICE);
      });

      test("serial unplugged", async ({ page }) => {
        const tab = await bootTab(
          page,
          theme,
          "Lab board",
          SERIAL,
          {},
          [
            "U-Boot 2024.01 (Jan 08 2024)",
            "DRAM:  512 MiB",
            "Hit any key to stop autoboot:  0",
            "",
          ].join("\r\n")
        );
        await setSessions(page, {
          [tab]: {
            status: "reconnecting",
            reconnect: { phase: "waiting", attempt: 0, delayMs: 0 },
            endCause: "device_gone",
            waitingForDevice: SERIAL.config.port,
            reconnectError: `Serial port ${SERIAL.config.port} is not present.`,
          },
        });
        await expect(page.locator(NOTICE)).toHaveAttribute("data-variant", "strip");
        await expect(page.locator(id("terminal-reconnect-input-paused"))).toBeVisible();
        await expectOnePaneNotice(page, NOTICE);
        // #9390: the tab says what the strip says: a steady waiting mark named
        // by the device, not a "Reconnecting" spinner.
        const mark = page.locator(id(`tab-state-dot-${tab}`));
        await expect(mark).toHaveAttribute("aria-label", "Waiting for tty.usbserial-A10K3P2Q");
        await expect(mark.locator("svg.lucide-hourglass")).toHaveCount(1);
        await expect(page.locator(id(`tab-state-label-${tab}`))).toHaveCount(0);
        // #9387: the status bar's serial chip says it waits too, greyed, and
        // offers no rate menu while the port is gone.
        const serialChip = page.locator(id("status-bar-serial"));
        await expect(serialChip).toContainText("· Waiting for tty.usbserial-A10K3P2Q");
        await expect(serialChip).toHaveAttribute("data-down", "true");
        expect(await serialChip.evaluate((el) => el.tagName)).toBe("SPAN");
        await restPointer(page);
        await CAPTURES.shoot(page, "serial-unplugged", win, theme, NOTICE);
      });

      test("evicted", async ({ page }) => {
        const tab = await bootTab(page, theme, "Build Box", SSH, { connectionId: BUILD_BOX });
        await setSessions(page, {
          [tab]: {
            status: "evicted",
            reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
            error: "Taken over by the desktop on studio-mac.",
          },
        });
        const overlay = page.locator(id("terminal-evicted-overlay"));
        await expect(overlay).toBeVisible();
        // #8644: taken over is the same session strip as every other state,
        // above readable scrollback, with Reclaim, Close tab and the dismiss "x".
        await expect(overlay).toHaveAttribute("data-variant", "evicted");
        await expectOnePaneNotice(page, id("terminal-evicted-overlay"));
        await expect(page.locator(id("terminal-evicted-reclaim-btn"))).toBeVisible();
        await expect(page.locator(id("terminal-evicted-close-btn"))).toBeVisible();
        await expect(page.locator(id("terminal-evicted-dismiss-btn"))).toHaveAttribute(
          "aria-label",
          "Dismiss and view scrollback"
        );
        // #8696: the sentence names the way back in the button's own verb.
        await expect(overlay).toContainText("until you reclaim it.");
        await expect(overlay).not.toContainText("take it back");
        await restPointer(page);
        await CAPTURES.shoot(page, "evicted", win, theme, id("terminal-evicted-overlay"));
      });

      test("evicted strip dismisses", async ({ page }) => {
        const tab = await bootTab(page, theme, "Build Box", SSH, { connectionId: BUILD_BOX });
        await setSessions(page, {
          [tab]: {
            status: "evicted",
            reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
            error: "Taken over by the desktop on studio-mac.",
          },
        });
        await page.locator(id("terminal-evicted-dismiss-btn")).click();
        await expect(page.locator(id("terminal-evicted-overlay"))).toHaveCount(0);
      });

      // #8641: a take-over by another window of this app draws the same
      // take-over pane, so its tab never keeps the green Connected mark.
      test("window take-over mark", async ({ page }) => {
        const tab = await bootTab(page, theme, "Build Box", SSH, { connectionId: BUILD_BOX });
        const session = await sessionOf(page, tab);
        await page.evaluate(
          (sid) =>
            window.__visual.store.setState({
              sessionOwners: { [sid]: "win-1" },
              windowLabel: "main",
            } as never),
          session
        );
        await expect(page.locator(id("terminal-evicted-overlay"))).toBeVisible();
        // #8696: same verb as the Reclaim button and the desktop variant.
        await expect(page.locator(id("terminal-evicted-overlay"))).toContainText(
          "until you reclaim it."
        );
        const dot = page.locator(id(`tab-state-dot-${tab}`));
        await expect(dot).toHaveClass(/tab__state-dot--evicted/);
        await expect(dot).toHaveAttribute("aria-label", /^Taken over by /);
      });

      // #8641: an agent session's first-connect retry keeps the last attempt's
      // error set during its backoff; the pane says Reconnecting, so does the tab.
      test("agent retry mark", async ({ page }) => {
        const tab = await bootTab(page, theme, "Agent shell", SSH);
        await page.evaluate(
          (t) =>
            window.__visual.store.setState({
              terminalSpawnErrors: { [t]: "Agent not connected" },
              terminalAutoRetryCount: { [t]: 2 },
            } as never),
          tab
        );
        await expect(page.locator(id("terminal-connection-overlay"))).toBeVisible();
        const dot = page.locator(id(`tab-state-dot-${tab}`));
        await expect(dot).toHaveClass(/tab__state-dot--connecting/);
        await expect(dot).toHaveAttribute("aria-label", "Reconnecting");
      });

      // #9390: a session waiting for its agent says so on the pane, so the
      // tab's mark says "Waiting for agent" too, with the steady waiting mark.
      test("agent wait mark", async ({ page }) => {
        const tab = await bootTab(page, theme, "Agent shell", SSH);
        await page.evaluate(
          (t) =>
            window.__visual.store.setState({
              terminalWaitingForAgent: { [t]: "agent-1" },
            } as never),
          tab
        );
        await expect(page.locator(id("terminal-connection-overlay"))).toContainText(
          "Waiting for the agent to connect"
        );
        const dot = page.locator(id(`tab-state-dot-${tab}`));
        await expect(dot).toHaveClass(/tab__state-dot--waiting/);
        await expect(dot).toHaveAttribute("aria-label", "Waiting for agent");
        await expect(dot.locator("svg.lucide-hourglass")).toHaveCount(1);
      });

      test("background tabs", async ({ page }) => {
        await boot(page, { populated: true, terminal: true }, theme);
        const dropped = await openTab(page, "Build Box", SSH, { connectionId: BUILD_BOX });
        const exited = await openTab(page, "Zsh", LOCAL);
        const failed = await openTab(page, "Staging", SSH);
        const connecting = await openTab(page, "Lab board", SERIAL);
        const lost = await openTab(page, "Agent shell", SSH);
        const live = await openTab(page, "Notes", LOCAL);
        await output(page, live, `${PROMPT}vim notes.md\r\n`);
        const idle = { phase: "idle", attempt: 0, delayMs: 0 };
        await setSessions(page, {
          [dropped]: {
            status: "disconnected",
            reconnect: idle,
            endReason: "unexpected",
            endCause: "remote_closed",
            exit: { reason: "dropped", code: null },
          },
          [exited]: {
            status: "disconnected",
            reconnect: idle,
            endReason: "unexpected",
            exit: { reason: "clean", code: 1 },
          },
          [failed]: {
            status: "failed",
            reconnect: { phase: "gaveup", attempt: 10, delayMs: 0 },
            endReason: "error",
            endCause: "io_error",
            error: "staging.example.com:22: Connection refused (os error 61)",
          },
          [connecting]: {
            status: "reconnecting",
            reconnect: { phase: "connecting", attempt: 1, delayMs: 0 },
            endCause: "device_gone",
          },
          [lost]: { status: "sessionLost", reconnect: idle, endReason: "error" },
          [live]: CONNECTED,
        });
        for (const [tab, status] of [
          [dropped, "disconnected"],
          [exited, "exited"],
          [failed, "failed"],
          [connecting, "connecting"],
          [lost, "disconnected"],
        ] as const) {
          await expect(page.locator(id(`tab-state-dot-${tab}`))).toHaveClass(
            new RegExp(`tab__state-dot--${status}`)
          );
        }
        // #8641: a lost session's mark is named as its notice is.
        await expect(page.locator(id(`tab-state-dot-${lost}`))).toHaveAttribute(
          "aria-label",
          "Session lost"
        );
        // #8279: an ended tab's mark follows its cause, as its notice does: the
        // dropped link and the lost session draw wifi-off, the exited process
        // the stop sign; none draws the unplug, which means "you disconnected".
        for (const tab of [dropped, lost]) {
          await expect(
            page.locator(`${id(`tab-state-dot-${tab}`)} svg.lucide-wifi-off`)
          ).toHaveCount(1);
        }
        await expect(
          page.locator(`${id(`tab-state-dot-${exited}`)} svg.lucide-circle-stop`)
        ).toHaveCount(1);
        await expect(page.locator(".tab__state-dot svg.lucide-unplug")).toHaveCount(0);
        // #8214: a failed tab draws the shared failure glyph, never the warning triangle.
        const failedDot = page.locator(id(`tab-state-dot-${failed}`));
        await expect(failedDot.locator("svg.lucide-octagon-x")).toHaveCount(1);
        await expect(failedDot.locator("svg.lucide-triangle-alert")).toHaveCount(0);
        // The config's reduced motion: the connecting tab says it in words.
        await expect(page.locator(id(`tab-state-label-${connecting}`))).toBeVisible();
        // #7935: a narrow strip hides some of them behind "N more"; the button
        // carries the worst of their marks and names them, so none goes unseen.
        const more = page.locator(id("tab-bar-more"));
        if (await more.isVisible()) {
          await expect(more).toHaveAttribute("data-state", "failed");
          await expect(page.locator(id("tab-bar-more-state"))).toHaveClass(
            /tab__state-dot--failed/
          );
          await expect(more).toHaveAttribute("aria-label", /^\d+ more tabs?, 1 failed, /);
        }
        await restPointer(page);
        await CAPTURES.shoot(page, "background-tabs", win, theme, "body");
      });
    });
  }
}
