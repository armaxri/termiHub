/**
 * #6901: one way to say "needs attention". With an app update, a plugin
 * update, an outdated agent and a failed service, every mark uses the same
 * StatusDot tones (amber: offered or waiting; red: failed or security):
 *
 * - the status bar: update chip, plugins chip "N plugins · 1 update", agents
 *   chip "N agents · 1 update", Services chip with its red dot;
 * - the activity bar: the Plugins count badge (amber), the Services count
 *   badge for the failed tunnel (red, #7091), the Automations count badge for
 *   a run that failed unseen and a blocked schedule (red, #9496) and the
 *   gear's dot;
 * - the gear menu: the "Updates" item repeats the dot;
 * - the Plugins view: the row's amber dot;
 * - a reconnecting tunnel: the Services chip's amber dot (#7091).
 *
 * Dark and Light, to `screens/attention-states/`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

// This spec shows a failure toast on purpose: its shots show a failed agent and a failed connect toasting off screen (#10070).
test.use({ failureToastInShots: true });

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const THEMES = ["dark", "light"] as const;

const RELEASE_APP_INFO = { version: "0.1.0", gitHash: "visual", isDev: false, buildBranch: "main" };

const UPDATE = {
  available: true,
  latestVersion: "0.2.0",
  releaseUrl: "https://github.com/armaxri/termiHub/releases/tag/v0.2.0",
  releaseNotes: "- Faster reconnects",
  isSecurity: false,
  channel: "stable",
  outcome: "updateAvailable",
  installMethod: "inApp",
};

test.use({ viewport: { width: 1280, height: 800 } });

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot with an app update, three plugins (one with an update) and a failed tunnel. */
async function boot(page: Page): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    {
      populated: true,
      statusBarBusy: true,
      outdatedAgent: true,
      answers: { get_app_info: RELEASE_APP_INFO, check_for_updates: UPDATE },
    } as VisualScenario
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
  await page.evaluate(async () => {
    const visual = window.__visual;
    const store = visual.store as unknown as {
      getState(): Record<string, unknown> & { checkForUpdates(manual: boolean): Promise<void> };
      setState(partial: Record<string, unknown>): void;
    };
    await store.getState().checkForUpdates(true);
    const plugin = (id: string, name: string) => ({
      manifest: {
        id,
        name,
        version: "1.0.0",
        author: "",
        description: "",
        license: "MIT",
        apiVersion: "1.0",
        platforms: ["linux", "macos", "windows"],
        permissions: [],
        extensions: {},
      },
      state: "active",
      installedAt: 0,
    });
    const stats = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
    store.setState({
      plugins: [
        plugin("kube-exec", "Kubernetes Exec"),
        plugin("syslog", "Syslog highlighter"),
        plugin("hex", "Hex inspector"),
      ],
      tunnels: [
        {
          id: "shop-db",
          name: "Shop database",
          sshConnectionId: "conn",
          tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
          autoStart: false,
          reconnectOnDisconnect: false,
        },
      ],
      tunnelStates: { "shop-db": { status: "error", stats } },
      // A run that failed this session, unseen: the Automations badge (#9496).
      automationRuns: [
        {
          id: "run-backup",
          automationId: "backup",
          automationName: "Nightly backup",
          status: "failed",
          endedAt: new Date(Date.now() + 1000).toISOString(),
        },
      ],
      // The popup would cover the bar; its dot stays on the chip and the gear.
      updateNotificationDismissed: true,
    });
    visual.pluginUpdates.setState({
      indexOffers: {
        "kube-exec": {
          entry: { id: "kube-exec", version: "1.1.0" },
          installedVersion: "1.0.0",
          installStatus: "updateAvailable",
          installable: true,
        },
      },
    });
  });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

async function shoot(page: Page, target: Locator, name: string, testInfo: TestInfo) {
  for (const theme of THEMES) {
    await page.evaluate((t) => window.__visual.applyTheme(t), theme);
    await settle(page);
    await expect(target).toBeVisible();
    const file = join(SCREENS, "attention-states", `${name}-${theme}.png`);
    await target.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(`attention ${name} (${theme})`, { path: file, contentType: "image/png" });
  }
}

test("every attention mark uses the same dot, badge and words", async ({ page }, testInfo) => {
  await boot(page);

  // Status bar: each chip's dot, its count in words.
  const bar = page.locator("[data-testid=status-bar]");
  await expect(page.locator("[data-testid=update-indicator-dot]")).toHaveClass(
    /attention-mark--notice/
  );
  const plugins = page.locator("[data-testid=plugins-indicator]").first();
  await expect(plugins).toContainText("3 plugins · 1 update");
  await expect(plugins).toHaveAttribute("aria-label", /^3 plugins · 1 update available/);
  await expect(page.locator("[data-testid=plugins-indicator-dot]").first()).toHaveClass(
    /attention-mark--notice/
  );
  await expect(page.locator("[data-testid=services-indicator-dot]").first()).toHaveClass(
    /attention-mark--error/
  );
  // Each mark has its shape, never a colour alone (#9495).
  await expect(page.locator("[data-testid=update-indicator-dot]")).toHaveAttribute(
    "data-icon",
    "warning"
  );
  await expect(page.locator("[data-testid=services-indicator-dot]").first()).toHaveAttribute(
    "data-icon",
    "failure"
  );
  await shoot(page, bar, "status-bar", testInfo);

  // Activity bar: the Plugins count badge (amber) and the gear's dot.
  const activity = page.locator("[data-testid=activity-bar]");
  const badge = page.locator("[data-testid=activity-bar-badge-plugins]");
  await expect(badge).toHaveText("1");
  await expect(badge).toHaveAttribute("data-tone", "notice");
  await expect(badge.locator(".attention-mark")).toHaveAttribute("data-icon", "warning");
  await expect(page.locator("[data-testid=activity-bar-plugins]")).toHaveAttribute(
    "aria-label",
    "Plugins, 1 update available"
  );
  await expect(page.locator("[data-testid=activity-bar-settings]")).toHaveAttribute(
    "aria-label",
    "Settings, update available"
  );
  await expect(page.locator("[data-testid=activity-bar-settings-dot]")).toBeVisible();
  // The failed tunnel marks the Services button, too (#7091).
  const services = page.locator("[data-testid=activity-bar-badge-services]");
  await expect(services).toHaveText("1");
  await expect(services).toHaveAttribute("data-tone", "error");
  await expect(services.locator(".attention-mark")).toHaveAttribute("data-icon", "failure");
  await expect(page.locator("[data-testid=activity-bar-services]")).toHaveAttribute(
    "aria-label",
    "Services, 1 error"
  );
  // A run that failed unseen, plus the populated scenario's schedule with no
  // target (blocked), mark the Automations button the same way (#9496).
  const automations = page.locator("[data-testid=activity-bar-badge-automations]");
  await expect(automations).toHaveText("2");
  await expect(automations).toHaveAttribute("data-tone", "error");
  await expect(automations.locator(".attention-mark")).toHaveAttribute("data-icon", "failure");
  await expect(page.locator("[data-testid=activity-bar-automations]")).toHaveAttribute(
    "aria-label",
    "Automations, 1 run failed, 1 schedule blocked"
  );
  await shoot(page, activity, "activity-bar", testInfo);

  // The Plugins view: the row's amber dot, its one mark (#8147).
  await page.locator("[data-testid=activity-bar-plugins]").click();
  const row = page.locator("[data-testid=plugin-update-badge-kube-exec] .status-dot");
  await expect(row).toHaveClass(/status-dot--notice/);
  await shoot(page, page.locator("[data-testid=sidebar]"), "plugins-view", testInfo);

  // The gear menu: "Updates" repeats the dot.
  await page.locator("[data-testid=activity-bar-settings]").click();
  const updates = page.locator("[data-testid=settings-menu-updates]");
  await expect(updates.locator("[data-testid=updates-menu-dot]")).toBeVisible();
  await shoot(page, page.locator("[role=menu]"), "gear-menu", testInfo);
});

test("an outdated agent's chip uses the amber dot, not an arrow", async ({ page }, testInfo) => {
  await boot(page);
  // The build server whose connect failed connects again: only the update is left (#7128).
  await page.evaluate(() =>
    window.__visual.emit("agent-state-change", { session_id: "agent-down", state: "connecting" })
  );
  const agents = page.locator("[data-testid=agent-updates-indicator]").first();
  await agents.waitFor({ state: "attached" });
  await expect(agents).toHaveText("1 agent · 1 update");
  await expect(agents.locator("svg.lucide-circle-arrow-up")).toHaveCount(0);
  // An agent is the server glyph, not the file browser's drive (#8274).
  await expect(agents.locator("svg.lucide-server")).toHaveCount(1);
  await expect(agents.locator("svg.lucide-hard-drive")).toHaveCount(0);
  await expect(page.locator("[data-testid=agent-updates-dot]").first()).toHaveClass(
    /attention-mark--notice/
  );
  await shoot(page, page.locator("[data-testid=status-bar]"), "agents-chip", testInfo);
});

test("a reconnecting tunnel puts the amber dot on the Services chip", async ({
  page,
}, testInfo) => {
  await boot(page);
  await page.evaluate(() => {
    const store = window.__visual.store as unknown as {
      setState(partial: Record<string, unknown>): void;
    };
    const stats = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
    store.setState({ tunnelStates: { "shop-db": { status: "reconnecting", stats } } });
  });
  await settle(page);
  const chip = page.locator("[data-testid=services-indicator]").first();
  await expect(chip).toHaveText("1 file server running · 1 reconnecting");
  await expect(page.locator("[data-testid=services-indicator-dot]").first()).toHaveClass(
    /attention-mark--notice/
  );
  // Reconnecting needs no action: no badge on the activity bar.
  await expect(page.locator("[data-testid=activity-bar-badge-services]")).toHaveCount(0);
  await shoot(page, page.locator("[data-testid=status-bar]"), "services-reconnecting", testInfo);
});

test("a failed agent keeps the agents chip, badges Connections and toasts off-screen (#7128)", async ({
  page,
}, testInfo) => {
  await boot(page);
  // The app starts on Connections: the build server that failed there was seen.
  await expect(page.locator("[data-testid=activity-bar-badge-connections]")).toHaveCount(0);
  await page.evaluate(() => {
    const store = window.__visual.store.getState() as unknown as {
      setSidebarView(view: string): void;
    };
    store.setSidebarView("services");
  });
  // The lab agent drops while Services shows, and its reconnect gives up.
  await page.evaluate(async () => {
    await window.__visual.emit("agent-state-change", {
      session_id: "agent-lab",
      state: "reconnecting",
    });
  });
  const chip = page.locator("[data-testid=agent-updates-indicator]").first();
  await expect(chip).toContainText("1 agent reconnecting · 1 failed");
  await page.evaluate(async () => {
    await window.__visual.emit("agent-state-change", {
      session_id: "agent-lab",
      state: "disconnected",
      error: "Connection timed out after 3 attempts",
    });
  });

  // The chip stays and says both failed, red.
  await expect(chip).toHaveText("2 agents failed");
  await expect(chip).toHaveAttribute("aria-label", "2 agents failed — click to open Connections");
  await expect(page.locator("[data-testid=agent-updates-dot]").first()).toHaveClass(
    /attention-mark--error/
  );
  // Connections counts the one not seen yet, red.
  const badge = page.locator("[data-testid=activity-bar-badge-connections]");
  await expect(badge).toHaveText("1");
  await expect(badge).toHaveAttribute("data-tone", "error");
  await expect(page.locator("[data-testid=activity-bar-connections]")).toHaveAttribute(
    "aria-label",
    "Connections, 1 agent failed"
  );
  // One failure toast names it, with Reconnect and the link Show agent (#9167).
  const toast = page.locator("[data-testid=agent-lost-toast]");
  await expect(toast).toContainText("Lost the connection to “Raspberry Pi in the lab");
  await expect(toast).toContainText("Connection timed out after 3 attempts");
  await expect(page.locator("[data-testid=agent-lost-reconnect]")).toHaveText("Reconnect");
  await expect(page.locator("[data-testid=agent-lost-show]")).toHaveText("Show agent");
  await shoot(page, page.locator("[data-testid=status-bar]"), "agents-failed-chip", testInfo);
  await shoot(page, page.locator("[data-testid=activity-bar]"), "agents-failed-badge", testInfo);
  await shoot(page, toast, "agent-lost-toast", testInfo);

  // Show agent opens Connections at the agent, and the badge goes.
  await page.locator("[data-testid=agent-lost-show]").click();
  await expect(page.locator("[data-testid=agent-node-agent-lab]")).toBeVisible();
  await expect(badge).toHaveCount(0);
  // Its reason line offers Reconnect beside Show error (#9167).
  await expect(page.locator("[data-testid=agent-reason-step-reconnect-agent-lab]")).toHaveText(
    "Reconnect"
  );
  await expect(page.locator("[data-testid=agent-reason-step-details-agent-lab]")).toBeVisible();
  await shoot(page, page.locator("[data-testid=sidebar]"), "agent-lost-shown", testInfo);
});

test("Zen keeps the missed count and the schedules in the top-right pill (#9500)", async ({
  page,
}, testInfo) => {
  await boot(page);
  await page.evaluate(async () => {
    const store = window.__visual.store as unknown as {
      setState(partial: Record<string, unknown>): void;
    };
    // The Zen preset: no status bar, no activity bar, no sidebar.
    store.setState({
      layoutConfig: {
        activityBarPosition: "hidden",
        sidebarPosition: "left",
        sidebarVisible: false,
        statusBarVisible: false,
        hiddenActivityBarViews: [],
      },
    });
    // A failure raised while the window was in the background.
    document.hasFocus = () => false;
    const { toast } = await import("/app/src/components/ui/Toast/toast.ts");
    toast.error("Couldn't connect", { description: "fail.example: Connection refused." });
  });
  await settle(page);
  await expect(page.locator("[data-testid=status-bar]")).toHaveCount(0);
  const pill = page.locator("[data-testid=status-bar-pill]");
  // The bar's own chips, with their words and marks.
  await expect(pill.locator("[data-testid=notification-bell]")).toHaveAttribute(
    "aria-label",
    "Recent notifications, 1 missed — click to open"
  );
  // The harness's one schedule has no target, so the chip says it is blocked.
  await expect(pill.locator("[data-testid=schedule-status]")).toContainText("1 schedule blocked");
  await shoot(
    page,
    page.locator("[data-testid=terminal-view-toolbar-actions]"),
    "zen-pill",
    testInfo
  );
});
