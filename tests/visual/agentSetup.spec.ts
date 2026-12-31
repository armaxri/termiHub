/**
 * #6648: the agent setup dialog once detection settled: the ready form for a
 * detected host, the form for an architecture termiHub ships no agent for,
 * and a detection that failed (with Retry). #7879: a dev build's source list
 * (the dev channel's download, the branch build and the local file, each saying
 * its trust before it is picked) and a chosen local file with no `.sig` next to
 * it. #9936: the ready form leads in plain words with the detected system as a
 * fact line and the build and install path folded behind Details, with no
 * scrolling at the minimum window; the same form in update mode, for an agent
 * too old to connect, which opens with the Update agent confirm's Installed →
 * Available block and folds the source under Details too (#9962). The detecting, uploading and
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
  "dev-sources":
    "Set up an agent from a dev build: can the three sources be compared by trust before one is picked?",
  "local-unverified":
    "Set up an agent from a local file with no .sig file next to it: does the dialog say it is not verified?",
  update:
    "Update an agent too old to work with this termiHub: does the form say it updates, in plain words?",
} as const;
type State = keyof typeof STATES;

const CAPTURES = new CaptureSet<State>("agent-setup", STATES);

/** A detected Linux ARM host, as `detect_agent_arch` answers it (RemoteArchInfo). */
const ARM_HOST = {
  arch: "aarch64",
  os: "Linux",
  archSuffix: "linux-arm64",
  downloadBaseUrl:
    "https://github.com/armaxri/termiHub/releases/download/dev-develop-latest/termihub-agent-",
  downloadUrl:
    "https://github.com/armaxri/termiHub/releases/download/dev-develop-latest/termihub-agent-linux-arm64",
  buildBranch: null,
  // A dev build of develop: it offers branch builds and names its channel (#7879).
  branchBuildsAllowed: true,
  devChannel: "develop",
};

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
  "dev-sources": { choiceHelp: true, answers: { detect_agent_arch: ARM_HOST } },
  "local-unverified": {
    choiceHelp: true,
    answers: {
      detect_agent_arch: ARM_HOST,
      check_local_agent_binary: { status: "unverified" },
    },
  },
  update: {
    choiceHelp: true,
    answers: { detect_agent_arch: { ...ARM_HOST, branchBuildsAllowed: false, devChannel: null } },
    // The edge agent's last connect found an agent too old to talk to (#7127).
    agentErrors: {
      "agent-edge": "[thub-code:agent_outdated] the agent's protocol is older than this termiHub",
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

/** Open the edge agent's setup dialog (its update, in update mode) and sign in. */
async function openSetup(page: Page, update = false): Promise<void> {
  await page.evaluate(() => {
    const s = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (s.sidebarView !== "connections") s.setSidebarView("connections");
  });
  if (update) {
    await page.locator(id("agent-reason-step-update-agent-edge")).click();
  } else {
    await page.locator(id("agent-header-agent-edge")).click({ button: "right" });
    await page.locator(id("context-agent-setup")).click();
  }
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
          await openSetup(page, state === "update");
          const dialog = page.locator(DIALOG);
          switch (state) {
            case "ready":
              // #9936: a plain lead, the system as a fact, the build and the
              // install path folded, and Start setup in view without scrolling.
              await expect(page.locator(id("agent-setup-description"))).toHaveText(
                "termiHub installs its agent on agent-edge.example.com. You can watch it in an SSH terminal."
              );
              await expect(page.locator(id("agent-setup-system"))).toHaveText(
                "For Linux on ARM (aarch64)"
              );
              await expect(page.locator(id("agent-setup-details"))).not.toHaveAttribute("open");
              await expect(page.locator(id("agent-setup-arch-select"))).toBeHidden();
              await expect(page.locator(id("agent-setup-submit"))).toBeEnabled();
              await expect(page.locator(id("agent-setup-details-summary"))).toBeInViewport({
                ratio: 1,
              });
              await expect(page.locator(id("agent-setup-submit"))).toBeInViewport({ ratio: 1 });
              break;
            case "update":
              // #9962: the same Installed → Available block the Update agent
              // confirm opens with, then the lead; how it installs is folded.
              await expect(page.locator(id("agent-setup-update-versions"))).toContainText(
                "Installed"
              );
              await expect(page.locator(id("agent-setup-update-versions"))).toContainText(
                "Available"
              );
              await expect(page.locator(id("agent-setup-update-description"))).toContainText(
                "termiHub updates its agent on agent-edge.example.com"
              );
              await expect(page.locator(id("agent-setup-details"))).not.toHaveAttribute("open");
              await expect(page.locator(id("agent-setup-source-github"))).toBeHidden();
              await expect(page.locator(id("agent-setup-system"))).toBeHidden();
              await page.locator(id("agent-setup-details-summary")).click();
              await expect(page.locator(id("agent-setup-system"))).toHaveText(
                "For Linux on ARM (aarch64)"
              );
              await page.locator(id("agent-setup-details-summary")).click();
              await expect(page.locator(id("agent-setup-submit"))).toHaveText("Update");
              await expect(page.locator(id("agent-setup-submit"))).toBeEnabled();
              break;
            case "ready-unsupported":
              // #6664: the host is warned (named by its processor) and Start
              // stays disabled until a usable source is chosen. #9936: Details
              // opened by itself.
              await expect(page.locator(id("agent-setup-details"))).toHaveAttribute("open", "");
              await expect(page.locator(id("agent-setup-arch-warning"))).toContainText(
                "Unsupported processor"
              );
              await expect(page.locator(id("agent-setup-arch-warning"))).toContainText(
                "no agent is built for Linux on riscv64"
              );
              // #9973: the system line reads the same as for a known build,
              // and the way out is an agent file, not a "binary".
              await expect(page.locator(id("agent-setup-system"))).toHaveText(
                "For Linux on riscv64"
              );
              await expect(page.locator(id("agent-setup-arch-warning"))).toContainText(
                "Use an agent file built for riscv64 (below)"
              );
              await expect(page.locator(DIALOG)).not.toContainText("binary");
              await expect(page.locator(DIALOG)).not.toContainText("chosen above");
              await expect(page.locator(id("agent-setup-submit"))).toBeDisabled();
              // #8519: one file picker, the local source's Browse.
              await expect(
                page.locator(id("agent-setup-arch-warning")).getByRole("button")
              ).toHaveCount(0);
              break;
            case "dev-sources":
              // #7879: each source says its trust before it is picked, and the
              // download names the dev channel instead of "released".
              await expect(page.locator(id("agent-setup-source-github-trust"))).toHaveText(
                "Dev build (develop): checked against the dev key before install"
              );
              await expect(page.locator(id("agent-setup-source-branch-trust"))).toHaveText(
                "Not signed: the agent is marked Unverified"
              );
              await expect(page.locator(id("agent-setup-source-local-trust"))).toContainText(
                ".sig file"
              );
              await expect(page.locator(id("agent-setup-source-github-summary"))).not.toContainText(
                "released"
              );
              break;
            case "local-unverified":
              await page.locator(id("agent-setup-source-local")).click();
              await page.locator(id("agent-setup-binary-path")).fill("/home/ops/termihub-agent");
              await expect(page.locator(id("agent-setup-local-unverified"))).toContainText(
                "not verified by termiHub"
              );
              await expect(page.locator(id("agent-setup-submit"))).toBeDisabled();
              // #8519: the confirmation Start setup waits on is in view at the
              // minimum window, and the footer says why the button is off.
              await expect(page.locator(id("agent-setup-allow-unverified"))).toBeInViewport({
                ratio: 1,
              });
              await expect(page.locator(id("agent-setup-submit-reason"))).toHaveText(
                "Confirm the unverified file above."
              );
              break;
            case "detection-failed":
              await expect(dialog).toContainText("Permission denied");
              // #8519: the fix is a button (Edit agent…) beside Retry, and the
              // failure draws the octagon, not red text alone.
              await expect(dialog.getByRole("button", { name: "Retry" })).toBeVisible();
              await expect(dialog.getByRole("button", { name: "Edit agent…" })).toBeVisible();
              await expect(
                page.locator(`${id("agent-setup-detect-error")} [data-icon="failure"]`)
              ).toBeVisible();
              break;
          }
          await restPointer(page);
          await CAPTURES.shoot(page, state, win, theme, DIALOG);
        });
      }
    });
  }
}
