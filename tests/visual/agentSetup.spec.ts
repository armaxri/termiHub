/**
 * #6648: the agent setup dialog once detection settled: the ready form for a
 * detected host, the form for an architecture termiHub ships no agent for,
 * and a detection that failed (with Retry). The detecting, uploading and
 * failed-setup states are agentSetupProgress.spec.ts's (#6647). Each at the
 * default and the minimum window, in dark and light, audited for layout.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts agentSetup.spec --workers=1`.
 * The shots land in `test-results/screens/agent-setup/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "@playwright/test";

import { boot, CAPTURE_THEMES, CAPTURE_WINDOWS, CaptureSet, id, restPointer } from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";

const DIALOG = "[role=dialog]";

const STATES = {
  ready: "Set up an agent on a detected Linux ARM host: is the form ready to go?",
  "ready-unsupported":
    "Set up an agent on a host with an architecture termiHub ships no agent for.",
  "detection-failed": "Set up an agent on a host that refuses the sign-in: what now?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("agent-setup", STATES);

/** What each state's `detect_agent_arch` does (the choice-help scenario answers it). */
const SCENARIOS: Record<State, VisualScenario> = {
  ready: { choiceHelp: true },
  "ready-unsupported": {
    choiceHelp: true,
    answers: {
      detect_agent_arch: {
        arch: "riscv64",
        os: "Linux",
        // No agent is built for it: no suffix, no download (RemoteArchInfo).
        archSuffix: null,
        downloadBaseUrl:
          "https://github.com/armaxri/termiHub/releases/download/v0.1.0/termihub-agent-",
        downloadUrl: null,
        buildBranch: null,
      },
    },
  },
  "detection-failed": {
    choiceHelp: true,
    rejects: {
      detect_agent_arch: {
        code: "auth_failed",
        message:
          "Authentication failed for deploy@edge-gw.example.com: Permission denied (password).",
      },
    },
  },
};

test.beforeAll(() => CAPTURES.writeIndex());

/** Open the edge agent's setup dialog and sign in. */
async function openSetup(page: Page): Promise<void> {
  await page.evaluate(() => {
    const s = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (s.sidebarView !== "connections") s.setSidebarView("connections");
  });
  await page.locator(id("agent-header-agent-edge")).click({ button: "right" });
  await page.locator(id("context-agent-setup")).click();
  await page.locator(id("password-prompt-input")).fill("secret");
  await page.locator(id("password-prompt-connect")).click();
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`agent setup at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      for (const state of Object.keys(STATES) as State[]) {
        test(state, async ({ page }) => {
          await boot(page, SCENARIOS[state], theme);
          await openSetup(page);
          const dialog = page.locator(DIALOG);
          switch (state) {
            case "ready":
              await expect(dialog).toContainText("Detected: Linux / aarch64");
              await expect(page.locator(id("agent-setup-submit"))).toBeEnabled();
              break;
            case "ready-unsupported":
              // #6664: the host is warned (named by its processor) and Start
              // stays disabled until a usable source is chosen.
              await expect(page.locator(id("agent-setup-arch-warning"))).toContainText(
                "Unsupported processor"
              );
              await expect(page.locator(id("agent-setup-arch-warning"))).toContainText(
                "Linux / riscv64"
              );
              await expect(page.locator(id("agent-setup-submit"))).toBeDisabled();
              break;
            case "detection-failed":
              await expect(dialog).toContainText("Permission denied");
              await expect(dialog.getByRole("button", { name: "Retry" })).toBeVisible();
              break;
          }
          await restPointer(page);
          await CAPTURES.shoot(page, state, win, theme, DIALOG);
        });
      }
    });
  }
}
