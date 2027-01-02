/**
 * #5068: the real, wired connect overlay in the booted app. A tab is opened
 * against a mock `create_connection` that never resolves (or rejects for the
 * failure hosts), the backend's `connect-progress` events are emitted through
 * the mocked event bus, and the overlay is screenshotted in Dark and Light for
 * Telnet connecting, SSH authenticating, failed and timed out.
 *
 * A second test turns reduced motion off and checks the ring's animations
 * actually run (`getAnimations()` playing, `currentTime` advancing) — the
 * "never looks frozen" guarantee, since neither animation waits on a JS timer.
 */

import { join } from "node:path";

import { expect, test, type Page, type TestInfo } from "./visualTest";

import { t } from "../../app/src/i18n/catalog";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const THEMES = ["dark", "light"] as const;
const OVERLAY =
  "[data-testid=terminal-connection-overlay]:not(.terminal-connection-overlay--hidden)";

test.use({ viewport: { width: 1100, height: 720 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(
  page: Page,
  answers?: Record<string, unknown>,
  extra: Partial<VisualScenario> = {}
): Promise<void> {
  const scenario: VisualScenario = {
    connectOverlay: true,
    ...(answers ? { answers } : {}),
    ...extra,
  };
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await settle(page);
}

/** Open a terminal tab for `config` and wait for its connect to start. */
async function openTab(
  page: Page,
  title: string,
  config: { type: string; config: Record<string, unknown> },
  connectionId?: string
): Promise<string> {
  const before = await page.evaluate(
    () => (window.__VISUAL_INVOKED__ ?? []).filter((c) => c === "create_connection").length
  );
  const tabId = await page.evaluate(
    ([t, c, id]) =>
      window.__visual.store
        .getState()
        .addTab(t, c.type, c, { contentType: "terminal", connectionId: id }) as string,
    [title, config, connectionId] as const
  );
  await page.waitForFunction(
    (n) => (window.__VISUAL_INVOKED__ ?? []).filter((c) => c === "create_connection").length > n,
    before
  );
  await page.locator(OVERLAY).waitFor();
  return tabId;
}

async function progress(page: Page, tabId: string, stage: string, status: string | null) {
  await page.evaluate(
    ([id, st, msg]) =>
      window.__visual.emit("connect-progress", { connectId: `${id}:0`, stage: st, status: msg }),
    [tabId, stage, status] as const
  );
}

/**
 * The busy body fades in after 250 ms (#5068). Wait until it, and every
 * ancestor up to the overlay, is fully opaque with its animations finished, and
 * the heading is visible — so a capture mid-fade fails instead of passing blank.
 */
async function expectFullyVisible(page: Page, what: string): Promise<void> {
  const body = page.locator(`${OVERLAY} .ui-content-overlay`);
  await expect(body.locator(".ui-content-overlay__heading"), `${what}: heading`).toBeVisible();
  await expect
    .poll(
      () =>
        body.evaluate((el) => {
          const overlay = el.closest("[data-testid=terminal-connection-overlay]");
          let opacity = 1;
          for (let n: Element | null = el; n; n = n.parentElement) {
            opacity *= Number(getComputedStyle(n).opacity);
            if (n === overlay) break;
          }
          const fading = el
            .getAnimations()
            .some(
              (a) =>
                a.playState !== "finished" && (a as CSSAnimation).animationName === "ui-cp-appear"
            );
          return fading ? -1 : opacity;
        }),
      { message: `${what}: the overlay body is fully opaque before the screenshot` }
    )
    .toBe(1);
}

async function shoot(page: Page, name: string, testInfo: TestInfo) {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await expectFullyVisible(page, `${name} (${theme})`);
    const file = join(SCREENS, "connect-overlay", `${name}-${theme}.png`);
    await page.locator(OVERLAY).screenshot({ path: file });
    await testInfo.attach(`connect overlay ${name} (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }
}

/** The chips under the heading: the type first, then the target and details (#8755). */
const chips = (page: Page) =>
  page
    .locator(`${OVERLAY} .ui-connect-progress__meta .ui-chip`)
    .evaluateAll((els) => els.map((e) => e.textContent?.trim() ?? ""));

const stepStates = (page: Page) =>
  page
    .locator(`${OVERLAY} .ui-connect-progress__step`)
    .evaluateAll((els) => els.map((e) => `${e.textContent}:${(e as HTMLElement).dataset.state}`));

test("the wired connect overlay renders telnet, SSH, failed and timed-out in Dark and Light", async ({
  page,
}, testInfo) => {
  await boot(page);

  const telnet = await openTab(page, "192.168.0.42", {
    type: "telnet",
    config: { host: "192.168.0.42", port: 23 },
  });
  await progress(page, telnet, "connect", "TCP connect to 192.168.0.42:23");
  await expect
    .poll(() => stepStates(page))
    .toEqual(["Resolve:done", "Connect:active", "Session:pending"]);
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-connection-abort-btn]`)
  ).toBeVisible();
  await expect(page.locator(`${OVERLAY} [data-testid=terminal-connection-cancel-btn]`)).toHaveCount(
    0
  );
  await shoot(page, "telnet-connecting", testInfo);

  const ssh = await openTab(page, "prod-db", {
    type: "ssh",
    config: {
      host: "db.internal",
      port: 22,
      username: "admin",
      proxyJump: [{ host: "bastion" }],
    },
  });
  await progress(
    page,
    ssh,
    "authenticate",
    "Trying public key ~/.ssh/id_ed25519 for admin@db.internal"
  );
  await expect
    .poll(() => stepStates(page))
    .toEqual([
      "Resolve:done",
      "Connect:done",
      "Host key:done",
      "Authenticate:active",
      "Shell:pending",
    ]);
  // The headline follows the stepper (#9389), as a remote desktop's does.
  await expect(page.locator(`${OVERLAY} .ui-content-overlay__heading`)).toHaveText(
    "Signing in to db.internal…"
  );
  await shoot(page, "ssh-authenticating", testInfo);

  // From here on the connects fail: let the overlays leave Connecting.
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  // A saved connection, like every failure a user sees from the sidebar, so
  // the screenshot shows its Edit connection button (#6513).
  const failed = await openTab(
    page,
    "fail.example",
    { type: "ssh", config: { host: "fail.example", port: 22, username: "admin" } },
    "saved-failed"
  );
  await progress(page, failed, "authenticate", null);
  await expect(page.locator(`${OVERLAY} .ui-content-overlay__heading`)).toHaveText(
    "Connection failed"
  );
  await expect.poll(async () => (await stepStates(page))[3]).toBe("Authenticate:failed");
  await expect(page.locator(`${OVERLAY} [data-testid=terminal-connection-edit-btn]`)).toHaveText(
    "Edit connection"
  );
  // #8235: the failed overlay draws the failure octagon, like the failure's toast.
  await expect(page.locator(`${OVERLAY} svg.lucide-octagon-x`)).toHaveCount(1);
  await expect(page.locator(`${OVERLAY} svg.lucide-circle-alert`)).toHaveCount(0);
  // #8267: Retry draws the refresh glyph, as Retry now does; never the bolt.
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-connection-retry-btn] svg.lucide-refresh-cw`)
  ).toHaveCount(1);
  await expect(page.locator(`${OVERLAY} svg.lucide-zap`)).toHaveCount(0);
  await shoot(page, "failed", testInfo);

  await openTab(page, "timeout.example", {
    type: "telnet",
    config: { host: "timeout.example", port: 23 },
  });
  await expect(page.locator(`${OVERLAY} .ui-content-overlay__heading`)).toHaveText("Timed out");
  // The raw text is behind Details, not a red box above the hint (#7900).
  await expect(page.locator(`${OVERLAY} .ui-connect-progress__error`)).toHaveCount(0);
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-connection-error-details]`)
  ).toContainText("Connection timed out after 30s");
  // #8260: a timeout is a failure: the red octagon badge, never an amber clock.
  await expect(page.locator(`${OVERLAY} .ui-connect-progress`)).toHaveAttribute(
    "data-tone",
    "failure"
  );
  await expect(
    page.locator(`${OVERLAY} .ui-connect-progress__badge svg.lucide-octagon-x`)
  ).toHaveCount(1);
  await expect(page.locator(`${OVERLAY} svg.lucide-clock`)).toHaveCount(0);
  await shoot(page, "timed-out", testInfo);

  // A closed port names itself, explains itself and keeps the OS error behind
  // a Details disclosure (#5183).
  // A saved connection, so Edit connection is offered.
  await openTab(
    page,
    "refused.example",
    { type: "telnet", config: { host: "refused.example", port: 2222 } },
    "saved-refused"
  );
  await expect(page.locator(`${OVERLAY} .ui-content-overlay__heading`)).toHaveText(
    "Connection refused"
  );
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-connection-error-details]`)
  ).toBeVisible();
  await expect(page.locator(`${OVERLAY} [data-testid=terminal-connection-edit-btn]`)).toHaveText(
    "Edit connection"
  );
  await shoot(page, "refused", testInfo);
});

// #6588, #6631: a Docker attach to a missing or stopped container, and Docker
// not running, each name themselves and lead with their hint; the raw text
// stays reachable behind Details, never with a stacked prefix.
// #6994: a new container whose image is not cached pulls it as its own step,
// with the byte / layer line under the stepper; a cached image keeps one step.
test("a docker image pull shows as its own step with progress", async ({ page }, testInfo) => {
  await boot(page);
  const tab = await openTab(page, "ubuntu:22.04", {
    type: "docker",
    config: { runtime: "docker", containerMode: "new", image: "ubuntu:22.04" },
  });
  await expect.poll(() => stepStates(page)).toEqual(["Start session:active"]);

  await progress(page, tab, "pullImage", "Downloading 48.2 MB of 120.5 MB · 1 of 3 layers");
  await expect.poll(() => stepStates(page)).toEqual(["Pull image:active", "Session:pending"]);
  await expect(page.locator(OVERLAY)).toContainText(
    "Downloading 48.2 MB of 120.5 MB · 1 of 3 layers"
  );
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-connection-abort-btn]`)
  ).toBeVisible();
  await shoot(page, "docker-pulling-image", testInfo);

  await progress(page, tab, "session", "Starting the container");
  await expect.poll(() => stepStates(page)).toEqual(["Pull image:done", "Session:active"]);
});

test("docker attach failures name the container or the runtime", async ({ page }, testInfo) => {
  await boot(page);
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  const docker = (existingContainer: string, runtime = "docker") => ({
    type: "docker",
    config: { runtime, containerMode: "existing", existingContainer },
  });
  const heading = page.locator(`${OVERLAY} .ui-content-overlay__heading`);
  const details = page.locator(`${OVERLAY} [data-testid=terminal-connection-error-details]`);

  // #6631: the missing container used to keep the generic heading and lead
  // with the raw 404 text; it now reads like its two siblings below.
  await openTab(page, "missing-web", docker("missing-web"), "saved-missing-web");
  await expect(heading).toHaveText("Container not found");
  await expect(page.locator(OVERLAY)).toContainText("No container named “missing-web” exists.");
  await expect(page.locator(OVERLAY)).not.toContainText(
    /is running|Spawn failed|Session not found/
  );
  await expect(page.locator(`${OVERLAY} .ui-connect-progress__error`)).toHaveCount(0);
  await expect(details).toContainText("No such container: missing-web");
  await shoot(page, "docker-container-not-found", testInfo);

  await openTab(page, "stopped-web", docker("stopped-web"), "saved-stopped-web");
  await expect(heading).toHaveText("Container not running");
  await expect(details).toContainText("Container “stopped-web” is not running");
  // #6993: starting the container is the primary action.
  const start = page.locator(`${OVERLAY} [data-testid=terminal-connection-start-container-btn]`);
  await expect(start).toHaveText("Start container and connect");
  await expect(page.locator(OVERLAY)).toContainText(
    "The container stopped-web exists but is stopped. termiHub can start it and connect."
  );
  await shoot(page, "docker-container-not-running", testInfo);

  // #6993: the engine refuses the start; its reply is the reason, in view.
  await start.click();
  await expect(heading).toHaveText("Couldn't start the container");
  await expect(page.locator(`${OVERLAY} .ui-connect-progress__error`)).toContainText(
    "port is already allocated"
  );
  await shoot(page, "docker-container-start-failed", testInfo);

  // #9503: a stopped Compose service is not "not found": it reads like a
  // stopped container and offers to start the service.
  await openTab(
    page,
    "shop/web",
    {
      type: "docker",
      config: { runtime: "docker", containerMode: "compose", composeService: "shop/web" },
    },
    "saved-shop-web"
  );
  await expect(heading).toHaveText("Compose service not running");
  await expect(page.locator(OVERLAY)).toContainText(
    "The Compose service shop/web exists but is stopped. termiHub can start it and connect."
  );
  await expect(start).toHaveText("Start service and connect");
  await shoot(page, "docker-compose-service-not-running", testInfo);

  await openTab(page, "docker-down", docker("docker-down"), "saved-docker-down");
  await expect(heading).toHaveText("Docker is not running");
  await expect(page.locator(OVERLAY)).toContainText(
    "termiHub can't reach Docker. Start Docker, then retry."
  );
  // #8755: the chips name the runtime and the container, like every type's.
  await expect.poll(() => chips(page)).toEqual(["Docker", "docker-down"]);
  await expect(page.locator(`${OVERLAY} .ui-connect-progress__error`)).toHaveCount(0);
  await shoot(page, "docker-not-running", testInfo);

  // #6993: a Podman connection names Podman.
  await openTab(page, "podman-down", docker("podman-down", "podman"), "saved-podman-down");
  await expect(heading).toHaveText("Podman is not running");
  await expect(page.locator(OVERLAY)).toContainText("termiHub can't reach Podman.");
  // #8755: a Podman connection's chip says Podman, not Docker.
  await expect.poll(() => chips(page)).toEqual(["Podman", "podman-down"]);
  await shoot(page, "podman-not-running", testInfo);
});

// #6631: a missing serial port names itself like a missing container, with the
// OS text behind Details. #6932: it offers the ports that are there now, the
// same USB device (seen on the missing port earlier) first.
test("a missing serial port names itself", async ({ page }, testInfo) => {
  await boot(page, {
    list_serial_port_infos: [
      {
        path: "/dev/cu.usbmodem14201",
        description: "STM32 STLink",
        vendorId: "0483",
        productId: "374b",
      },
      {
        path: "/dev/cu.usbserial-2",
        description: "CP2102 USB to UART Bridge Controller",
        vendorId: "10c4",
        productId: "ea60",
        serialNumber: "0001",
      },
    ],
  });
  // The adapter was seen on the missing port before it came back renamed.
  await page.evaluate(() =>
    window.__visual.rememberSerialDevices([
      {
        path: "/dev/tty.missing",
        description: "CP2102 USB to UART Bridge Controller",
        vendorId: "10c4",
        productId: "ea60",
        serialNumber: "0001",
      },
    ])
  );
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  await openTab(
    page,
    "/dev/tty.missing",
    { type: "serial", config: { port: "/dev/tty.missing", baudRate: 115200 } },
    "saved-missing-serial"
  );
  await expect(page.locator(`${OVERLAY} .ui-content-overlay__heading`)).toHaveText(
    "Serial port not found"
  );
  // #8755: the type reads as the editor's type picker names it.
  await expect.poll(() => chips(page)).toEqual(["Serial port", "/dev/tty.missing", "115200 baud"]);
  await expect(page.locator(OVERLAY)).toContainText("Check that the device is plugged in");
  await expect(page.locator(`${OVERLAY} .ui-connect-progress__error`)).toHaveCount(0);
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-connection-error-details]`)
  ).toContainText("Serial port “/dev/tty.missing” not found");
  const picks = page.locator(`${OVERLAY} [data-testid=serial-port-picks] li`);
  await expect(picks).toHaveCount(2);
  await expect(picks.first()).toContainText("Use /dev/cu.usbserial-2");
  await expect(picks.first()).toContainText("Same device");
  await expect(picks.nth(1)).toContainText("STM32 STLink");
  await expect(page.locator(`${OVERLAY} [data-testid=serial-port-picks-save]`)).toBeVisible();
  await shoot(page, "serial-port-not-found", testInfo);
});

// #6956: an agent-hosted serial tab whose port is missing offers the agent
// host's ports, the device last seen on that host's missing port first, and
// saving the pick to the agent definition the tab was opened from.
test("a missing agent-hosted serial port offers the agent host's ports", async ({
  page,
}, testInfo) => {
  await boot(
    page,
    {
      list_agent_serial_ports: {
        supported: true,
        ports: ["/dev/ttyACM0", "/dev/ttyUSB1"],
        details: [
          { path: "/dev/ttyACM0", description: "Arduino Uno", vendorId: "2341", productId: "0043" },
          {
            path: "/dev/ttyUSB1",
            description: "FT232R USB UART",
            manufacturer: "FTDI",
            vendorId: "0403",
            productId: "6001",
            serialNumber: "A10K3Z",
          },
        ],
      },
    },
    { agentSerialDefinition: true }
  );
  // The adapter was seen on the agent host's missing port before it came back renamed.
  await page.evaluate(() =>
    window.__visual.rememberSerialDevices(
      [
        {
          path: "/dev/ttyUSB9",
          description: "FT232R USB UART",
          vendorId: "0403",
          productId: "6001",
          serialNumber: "A10K3Z",
        },
      ],
      "agent-lab"
    )
  );
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  await openTab(page, "Bench board", {
    type: "remote-session",
    config: {
      agentId: "agent-lab",
      sessionType: "serial",
      port: "/dev/ttyUSB9",
      baudRate: "115200",
      persistent: false,
      title: "Bench board",
      definitionId: "def-bench",
    },
  });
  await expect(page.locator(`${OVERLAY} .ui-content-overlay__heading`)).toHaveText(
    "Serial port not found"
  );
  const picks = page.locator(`${OVERLAY} [data-testid=serial-port-picks] li`);
  await expect(picks).toHaveCount(2);
  await expect(picks.first()).toContainText("Use /dev/ttyUSB1");
  await expect(picks.first()).toContainText("Same device");
  await expect(picks.nth(1)).toContainText("Arduino Uno");
  await expect(page.locator(`${OVERLAY} [data-testid=serial-port-picks-save]`)).toBeVisible();
  await shoot(page, "serial-port-not-found-agent", testInfo);
});

// #6589: an unusable SSH key and a server with no shared SSH algorithm each
// name themselves; the key's screen carries a copyable ssh-keygen command for
// the configured key, and the raw text stays behind Details. A missing key
// file names the path it tried, suggests no command and leads with Edit
// connection (#7900).
test("ssh key and algorithm failures name themselves", async ({ page }, testInfo) => {
  await boot(page);
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  const heading = page.locator(`${OVERLAY} .ui-content-overlay__heading`);
  const details = page.locator(`${OVERLAY} [data-testid=terminal-connection-error-details]`);

  await openTab(
    page,
    "badkey.example",
    {
      type: "ssh",
      config: {
        host: "badkey.example",
        port: 22,
        username: "admin",
        authMethod: "key",
        keyPath: "~/.ssh/id_work",
      },
    },
    "saved-badkey"
  );
  const edit = page.locator(`${OVERLAY} [data-testid=terminal-connection-edit-btn]`);
  await expect(heading).toHaveText("SSH key file not found");
  await expect(page.locator(OVERLAY)).toContainText("termiHub looked for ~/.ssh/id_work.");
  await expect(page.locator(OVERLAY)).not.toContainText("ssh-keygen");
  await expect(details).toContainText("not found: ~/.ssh/id_work");
  await expect(page.locator(`${OVERLAY} .ui-connect-progress__error`)).toHaveCount(0);
  await expect(edit).toHaveClass(/ui-btn--primary/);
  await expect(edit).toBeFocused();
  await shoot(page, "ssh-key-missing", testInfo);

  await openTab(
    page,
    "nokey.example",
    {
      type: "ssh",
      config: { host: "nokey.example", port: 22, username: "admin", authMethod: "key" },
    },
    "saved-nokey"
  );
  await expect(heading).toHaveText("SSH key file not found");
  await expect(page.locator(OVERLAY)).toContainText(
    "termiHub looked for ~/.ssh/id_rsa, ~/.ssh/id_ecdsa and ~/.ssh/id_ed25519"
  );
  await expect(page.locator(OVERLAY)).not.toContainText("ssh-keygen");
  await expect(edit).toBeFocused();
  await shoot(page, "ssh-key-missing-default", testInfo);

  await openTab(
    page,
    "oldkey.example",
    {
      type: "ssh",
      config: {
        host: "oldkey.example",
        port: 22,
        username: "admin",
        authMethod: "key",
        keyPath: "~/.ssh/id_old",
      },
    },
    "saved-oldkey"
  );
  await expect(heading).toHaveText("The SSH key file can't be read");
  await expect(page.locator(OVERLAY)).toContainText("termiHub can't load ~/.ssh/id_old");
  await expect(page.locator(OVERLAY)).toContainText("ssh-keygen -p -f ~/.ssh/id_old");
  await expect(details).toContainText("DES-EDE3-CBC");
  await expect(page.locator(`${OVERLAY} .ui-connect-progress__error`)).toHaveCount(0);
  await shoot(page, "ssh-key-unusable", testInfo);

  await openTab(
    page,
    "oldswitch.example",
    { type: "ssh", config: { host: "oldswitch.example", port: 22, username: "admin" } },
    "saved-oldswitch"
  );
  await expect(heading).toHaveText("termiHub and the server share no SSH algorithm");
  await expect(details).toContainText("diffie-hellman-group1-sha1");
  await expect(page.locator(`${OVERLAY} .ui-connect-progress__error`)).toHaveCount(0);
  await shoot(page, "ssh-no-common-algorithm", testInfo);
});

// #5185, #7818, #7859: a host key the user rejected offers Review key, never
// Retry; a key known_hosts marks revoked shows the refused key with a copy
// button and offers neither.
test("a rejected and a revoked host key say what happened", async ({ page }, testInfo) => {
  await boot(page);
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  const heading = page.locator(`${OVERLAY} .ui-content-overlay__heading`);
  const retry = page.locator(`${OVERLAY} [data-testid=terminal-connection-retry-btn]`);
  const review = page.locator(`${OVERLAY} [data-testid=terminal-connection-review-key-btn]`);

  await openTab(
    page,
    "untrusted.example",
    { type: "ssh", config: { host: "untrusted.example", port: 22, username: "admin" } },
    "saved-untrusted"
  );
  await expect(heading).toHaveText(t("connection.heading.hostKeyRejected"));
  await expect(review).toHaveClass(/ui-btn--primary/);
  await expect(retry).toHaveCount(0);
  await shoot(page, "ssh-host-key-rejected", testInfo);

  await openTab(
    page,
    "revoked.example",
    { type: "ssh", config: { host: "revoked.example", port: 22, username: "admin" } },
    "saved-revoked"
  );
  await expect(heading).toHaveText(t("connection.heading.hostKeyRevoked"));
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-connection-refused-key-type]`)
  ).toHaveText("ssh-ed25519");
  await expect(review).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await expect(page.locator(`${OVERLAY} [data-testid=terminal-connection-edit-btn]`)).toBeVisible();
  await shoot(page, "ssh-host-key-revoked", testInfo);
});

// #6749: a local shell whose program is missing says it could not start the
// shell, names the program and points at the connection's Shell setting.
test("a local shell that cannot start says so in shell wording", async ({ page }, testInfo) => {
  await boot(page);
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  await openTab(
    page,
    "My shell",
    { type: "local", config: { shell: "custom", customShellPath: "/opt/missing/mysh" } },
    "saved-missing-shell"
  );
  await expect(page.locator(`${OVERLAY} .ui-content-overlay__heading`)).toHaveText(
    "Couldn't start the shell"
  );
  // #8755: the shell is the target chip, named after its program.
  await expect.poll(() => chips(page)).toEqual(["Local shell", "mysh"]);
  await expect(page.locator(OVERLAY)).toContainText(
    "termiHub could not find /opt/missing/mysh. Check the Shell setting of this connection."
  );
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-connection-error-details]`)
  ).toContainText("The shell program /opt/missing/mysh was not found");
  // #9663: a single "Start session" step adds nothing to the heading; the
  // resting card has no stepper, like an SSH failure.
  await expect(page.locator(`${OVERLAY} .ui-connect-progress__steps`)).toHaveCount(0);
  await shoot(page, "local-shell-not-found", testInfo);
});

// #8755: a local shell starts rather than connects: "Starting Zsh…", not
// "Connecting to Zsh".
test("a starting local shell says Starting, not Connecting to", async ({ page }) => {
  await boot(page);
  await openTab(page, "My zsh", { type: "local", config: { shellType: "zsh" } });
  await expect(page.locator(`${OVERLAY} .ui-content-overlay__heading`)).toHaveText("Starting Zsh…");
  await expect.poll(() => chips(page)).toEqual(["Local shell"]);
});

// #6991: a saved WSL connection whose distribution is gone names it, says how
// to fix it and offers Edit connection, instead of wsl.exe's raw text and
// "Process exited".
test("a missing WSL distribution names itself", async ({ page }, testInfo) => {
  await boot(page);
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  await openTab(
    page,
    "Ubuntu on WSL",
    { type: "wsl", config: { distribution: "Ubuntu-22.04" } },
    "saved-missing-distro"
  );
  await expect(page.locator(`${OVERLAY} .ui-content-overlay__heading`)).toHaveText(
    "WSL distribution not found"
  );
  // #8755: the distribution is the target chip.
  await expect.poll(() => chips(page)).toEqual(["WSL", "Ubuntu-22.04"]);
  await expect(page.locator(OVERLAY)).toContainText("“Ubuntu-22.04” is not installed");
  await expect(page.locator(OVERLAY)).toContainText("wsl --install -d Ubuntu-22.04");
  await expect(page.locator(`${OVERLAY} .ui-connect-progress__error`)).toHaveCount(0);
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-connection-error-details]`)
  ).toContainText("The WSL distribution “Ubuntu-22.04” is not installed.");
  await expect(page.locator(`${OVERLAY} [data-testid=terminal-connection-edit-btn]`)).toBeVisible();
  await shoot(page, "wsl-distribution-not-found", testInfo);
});

// #8754: a serial port the OS will not open, an image the runtime could not
// get, and WSL and Podman timeouts each name what failed and give advice that
// fits, with the raw text behind Details.
test("serial permission, image pull and timeouts name what failed", async ({ page }, testInfo) => {
  await boot(page);
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  const heading = page.locator(`${OVERLAY} .ui-content-overlay__heading`);
  const details = page.locator(`${OVERLAY} [data-testid=terminal-connection-error-details]`);
  const errorBox = page.locator(`${OVERLAY} .ui-connect-progress__error`);
  const edit = page.locator(`${OVERLAY} [data-testid=terminal-connection-edit-btn]`);

  await openTab(
    page,
    "Denied port",
    { type: "serial", config: { port: "/dev/ttyS-denied", baudRate: 115200 } },
    "saved-denied-port"
  );
  await expect(heading).toHaveText("No permission to open /dev/ttyS-denied");
  await expect(page.locator(OVERLAY)).not.toContainText(/another application/i);
  await expect(errorBox).toHaveCount(0);
  await expect(details).toContainText("Permission denied");
  await shoot(page, "serial-permission-denied", testInfo);

  await openTab(
    page,
    "ubuntuu",
    { type: "docker", config: { runtime: "docker", containerMode: "new", image: "ubuntuu:22.04" } },
    "saved-bad-image"
  );
  await expect(heading).toHaveText("Couldn't get image “ubuntuu:22.04”");
  await expect(page.locator(OVERLAY)).toContainText(
    "Check the image name and tag. For a private registry, sign in first with docker login"
  );
  await expect(errorBox).toHaveCount(0);
  await expect(details).toContainText("pull access denied for ubuntuu");
  await expect(edit).toBeVisible();
  await shoot(page, "docker-image-unavailable", testInfo);

  await openTab(
    page,
    "Debian on WSL",
    { type: "wsl", config: { distribution: "Debian-slow" } },
    "saved-slow-distro"
  );
  await expect(heading).toHaveText("Timed out");
  await expect(page.locator(OVERLAY)).toContainText("The distribution did not start in time.");
  await expect(page.locator(OVERLAY)).toContainText("wsl -d Debian-slow");
  await expect(page.locator(OVERLAY)).not.toContainText("local shell");
  await shoot(page, "wsl-timeout", testInfo);

  await openTab(
    page,
    "podman-slow",
    {
      type: "docker",
      config: { runtime: "podman", containerMode: "existing", existingContainer: "podman-slow" },
    },
    "saved-podman-slow"
  );
  await expect(heading).toHaveText("Timed out");
  await expect(page.locator(OVERLAY)).toContainText("Check that Podman is running");
  await expect(page.locator(OVERLAY)).not.toContainText("Check that Docker");
  await shoot(page, "podman-timeout", testInfo);
});

// #6757: a local shell whose starting directory is missing started in home;
// the strip above the live terminal says so and offers Edit connection.
test("a local shell that started outside its directory shows the fallback strip", async ({
  page,
}, testInfo) => {
  const scenario: VisualScenario = {
    terminal: true,
    answers: {
      get_directory_fallback: { missing: "/srv/build/app", startedIn: "/Users/alice" },
    },
  };
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(() =>
    window.__visual.store
      .getState()
      .addTab(
        "app",
        "local",
        { type: "local", config: { startingDirectory: "/srv/build/app" } },
        { contentType: "terminal", connectionId: "saved-app" }
      )
  );
  const strip = page.locator("[data-testid=directory-fallback-strip]");
  await strip.waitFor();
  await expect(strip).toContainText("Starting directory not found");
  await expect(strip).toContainText(
    "/srv/build/app does not exist, so the shell started in /Users/alice."
  );
  await expect(strip.locator("[data-testid=directory-fallback-edit-btn]")).toHaveText(
    "Edit connection"
  );
  const pane = page.locator(".terminal-container:has([data-testid=directory-fallback-strip])");
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "connect-overlay", `directory-fallback-strip-${theme}.png`);
    await pane.screenshot({ path: file });
    await testInfo.attach(`connect overlay directory-fallback-strip (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }
  await strip.locator("[data-testid=directory-fallback-dismiss-btn]").click();
  await expect(strip).toHaveCount(0);
});

// #8752: a telnet auto-login that was rejected, or that saw no password
// prompt in time, leaves the session open; the strip above the live terminal
// says which and offers the fix.
test("a failed telnet auto-login shows its strip above the terminal", async ({
  page,
}, testInfo) => {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    { terminal: true } satisfies VisualScenario
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  const tabId = await page.evaluate(() =>
    window.__visual.store.getState().addTab(
      "router",
      "telnet",
      {
        type: "telnet",
        config: { host: "router.lab", port: 23, authMethod: "password", username: "admin" },
      },
      { contentType: "terminal", connectionId: "saved-router" }
    )
  );
  // The session the tab opened, which the backend's event names.
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const state = window.__visual.store.getState() as unknown as {
          tabContent: Record<string, { sessionId?: string | null }>;
        };
        return state.tabContent[id as string]?.sessionId ?? null;
      }, tabId)
    )
    .not.toBeNull();
  const strip = page.locator("[data-testid=auto-login-failure-strip]");
  const pane = page.locator(".terminal-container:has([data-testid=auto-login-failure-strip])");

  const cases = [
    {
      name: "telnet-auto-login-rejected",
      failure: { reason: "rejected", timeoutSecs: 10 },
      heading: "Auto-login was rejected",
      reentry: 1,
    },
    {
      name: "telnet-auto-login-no-password-prompt",
      failure: { reason: "noPasswordPrompt", timeoutSecs: 10, lastOutput: "Passcode:" },
      heading: "Auto-login stopped: no password prompt within 10 s",
      reentry: 0,
    },
  ] as const;
  for (const c of cases) {
    await page.evaluate(
      async ([id, failure]) => {
        const state = window.__visual.store.getState() as unknown as {
          tabContent: Record<string, { sessionId?: string | null }>;
        };
        const sessionId = state.tabContent[id as string]?.sessionId;
        await window.__visual.emit("auto-login-failure", { sessionId, failure });
      },
      [tabId, c.failure] as const
    );
    await strip.waitFor();
    await expect(strip).toContainText(c.heading);
    await expect(strip.locator("[data-testid=auto-login-failure-edit-btn]")).toHaveText(
      "Edit connection"
    );
    await expect(strip.locator("[data-testid=terminal-credential-reentry-open-btn]")).toHaveCount(
      c.reentry
    );
    for (const theme of THEMES) {
      await page.evaluate((t) => window.__visual.applyTheme(t), theme);
      await settle(page);
      const file = join(SCREENS, "connect-overlay", `${c.name}-${theme}.png`);
      await pane.screenshot({ path: file });
      await testInfo.attach(`connect overlay ${c.name} (${theme})`, {
        path: file,
        contentType: "image/png",
      });
    }
  }
  await strip.locator("[data-testid=auto-login-failure-dismiss-btn]").click();
  await expect(strip).toHaveCount(0);
});

test("the connect ring's animations run without any JS timer (full motion)", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await boot(page);
  await page.evaluate(() =>
    window.__visual.store.getState().addTab(
      "192.168.0.42",
      "telnet",
      { type: "telnet", config: { host: "192.168.0.42" } },
      {
        contentType: "terminal",
      }
    )
  );
  const comet = page.locator(`${OVERLAY} .ui-connect-progress__comet`);
  await comet.waitFor();

  const read = () =>
    page.locator(OVERLAY).evaluate((el) => {
      const anim = (sel: string) => el.querySelector(sel)?.getAnimations()[0];
      const c = anim(".ui-connect-progress__comet");
      const f = anim(".ui-connect-progress__ring-fill");
      return {
        comet: c?.playState,
        cometTime: Number(c?.currentTime ?? 0),
        fill: f?.playState,
        fillTime: Number(f?.currentTime ?? 0),
      };
    });

  const first = await read();
  expect(first.comet, "the comet orbits").toBe("running");
  expect(first.fill, "the timeout fill advances").toBe("running");
  await page.waitForTimeout(400);
  const second = await read();
  expect(second.cometTime).toBeGreaterThan(first.cometTime);
  expect(second.fillTime).toBeGreaterThan(first.fillTime);
});

// #6485: a rejected sign-in on SSH and FTP says its reason once, never asks
// FTP for a key, and makes "Update credentials" the focused primary action
// with Retry secondary. #8465: it names itself ("Sign-in rejected") and
// "Update credentials" leads the one action row. Telnet has no sign-in of its
// own; a rejected auto-login shows the strip shot below (#8752).
test("a rejected sign-in leads to new credentials on SSH and FTP", async ({ page }, testInfo) => {
  await boot(page);
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  const reentry = (scope: string) =>
    page.locator(`${scope} [data-testid=terminal-credential-reentry-open-btn]`);

  await openTab(page, "rejected.example", {
    type: "ssh",
    config: { host: "rejected.example", port: 22, username: "admin", authMethod: "password" },
  });
  await expect(page.locator(`${OVERLAY} .ui-content-overlay__heading`)).toHaveText(
    "Sign-in rejected"
  );
  await expect(page.locator(OVERLAY)).toContainText(
    "The server rejected the sign-in. Check the user name and password."
  );
  // One action row, led by the fix (#8465).
  await expect(
    page.locator(`${OVERLAY} .ui-content-overlay__actions button`).first()
  ).toHaveAttribute("data-testid", "terminal-credential-reentry-open-btn");
  await expect(page.locator(`${OVERLAY} .ui-connect-progress__error`)).toHaveCount(0);
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-connection-error-details]`)
  ).toContainText("Permission denied (password).");
  await expect(reentry(OVERLAY)).toHaveText("Update credentials");
  await expect(reentry(OVERLAY)).toBeFocused();
  await expect(page.locator(`${OVERLAY} [data-testid=terminal-connection-retry-btn]`)).toHaveClass(
    /ui-btn--secondary/
  );
  await shoot(page, "ssh-sign-in-rejected", testInfo);

  await page.evaluate(() =>
    window.__visual.store
      .getState()
      .addTab(
        "rejected.example",
        "ftp",
        { type: "ftp", config: { host: "rejected.example", port: 21 } },
        { contentType: "file-browser" }
      )
  );
  const ftp = page.locator("[data-testid=file-browser-tab-error]");
  await expect(ftp.locator(".ui-content-overlay__heading")).toHaveText("Sign-in rejected");
  await expect(ftp.locator(".ui-content-overlay__actions button").first()).toHaveAttribute(
    "data-testid",
    "terminal-credential-reentry-open-btn"
  );
  await expect(ftp).toContainText(
    "The server rejected the sign-in. Check the user name and password."
  );
  await expect(ftp).not.toContainText(/\bkey\b/i);
  await expect(ftp.locator(".ui-connect-progress__error")).toHaveCount(0);
  await expect(reentry("[data-testid=file-browser-tab-error]")).toBeFocused();
  await expect(page.locator("[data-testid=file-browser-tab-retry]")).toHaveClass(
    /ui-btn--secondary/
  );
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    const file = join(SCREENS, "connect-overlay", `ftp-sign-in-rejected-${theme}.png`);
    await ftp.screenshot({ path: file });
    await testInfo.attach(`connect overlay ftp-sign-in-rejected (${theme})`, {
      path: file,
      contentType: "image/png",
    });
  }
});

// #9016: the re-entry form of a saved connection carries the connect prompt's
// shared save row. With saving off by choice it says so and offers "Turn on
// saving…", never a hidden row.
test("the re-entry form says passwords aren't saved when storage is off", async ({
  page,
}, testInfo) => {
  await boot(page, undefined, {
    credentialStore: { mode: "none", status: "unavailable", storageChosen: true },
  });
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  await openTab(
    page,
    "rejected.example",
    {
      type: "ssh",
      config: { host: "rejected.example", port: 22, username: "admin", authMethod: "password" },
    },
    "conn-rejected"
  );
  await page.locator(`${OVERLAY} [data-testid=terminal-credential-reentry-open-btn]`).click();
  const off = page.locator(`${OVERLAY} [data-testid=terminal-credential-reentry-storage-off]`);
  await expect(off).toContainText("Passwords aren't saved.");
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-credential-reentry-enable-storage]`)
  ).toHaveText("Turn on saving…");
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-credential-reentry-save-checkbox]`)
  ).toHaveCount(0);
  await shoot(page, "ssh-password-reentry-storage-off", testInfo);
});

// #10245: a saved password's re-entry box reads as the connect prompt's
// "Replace saved password", with its hint, from the same source.
test("the re-entry form of a saved password says when it is replaced", async ({
  page,
}, testInfo) => {
  await boot(page, undefined, {
    credentialStore: { mode: "os_keychain", status: "unlocked", storageChosen: true },
  });
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  await openTab(
    page,
    "rejected.example",
    {
      type: "ssh",
      config: {
        host: "rejected.example",
        port: 22,
        username: "admin",
        authMethod: "password",
        savePassword: true,
      },
    },
    "conn-rejected"
  );
  await page.locator(`${OVERLAY} [data-testid=terminal-credential-reentry-open-btn]`).click();
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-credential-reentry-save-label]`)
  ).toHaveText("Replace saved password");
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-credential-reentry-save-hint]`)
  ).toHaveText("Replaced once this password connects.");
  await expect(page.locator(OVERLAY)).not.toContainText("kept");
  await shoot(page, "ssh-password-reentry-replace", testInfo);
});

// #7075: a rejected key names its likely cause (the public key is not in the
// server's authorized_keys) and offers Copy public key, on the overlay and in
// the re-entry form, and Install on server… beside it (#10127).
test("a rejected key sign-in points at authorized_keys and copies the public key", async ({
  page,
}, testInfo) => {
  await boot(page, {
    read_ssh_public_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIM7r visual@laptop",
  });
  await page.evaluate(() => {
    window.__VISUAL_HOLD_CONNECT__ = false;
  });
  await openTab(
    page,
    "rejected.example",
    {
      type: "ssh",
      config: {
        host: "rejected.example",
        port: 22,
        username: "admin",
        authMethod: "key",
        keyPath: "/home/visual/.ssh/id_ed25519_termihub",
      },
    },
    "conn-rejected"
  );
  await expect(page.locator(`${OVERLAY} .ui-content-overlay__heading`)).toHaveText(
    "Key not accepted"
  );
  // A saved direct connection also offers the one-step fix (#10127).
  await expect(page.locator(`${OVERLAY} [data-testid=terminal-connection-install-key]`)).toHaveText(
    "Install on server…"
  );
  await expect(page.locator(OVERLAY)).toContainText(
    "The server did not accept the key. Check that its public key is in the server's ~/.ssh/authorized_keys for this user."
  );
  const copy = page.locator(`${OVERLAY} [data-testid=terminal-connection-copy-public-key]`);
  await expect(copy).toHaveText("Copy public key");
  await copy.click();
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-connection-copy-public-key-status]`)
  ).toContainText("Public key copied");
  await shoot(page, "ssh-key-sign-in-rejected", testInfo);

  await page.locator(`${OVERLAY} [data-testid=terminal-credential-reentry-open-btn]`).click();
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-credential-reentry-form]`)
  ).toBeVisible();
  // Said once, beside the hint, not again in the form.
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-credential-reentry-copy-public-key]`)
  ).toHaveCount(0);
  // The form's Reconnect is the one retry; Close tab stays (#8465).
  await expect(page.locator(`${OVERLAY} [data-testid=terminal-connection-retry-btn]`)).toHaveCount(
    0
  );
  await expect(
    page.locator(`${OVERLAY} [data-testid=terminal-connection-cancel-btn]`)
  ).toBeVisible();
  await shoot(page, "ssh-key-reentry", testInfo);
});
