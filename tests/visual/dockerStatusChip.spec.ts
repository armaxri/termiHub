/**
 * #10267: a Docker or Podman tab's status-bar session chip, so a reviewer can
 * grade it beside the other session chips: the runtime and the container,
 * Compose service or image, as the connect card names them (#8755), and the
 * shared state word once the session is down (#9387).
 *
 * At the default and the minimum window, in dark and light, audited for layout.
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts dockerStatusChip.spec --workers=1`.
 * The shots land in `test-results/screens/docker-status-chip/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "./visualTest";

import { boot, CAPTURE_THEMES, CAPTURE_WINDOWS, CaptureSet, id, restPointer } from "./captureKit";

const STATES = {
  "docker-container":
    "I'm in a shell in a running Docker container: does the status bar say which container and runtime?",
  "podman-compose":
    "I'm in a Compose service's container on Podman: does the bar say Podman and the project/service?",
  "docker-exited":
    "My container shell exited: does the bar's chip say so in words, greyed, still naming the container?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("docker-status-chip", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

const BAR = id("status-bar");
const CHIP = id("status-bar-docker");

const DOCKER = {
  type: "docker",
  config: { containerMode: "existing", existingContainer: "shop-web-1", shell: "bash" },
};
const PODMAN_COMPOSE = {
  type: "docker",
  config: { runtime: "podman", containerMode: "compose", composeService: "shop/web" },
};

const CONNECTED = { status: "connected", reconnect: { phase: "idle", attempt: 0, delayMs: 0 } };

/** Boot, open one terminal tab with `config`, mark it connected, and return its id. */
async function bootTab(
  page: Page,
  theme: string,
  title: string,
  config: { type: string; config: Record<string, unknown> }
): Promise<string> {
  await boot(page, { populated: true, terminal: true }, theme);
  const tabId = await page.evaluate(
    ([t, cfg]) =>
      window.__visual.store
        .getState()
        .addTab(t, cfg.type, cfg, { contentType: "terminal" }) as string,
    [title, config] as const
  );
  await setSessions(page, { [tabId]: CONNECTED });
  return tabId;
}

/** Push the `session-lifecycle` records, by tab id. */
async function setSessions(page: Page, sessions: Record<string, unknown>): Promise<void> {
  await page.evaluate((s) => window.__visual.setSessions(s), sessions);
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`docker status chip at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("docker container", async ({ page }) => {
        await bootTab(page, theme, "shop-web-1", DOCKER);
        const chip = page.locator(CHIP);
        await expect(chip).toHaveText("Docker: shop-web-1");
        await expect(chip).not.toHaveAttribute("data-down", "true");
        await restPointer(page);
        await CAPTURES.shoot(page, "docker-container", win, theme, BAR);
      });

      test("podman compose", async ({ page }) => {
        await bootTab(page, theme, "web", PODMAN_COMPOSE);
        await expect(page.locator(CHIP)).toHaveText("Podman: shop/web");
        await restPointer(page);
        await CAPTURES.shoot(page, "podman-compose", win, theme, BAR);
      });

      test("docker exited", async ({ page }) => {
        const tab = await bootTab(page, theme, "shop-web-1", DOCKER);
        await setSessions(page, {
          [tab]: {
            status: "disconnected",
            reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
            endReason: "unexpected",
            exit: { reason: "clean", code: 1 },
          },
        });
        const chip = page.locator(CHIP);
        await expect(chip).toContainText("Docker: shop-web-1 · Process exited");
        await expect(chip).toHaveAttribute("data-down", "true");
        await restPointer(page);
        await CAPTURES.shoot(page, "docker-exited", win, theme, BAR);
      });
    });
  }
}
