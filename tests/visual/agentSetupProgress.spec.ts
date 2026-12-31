/**
 * Agent setup progress (#6647), in the rendered app at the minimum window and
 * the usual one, in dark and light: the dialog while it detects the host, mid
 * upload ("Step 3 of 5 · Uploading the agent" with a determinate bar and sizes)
 * and after a failure (a plain kind, one next step, the raw text behind
 * Details). Also a host no agent is built for (#6659): no build preselected,
 * Start setup disabled, and a warning naming the processor. It opens on "Use
 * local file" with the network sources disabled, all above the fold at 800x600
 * (#6793); the local source's Browse is the one file picker (#8519).
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts agentSetupProgress`.
 * The shots land in `test-results/screens/agent-setup-progress/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them. Every shot is
 * audited for layout.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "agent-setup-progress");
const DIALOG = "[role=dialog]";
const id = (testId: string) => `[data-testid="${testId}"]`;

const STATES = {
  detecting: "Set up an agent: is it doing anything yet?",
  uploading: "Set up an agent over a slow link: how far is it, and how long is left?",
  failed: "The setup failed: what went wrong and what do I try?",
  unsupported: "Set up an agent on a riscv64 host: why can't I start, and what now?",
} as const;
type State = keyof typeof STATES;

const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: WINDOWS.flatMap((w) =>
          THEMES.map((theme) => `${name}--${w.width}x${w.height}--${theme}.png`)
        ),
      })),
      null,
      2
    )}\n`
  );
});

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** What `detect_agent_arch` answers for a host no agent is built for (#6659). */
const RISCV_HOST = {
  arch: "riscv64",
  os: "Linux",
  archSuffix: null,
  downloadBaseUrl: "https://github.com/armaxri/termiHub/releases/download/v0.1.0/termihub-agent-",
  downloadUrl: null,
  buildBranch: null,
};

async function boot(page: Page, theme: string, state: State): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = {
        populated: true,
        choiceHelp: true,
        agentSetupDetectHold: s.hold,
        ...(s.host ? { answers: { detect_agent_arch: s.host } } : {}),
      };
    },
    { hold: state === "detecting", host: state === "unsupported" ? RISCV_HOST : null }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => window.__visual.applyTheme(t), theme);
}

/** Open the agent's setup dialog and sign in. */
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

/** Start the setup from the ready form. */
async function start(page: Page): Promise<void> {
  const submit = page.locator(id("agent-setup-submit"));
  await expect(submit).toBeEnabled();
  await submit.click();
  await page.locator(id("agent-setup-progress")).waitFor();
}

/** Deliver one `agent-setup-progress` event for the setup's agent. */
async function progress(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(
    (p) =>
      window.__visual.emit("agent-setup-progress", {
        agentId: "agent-edge",
        sessionId: null,
        ...p,
      }),
    payload
  );
}

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;

  for (const theme of THEMES) {
    test.describe(`agent setup progress at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shoot(page: Page, state: State): Promise<void> {
        await settle(page);
        const issues = await page.evaluate(auditLayout, {
          root: DIALOG,
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues, state).toEqual([]);
        const path = join(DIR, `${state}--${size}--${theme}.png`);
        await page.screenshot({ path });
        await test.info().attach(`${state} (${size}, ${theme})`, {
          path,
          contentType: "image/png",
        });
      }

      for (const state of Object.keys(STATES) as State[]) {
        test(state, async ({ page }) => {
          await boot(page, theme, state);
          await openSetup(page);
          switch (state) {
            case "detecting": {
              await expect(page.locator(DIALOG)).toContainText(
                "Connecting and checking the host's system…"
              );
              break;
            }
            case "uploading": {
              await start(page);
              await progress(page, {
                step: "upload",
                message: "Uploading the agent…",
                stepIndex: 3,
                stepTotal: 5,
                bytesSent: 3 * 1024 * 1024,
                bytesTotal: 12 * 1024 * 1024,
              });
              const running = page.locator(id("agent-setup-progress"));
              await expect(running).toContainText("Step 3 of 5 · Uploading the agent");
              await expect(page.locator(id("agent-setup-upload-bytes"))).toHaveText(
                "3.0 MB of 12.0 MB · 25%"
              );
              await expect(running.locator("[role=progressbar]")).toHaveAttribute(
                "aria-valuenow",
                "25"
              );
              break;
            }
            case "failed": {
              await start(page);
              await progress(page, {
                step: "error",
                message: "Upload failed: SSH error: create remote file failed: Permission denied",
                failureKind: "noWriteAccess",
              });
              await expect(page.locator(id("agent-setup-error-title"))).toHaveText(
                "No write access on the host"
              );
              const error = page.locator(id("agent-setup-error"));
              await error.locator("summary").click();
              await expect(page.locator(id("agent-setup-error-details"))).toContainText(
                "Permission denied"
              );
              // #8519: the octagon, the fix as a button, and the primary is a retry.
              await expect(error.locator('[data-icon="failure"]')).toBeVisible();
              await expect(page.locator(id("agent-setup-error-change-path"))).toHaveText(
                "Change install path"
              );
              await expect(page.locator(id("agent-setup-submit"))).toHaveText("Retry");
              await error.scrollIntoViewIfNeeded();
              break;
            }
            case "unsupported": {
              const warning = page.locator(id("agent-setup-arch-warning"));
              await expect(warning).toContainText("no agent is built for Linux / riscv64");
              await expect(page.locator(id("agent-setup-arch-select"))).toHaveAttribute(
                "data-value",
                ""
              );
              await expect(page.locator(id("agent-setup-submit"))).toBeDisabled();
              // The one source that can work is chosen, and the way forward is
              // in view without scrolling (#6793).
              const local = page.locator(id("agent-setup-source-local"));
              await expect(local).toHaveAttribute("aria-checked", "true");
              await expect(page.locator(id("agent-setup-binary-path"))).toBeFocused();
              await expect(page.locator(id("agent-setup-source-github"))).toBeDisabled();
              await expect(
                page.locator(id("agent-setup-source-github-disabled-reason"))
              ).toHaveText("No riscv64 build is released.");
              // A release build offers no branch builds at all (#7672).
              await expect(page.locator(id("agent-setup-source-branch"))).toHaveCount(0);
              await expect(warning.getByRole("button")).toHaveCount(0);
              await expect(page.locator(id("agent-setup-submit-reason"))).toHaveText(
                "Choose the agent binary to install."
              );
              await expect(warning).toBeInViewport({ ratio: 1 });
              await expect(local).toBeInViewport({ ratio: 1 });
              await expect(page.locator(id("agent-setup-binary-path"))).toBeInViewport({
                ratio: 1,
              });
              break;
            }
          }
          await shoot(page, state);
        });
      }
    });
  }
}
