/**
 * #6062: an RDP tab follows what really happened while it connects: connecting
 * while the helper dials, signing in once the host answered, and a failure with
 * its reason. Never "Connected" before the server accepted the logon.
 *
 * The connect resolves at once (the helper started); the backend's
 * `remote-desktop-state` events are emitted through the mocked event bus.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import { CHOICE_HELP_CONNECTIONS } from "./harness/choiceHelpIds";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const SESSION = "rd-visual";

/**
 * The tab opens from a saved connection, as one from the sidebar does, so the
 * failure screens show Edit connection where the app offers it (#10129).
 */
const SAVED = { rdp: CHOICE_HELP_CONNECTIONS.rdp, vnc: CHOICE_HELP_CONNECTIONS.vnc } as const;
const THEMES = ["dark", "light"] as const;

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function openRdpTab(
  page: Page,
  extra: Record<string, unknown> = {},
  type: "rdp" | "vnc" = "rdp"
): Promise<void> {
  const scenario: VisualScenario = {
    // Seeds the saved RDP and VNC connections the tab opens from.
    choiceHelp: true,
    answers: {
      remote_desktop_connect: SESSION,
      // RDP offers no file side channel (#4348).
      remote_desktop_file_channel: { status: "notOffered" },
    },
  };
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(
    ([more, t, id]) => {
      const config = {
        type: t,
        config: { host: "desk.example", port: t === "rdp" ? 3389 : 5900, username: "ana", ...more },
      };
      window.__visual.store
        .getState()
        .addTab("desk.example", t, config, { contentType: "remote-desktop", connectionId: id });
    },
    [extra, type, SAVED[type]] as const
  );
  await page.waitForFunction(() =>
    (window.__VISUAL_INVOKED__ ?? []).includes("remote_desktop_connect")
  );
}

async function state(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(
    ([id, p]) =>
      window.__visual.emit("remote-desktop-state", {
        session_id: id,
        reconnect_attempt: 0,
        ...p,
      }),
    [SESSION, payload] as const
  );
  await settle(page);
}

async function shoot(page: Page, name: string, testId: string): Promise<void> {
  const overlay = page.locator(`[data-testid=${testId}]`);
  await overlay.waitFor();
  // The busy body fades in after 250 ms: capture it once it is fully there.
  await expect
    .poll(() =>
      overlay.evaluate((el) =>
        [el, ...el.querySelectorAll("*")].every(
          (n) =>
            Number(getComputedStyle(n).opacity) === 1 &&
            n
              .getAnimations()
              .every(
                (a) =>
                  a.playState === "finished" ||
                  (a.playState === "running" &&
                    (a as CSSAnimation).animationName !== "ui-cp-appear")
              )
        )
      )
    )
    .toBe(true);
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await overlay.screenshot({ path: join(SCREENS, "remote-desktop", `${name}-${theme}.png`) });
  }
}

test("an RDP tab says what the helper is doing until the server accepted the logon", async ({
  page,
}) => {
  await openRdpTab(page);
  await state(page, { state: "connecting" });
  const connecting = page.locator("[data-testid=remote-desktop-overlay-connecting]");
  await expect(connecting).toContainText("Connecting to desk.example");
  await expect(page.locator("[data-testid=remote-desktop-overlay-first-frame]")).toHaveCount(0);
  await shoot(page, "connecting", "remote-desktop-overlay-connecting");

  await state(page, { state: "authenticating" });
  await expect(connecting).toContainText("Signing in to desk.example");
  await expect(page.locator("[data-testid=remote-desktop-overlay-first-frame]")).toHaveCount(0);
  await shoot(page, "signing-in", "remote-desktop-overlay-connecting");

  await state(page, {
    state: "authFailed",
    code: "auth_failed",
    message: "The server rejected the user name or password.",
  });
  await expect(page.locator("[data-testid=remote-desktop-overlay-connecting]")).toHaveCount(0);
  await expect(page.locator("[data-testid=remote-desktop-overlay-first-frame]")).toHaveCount(0);
  // #6481: the reason once, no key, and new credentials as the focused primary action.
  const rejected = page.locator("[data-testid=remote-desktop-overlay-error]");
  // #8465: it names itself, and "Update credentials" leads the one action row.
  await expect(rejected.locator(".ui-content-overlay__heading")).toHaveText("Sign-in rejected");
  await expect(rejected.locator(".ui-content-overlay__actions button").first()).toHaveAttribute(
    "data-testid",
    "terminal-credential-reentry-open-btn"
  );
  await expect(rejected).toContainText("Check the user name, domain and password.");
  await expect(rejected).not.toContainText(/\bkey\b/i);
  await expect(rejected.locator(".ui-connect-progress__error")).toHaveCount(0);
  await expect(page.locator("[data-testid=terminal-credential-reentry-open-btn]")).toHaveText(
    "Update credentials"
  );
  await expect(page.locator("[data-testid=terminal-credential-reentry-open-btn]")).toBeFocused();
  await shoot(page, "logon-rejected", "remote-desktop-overlay-error");
});

// #8280: the connect hero and its type chip draw the type glyph the tab draws
// (RDP the laptop, VNC screen-share), never the monitor ("this computer").
for (const [type, glyph] of [
  ["rdp", "lucide-laptop"],
  ["vnc", "lucide-screen-share"],
] as const) {
  test(`a ${type} connect draws the tab's type glyph in its hero and chip`, async ({ page }) => {
    await openRdpTab(page, {}, type);
    await state(page, { state: "connecting" });
    const connecting = page.locator("[data-testid=remote-desktop-overlay-connecting]");
    await connecting.waitFor();
    await expect(
      page.locator("[role=tab]", { hasText: "desk.example" }).locator(`svg.${glyph}`)
    ).toHaveCount(1);
    await expect(
      connecting.locator(`[data-testid=connect-progress-ring] svg.${glyph}`)
    ).toHaveCount(1);
    await expect(connecting.locator(`.ui-chip__icon svg.${glyph}`)).toHaveCount(1);
    await expect(connecting.locator("svg.lucide-monitor")).toHaveCount(0);
  });
}

// #6933: the hint names the user name, domain and password, so re-entry offers
// all three, prefilled with the current values.
test("a rejected RDP sign-in re-asks the user name, domain and password", async ({ page }) => {
  await openRdpTab(page, { domain: "CORP" });
  await state(page, { state: "connecting" });
  await state(page, {
    state: "authFailed",
    code: "auth_failed",
    message: "The server rejected the user name or password.",
  });
  await page.locator("[data-testid=terminal-credential-reentry-open-btn]").click();
  const form = page.locator("[data-testid=terminal-credential-reentry-form]");
  await expect(form).toBeVisible();
  await expect(page.locator("[data-testid=terminal-credential-reentry-username]")).toHaveValue(
    "ana"
  );
  await expect(page.locator("[data-testid=terminal-credential-reentry-domain]")).toHaveValue(
    "CORP"
  );
  await expect(page.locator("[data-testid=terminal-credential-reentry-secret]")).toBeFocused();
  await expect(form).toContainText("Leave empty for a local account or a user@domain name.");
  // #8465: the form's Reconnect is the one retry; Close tab stays.
  await expect(page.locator("[data-testid=remote-desktop-retry]")).toHaveCount(0);
  await expect(page.locator("[data-testid=remote-desktop-close-tab]")).toBeVisible();
  await shoot(page, "logon-rejected-reentry", "remote-desktop-overlay-error");
});

test("a helper that never gets there fails as timed out, with what to check", async ({ page }) => {
  await openRdpTab(page);
  await state(page, { state: "connecting" });
  await state(page, {
    state: "connectFailed",
    code: "timeout",
    message: "desk.example did not finish signing in within 60 s.",
  });
  const error = page.locator("[data-testid=remote-desktop-overlay-error]");
  await expect(error).toContainText("Timed out");
  await expect(error).toContainText("Network Level Authentication");
  // #8260: one meaning: a timeout is a failure, its badge the red octagon.
  await expect(error.locator(".ui-connect-progress")).toHaveAttribute("data-tone", "failure");
  await expect(error.locator(".ui-connect-progress__badge svg.lucide-octagon-x")).toHaveCount(1);
  // #7113: Retry comes first and holds focus, so Enter retries; Ping host follows it.
  await expect(page.locator("[data-testid=remote-desktop-retry]")).toBeFocused();
  await shoot(page, "timed-out", "remote-desktop-overlay-error");
});

// #8041: an abort is the user's choice, not an error — said once by the
// heading, no red error box, and Retry / Close tab as the next steps.
test("an aborted connect says so once, neutrally, with Retry and Close tab", async ({ page }) => {
  await openRdpTab(page);
  await state(page, { state: "connecting" });
  await page.locator("[data-testid=remote-desktop-cancel-connect]").click();
  const aborted = page.locator("[data-testid=remote-desktop-overlay-error]");
  await expect(aborted.locator(".ui-connect-progress")).toHaveAttribute("data-phase", "aborted");
  await expect(aborted.locator(".ui-content-overlay__heading")).toHaveText("Connection aborted");
  await expect(aborted.locator(".ui-connect-progress__error")).toHaveCount(0);
  await expect(page.locator("[data-testid=remote-desktop-retry]")).toBeVisible();
  await expect(page.locator("[data-testid=remote-desktop-close-tab]")).toBeVisible();
  await shoot(page, "aborted", "remote-desktop-overlay-error");
});

// #6590: a certificate the user rejected reads like a rejected SSH host key —
// the decision, what to do next, and Review certificate instead of Retry.
test("a rejected certificate says so once and offers to review it", async ({ page }) => {
  await openRdpTab(page);
  await state(page, { state: "connecting" });
  await state(page, {
    state: "connectFailed",
    code: "host_key_untrusted",
    message: "you rejected the RDP server certificate (server key sha256:AbCd)",
  });
  const error = page.locator("[data-testid=remote-desktop-overlay-error]");
  await expect(error).toContainText("You rejected the certificate");
  await expect(error).not.toContainText("Connection failed");
  await expect(error).not.toContainText("sha256:AbCd");
  await expect(page.locator("[data-testid=remote-desktop-retry]")).toHaveCount(0);
  await expect(page.locator("[data-testid=remote-desktop-review-certificate]")).toBeFocused();
  // The hint's "or edit the connection" has its button (#10129).
  await expect(error.getByRole("button", { name: "Edit connection" })).toBeVisible();
  await shoot(page, "certificate-rejected", "remote-desktop-overlay-error");
});

// #6590: a missing or damaged RDP helper asks for a reinstall; the developer
// build instructions stay behind Details, and there is no Retry.
test("a missing RDP helper asks for a reinstall, not a build", async ({ page }) => {
  await openRdpTab(page);
  await state(page, {
    state: "connectFailed",
    code: "helper_unavailable",
    message:
      "failed to launch RDP helper “/Applications/termiHub.app/Contents/MacOS/termihub-rdp-helper”: " +
      "No such file or directory (os error 2). Build it with scripts/build-rdp-sidecar.sh " +
      "(or set TERMIHUB_RDP_HELPER).",
  });
  const error = page.locator("[data-testid=remote-desktop-overlay-error]");
  await expect(error).toContainText("termiHub's RDP component is missing or damaged");
  await expect(error).toContainText("Reinstall termiHub");
  await expect(page.locator("[data-testid=remote-desktop-retry]")).toHaveCount(0);
  await expect(page.locator("[data-testid=terminal-connection-error-details]")).not.toHaveAttribute(
    "open"
  );
  await shoot(page, "helper-unavailable", "remote-desktop-overlay-error");
});
