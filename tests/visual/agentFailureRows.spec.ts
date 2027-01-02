/**
 * #6591: an agent whose connect failed says why in a terminal tab's words,
 * with the tab's next steps. A timeout reads "Timed out connecting to …" with
 * Edit remote agent (#8517); an SSH agent that is not ready names this computer's
 * key agent and leads with Set up SSH agent, then Copy ssh-agent command (#9467),
 * and its Show error dialog offers the same steps and the start command to copy. An expanded agent whose host has no agent yet
 * says so once, with one Set up agent (#7262). A failed agent's row action and
 * its menu item are one action: "Reconnect" with the refresh glyph in both
 * (#8257). F2 renames the agent in place and its menu's Rename carries F2,
 * Edit… no key (#8468). A row's tooltip never shows over the row's menu,
 * opened by a right-click or Shift+F10 (#8523). A rejected password says so in
 * a terminal's words and leads with Sign in again…, in the row and in Show
 * error (#10131). A connect that fails from the row is said once, on the row;
 * only when the row went out of sight does a toast say it, with Retry and
 * Show agent, as the palette's connect does (#10133). An agent whose host still
 * runs the root service of an earlier setup shows the strip under its row,
 * with Copy command and Set up agent…, and the root command behind "Or remove
 * it as root" (#7858, #10134); opened, Copy command stays in the pane
 * (#10172). 800x600 and 1280x800, dark and light.
 * Screenshots and `index.json` land in screens/agent-failures/ for review.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { auditLayout } from "./layoutAudit";
import { parkPointer } from "./parkPointer";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "agent-failures");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;

const STATES = {
  rows: "Why did these agents not connect, and what do I do about it?",
  "agent-not-ready":
    "The SSH agent was not ready: the full error, the start command to copy, Edit remote agent.",
  "not-installed":
    "An expanded agent whose host has no agent yet: is it said once, with one Set up agent?",
  "failed-menu":
    "A failed agent's menu: does it name and draw its first item as the row's Reconnect?",
  "sign-in-rejected":
    "The server rejected the password: does the row say so, and lead with Sign in again… before Edit remote agent?",
  "sign-in-rejected-error":
    "The rejected sign-in's full error: Sign in again… as the primary step, Edit remote agent beside it.",
  "connect-failed-row":
    "Reconnect from the row timed out: is it said once, on the row, with no toast repeating it?",
  "connect-failed-hidden":
    "The sidebar was hidden while the connect ran: does the toast name the agent, with Retry and Show agent?",
  "legacy-service":
    "The host still runs a root service from an earlier setup: does the strip under the row say so, with Set up agent… leading?",
  "legacy-service-command":
    "The strip's root command opened: can it be read whole, and copied with Copy command?",
  "editor-offline":
    "An offline agent's editor, Agent page: is it named after the agent, and does Default shell say it is offline with Connect agent?",
} as const;
type State = keyof typeof STATES;

const ERRORS = {
  "agent-edge": "[thub-code:timeout] Connection timed out after 10s",
  "agent-down":
    "[thub-code:agent_auth_failed] SSH agent connect failed: No such file or directory (os error 2)",
};

/** #7262: the edge agent's host has no agent yet. */
const NOT_INSTALLED_ERRORS = {
  ...ERRORS,
  "agent-edge": "[thub-code:agent_missing] termihub-agent: not found",
};

/** #10131: the edge agent's password was rejected. */
const SIGN_IN_REJECTED_ERRORS = {
  ...ERRORS,
  "agent-edge": "[thub-code:auth_failed] Authentication failed",
};

/** #7858: the root command an earlier setup's service is removed with. */
const LEGACY_COMMAND =
  "systemctl disable --now termihub-agent; rm /etc/systemd/system/termihub-agent.service";

/** #10133: every agent connect fails, as a timeout. */
const CONNECT_TIMEOUT = "[thub-code:timeout] Connection timed out after 10s";

/**
 * Reconnect the edge agent from its row, typing the password it asks for, and
 * with `hideSidebar` hide the sidebar while the connect runs (#10133).
 */
async function connectEdge(page: Page, opts: { hideSidebar?: boolean } = {}): Promise<void> {
  const header = page.locator(id("agent-header-agent-edge"));
  await header.hover();
  await page.locator(id("agent-reconnect-agent-edge")).click();
  const prompt = page.locator(id("password-prompt-input"));
  await prompt.waitFor({ timeout: 5_000 });
  await prompt.fill("secret");
  if (opts.hideSidebar) {
    await page.evaluate(() => {
      const state = window.__visual.store.getState() as unknown as {
        updateLayoutConfig(patch: { sidebarVisible: boolean }): void;
      };
      state.updateLayoutConfig({ sidebarVisible: false });
    });
  }
  await page.keyboard.press("Enter");
}

/** One reason line's steps as the eye reads them (#9167). */
interface StepLayout {
  /** The step labels, per line. */
  lines: string[][];
  /** Per line: whether its first step's "·" shows (it must not). */
  leadingSepShows: boolean[];
  /** Whether every "·" between two steps on one line shows (it must). */
  innerSepsShow: boolean;
  /** Per line: how far its first step's text starts from the indent, in px. */
  textFromIndent: number[];
}

/**
 * Where a reason line's steps sit: grouped by line, whether each line's first
 * "·" is visible (the line cuts it off left of its indent), and where its text
 * starts against the reason's indent. Scrolls the steps into view first.
 */
async function stepLayout(page: Page, stepsTestId: string): Promise<StepLayout> {
  const stepsLocator = page.locator(id(stepsTestId));
  // A "·" is found visible by hitting it, so the steps must be in view: at
  // 800x600 the last agent's steps sit below the fold of the agents list.
  await stepsLocator.scrollIntoViewIfNeeded();
  return stepsLocator.evaluate((steps) => {
    const p = steps.closest("p")!;
    const indent = p.getBoundingClientRect().left + parseFloat(getComputedStyle(p).paddingLeft);
    const items = Array.from(steps.children).map((step) => {
      const button = step.querySelector("button")!;
      // The first step has no "·", only an empty box in its place. A "·" the
      // line cuts off is not hit at its centre either: the clip hides it.
      const sep = step.querySelector(".agent-node__step-sep");
      const b = button.getBoundingClientRect();
      const s = sep?.getBoundingClientRect();
      const hit = s
        ? document.elementFromPoint((s.left + s.right) / 2, (s.top + s.bottom) / 2)
        : null;
      return {
        label: button.textContent ?? "",
        top: Math.round(b.top),
        textLeft: b.left + parseFloat(getComputedStyle(button).paddingLeft),
        sepShows: !!sep && !!hit && sep.contains(hit),
      };
    });
    const tops = [...new Set(items.map((i) => i.top))].sort((a, b) => a - b);
    const byLine = tops.map((top) => items.filter((i) => i.top === top));
    return {
      lines: byLine.map((line) => line.map((i) => i.label)),
      leadingSepShows: byLine.map((line) => line[0].sepShows),
      innerSepsShow: byLine.every((line) => line.slice(1).every((i) => i.sepShows)),
      textFromIndent: byLine.map((line) => Math.round(line[0].textLeft - indent)),
    };
  });
}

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
  theme: string,
  errors: Record<string, string> = ERRORS,
  expanded: string[] = [],
  rejects?: Record<string, string>,
  labAgent?: Record<string, unknown>
): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(
    ({ agentErrors, agentErrorsExpanded, rejects, labAgent }) => {
      window.__VISUAL_SCENARIO__ = {
        populated: true,
        agentErrors,
        agentErrorsExpanded,
        ...(rejects ? { rejects } : {}),
        // The lab agent's own fields win over the agent errors (#10134).
        ...(labAgent ? { labAgent } : {}),
      };
    },
    { agentErrors: errors, agentErrorsExpanded: expanded, rejects, labAgent }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate((t) => {
    const store = window.__visual.store.getState() as unknown as {
      sidebarView: string;
      setSidebarView(view: string): void;
    };
    if (store.sidebarView !== "connections") store.setSidebarView("connections");
    window.__visual.applyTheme(t);
  }, theme);
  await page.locator(id("agent-reason-agent-down")).waitFor();
  await settle(page);
}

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

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of THEMES) {
    test.describe(`agent failures at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shot(page: Page, state: State, root: string): Promise<void> {
        await settle(page);
        await page.screenshot({ path: join(DIR, `${state}--${size}--${theme}.png`) });
        const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
        expect.soft(issues, state).toEqual([]);
      }

      test("rows", async ({ page }) => {
        await boot(page, theme);
        await expect(page.locator(id("agent-reason-agent-edge"))).toContainText(
          "Timed out connecting to agent-edge.example.com."
        );
        // One name for the agent's settings (#8517): the step says what the editor says.
        await expect(page.locator(id("agent-reason-step-edit-agent-edge"))).toHaveText(
          "Edit remote agent"
        );
        // This computer's key agent, not the termiHub agent on the host (#9467).
        await expect(page.locator(id("agent-reason-agent-down"))).toContainText(
          "Your SSH key agent isn't running or has no keys on this computer."
        );
        await expect(page.locator(id("agent-reason-step-copy-command-agent-down"))).toHaveText(
          "Copy ssh-agent command"
        );
        // A timeout is what trying again usually fixes: Reconnect leads (#9167),
        // the rule a service row's Retry follows. Edit and Ping follow it.
        const edge = await stepLayout(page, "agent-reason-steps-agent-edge");
        expect(edge.lines.flat()).toEqual([
          "Reconnect",
          "Edit remote agent",
          "Ping host",
          "Show error",
        ]);
        // Starting the SSH agent fixes it: no Reconnect; Set up SSH agent leads.
        const down = await stepLayout(page, "agent-reason-steps-agent-down");
        expect(down.lines.flat()).toEqual([
          "Set up SSH agent",
          "Copy ssh-agent command",
          "Edit remote agent",
          "Show error",
        ]);
        // At 800x600 the four steps wrap: Reconnect stays first on the first line.
        expect(edge.lines[0][0]).toBe("Reconnect");
        // However they wrap, no line starts with a "·", and each line's text
        // starts at the reason's indent (#9019, #9167).
        for (const layout of [edge, down]) {
          expect(
            layout.leadingSepShows.every((shows) => !shows),
            JSON.stringify(layout)
          ).toBe(true);
          expect(layout.innerSepsShow, JSON.stringify(layout)).toBe(true);
          for (const from of layout.textFromIndent) expect(Math.abs(from)).toBeLessThanOrEqual(1);
        }
        await shot(page, "rows", id("sidebar"));
      });

      test("failed-menu", async ({ page }) => {
        await boot(page, theme);
        const header = page.locator(id("agent-header-agent-edge"));
        await header.hover();
        const action = page.locator(id("agent-reconnect-agent-edge"));
        await expect(action).toHaveAttribute("aria-label", "Reconnect");
        const glyph = (el: Element) =>
          [...(el.querySelector("svg")?.classList ?? [])].find(
            (c) => c.startsWith("lucide-") && c !== "lucide-icon"
          ) ?? "";
        const actionGlyph = await action.evaluate(glyph);
        expect(actionGlyph).toBe("lucide-refresh-cw");
        await header.click({ button: "right" });
        // One action, one name, one glyph (#8257): the menu leads with the row's action.
        const first = page.locator('[role="menu"] [role="menuitem"]').first();
        await expect(first).toHaveAttribute("data-testid", "context-agent-connect");
        await expect(first).toHaveText("Reconnect");
        expect(await first.evaluate(glyph)).toBe(actionGlyph);
        // Connect is the triangle a connection row draws (#8266): never the plug.
        await expect(page.locator('[role="menu"] svg.lucide-plug')).toHaveCount(0);
        // One key, one meaning (#8468): Rename carries F2, as on every row; Edit… none.
        await expect(page.locator(`${id("context-agent-edit")} .ui-menu__shortcut`)).toHaveCount(0);
        await expect(page.locator(`${id("context-agent-rename")} .ui-menu__shortcut`)).toHaveText(
          "F2"
        );
        await shot(page, "failed-menu", '[role="menu"]');
        // F2 on the row renames it in place, as on a connection row (#8468).
        await page.keyboard.press("Escape");
        await page.locator(id("agent-row-agent-edge")).focus();
        await page.keyboard.press("F2");
        await expect(page.locator(id("inline-rename-input"))).toHaveValue(/.+/);
        await expect(page.locator(id("connection-editor-name-input"))).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(page.locator(id("agent-row-agent-edge"))).toBeFocused();
      });

      test("editor-offline", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("agent-reason-step-edit-agent-edge")).click();
        // The step opens the agent's editor in a tab named after the agent (#8517).
        // The editor loads on first use: a cold page may take a moment.
        await expect(page.locator(id("connection-editor-title"))).toHaveText("Edit remote agent", {
          timeout: 15_000,
        });
        const titles = await page.evaluate(() =>
          Object.values(
            (
              window.__visual.store.getState() as unknown as {
                tabContent: Record<string, { title: string }>;
              }
            ).tabContent
          ).map((t) => t.title)
        );
        expect(titles).toContain("Edit: Edge gateway in the Frankfurt datacenter rack");
        expect(titles).not.toContain("New connection");
        await page.locator(id("settings-nav-agent")).click();
        // The agent's real state (#8518): offline, the shared warning with Connect agent.
        await expect(page.locator(id("agent-settings-shell-offline-status"))).toHaveText(
          "Edge gateway in the Frankfurt datacenter rack is offline."
        );
        await expect(page.locator(id("agent-settings-shell-connect"))).toHaveText("Connect agent");
        await expect(
          page.locator(`${id("agent-settings-shell-offline")} [data-icon="warning"]`)
        ).toHaveCount(1);
        await expect(page.locator(id("connection-editor-tabpanel"))).not.toContainText("⚠");
        await shot(page, "editor-offline", ".connection-editor");
      });

      test("agent-not-ready", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("agent-reason-step-details-agent-down")).click();
        await expect(page.locator(id("connection-error-title"))).toHaveText("SSH agent not ready");
        await expect(page.locator(id("connection-error-message"))).toContainText(
          "on this computer"
        );
        await expect(page.locator(id("connection-error-ssh-agent-setup"))).toHaveText(
          "Set up SSH agent"
        );
        await expect(page.locator(id("connection-error-copy-command"))).toBeVisible();
        await expect(page.locator(id("connection-error-edit"))).toBeVisible();
        await shot(page, "agent-not-ready", '[role="dialog"]');
      });

      test("sign-in-rejected", async ({ page }) => {
        await boot(page, theme, SIGN_IN_REJECTED_ERRORS);
        await parkPointer(page);
        await expect(page.locator(id("agent-reason-agent-edge"))).toContainText(
          "Sign-in rejected: agent-edge.example.com. The server rejected the sign-in. Check the user name and password."
        );
        // A password typed wrong is typed again first (#10131): no Reconnect.
        const edge = await stepLayout(page, "agent-reason-steps-agent-edge");
        expect(edge.lines.flat()).toEqual(["Sign in again…", "Edit remote agent", "Show error"]);
        expect(
          edge.leadingSepShows.every((shows) => !shows),
          JSON.stringify(edge)
        ).toBe(true);
        expect(edge.innerSepsShow, JSON.stringify(edge)).toBe(true);
        for (const from of edge.textFromIndent) expect(Math.abs(from)).toBeLessThanOrEqual(1);
        await shot(page, "sign-in-rejected", id("sidebar"));
        await page.locator(id("agent-reason-step-details-agent-edge")).click();
        await expect(page.locator(id("connection-error-title"))).toHaveText("Sign-in rejected");
        await expect(page.locator(id("connection-error-sign-in-again"))).toHaveText(
          "Sign in again…"
        );
        await expect(page.locator(id("connection-error-sign-in-again"))).toBeFocused();
        await expect(page.locator(id("connection-error-edit"))).toBeVisible();
        await parkPointer(page);
        await shot(page, "sign-in-rejected-error", '[role="dialog"]');
      });

      // #10133: the user started it from the row, so the row says it, once.
      // The shot's own guard fails on any failure toast.
      test("connect-failed-row", async ({ page }) => {
        await boot(page, theme, ERRORS, [], { connect_agent: CONNECT_TIMEOUT });
        await connectEdge(page);
        await expect(page.locator(id("agent-reason-agent-edge"))).toContainText(
          "Timed out connecting to agent-edge.example.com."
        );
        await page.waitForTimeout(300);
        await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);
        await parkPointer(page);
        await shot(page, "connect-failed-row", id("sidebar"));
      });

      test.describe("the row out of sight", () => {
        test.use({ failureToastInShots: true });

        test("connect-failed-hidden", async ({ page }) => {
          await boot(page, theme, ERRORS, [], { connect_agent: CONNECT_TIMEOUT });
          await connectEdge(page, { hideSidebar: true });
          const toast = page.locator('[data-sonner-toast][data-type="error"]');
          await expect(toast).toHaveCount(1);
          await expect(toast).toContainText("Edge gateway in the Frankfurt datacenter rack");
          await expect(toast).toContainText("Timed out connecting to agent-edge.example.com.");
          await expect(page.locator(id("agent-connect-retry-agent-edge"))).toHaveText("Retry");
          await expect(page.locator(id("agent-connect-show-agent-edge"))).toHaveText("Show agent");
          await parkPointer(page);
          await shot(page, "connect-failed-hidden", "[data-sonner-toaster]");
          // Show agent brings the row back, where its reason line and steps are.
          await page.locator(id("agent-connect-show-agent-edge")).click();
          await expect(page.locator(id("agent-reason-agent-edge"))).toBeVisible();
        });
      });

      // #10134: the strip a root service of an earlier setup leaves under its row.
      test("legacy-service", async ({ page }) => {
        await boot(page, theme, ERRORS, [], undefined, { legacyServiceCommand: LEGACY_COMMAND });
        const strip = page.locator(id("agent-legacy-service-agent-lab"));
        await expect(strip).toContainText("A root service from an earlier setup is still running");
        await expect(page.locator(id("agent-legacy-service-copy-agent-lab"))).toHaveText(
          "Copy command"
        );
        await expect(page.locator(id("agent-legacy-service-setup-agent-lab"))).toHaveText(
          "Set up agent…"
        );
        await parkPointer(page);
        await shot(page, "legacy-service", id("sidebar"));
        await strip.locator("summary").click();
        await expect(strip.locator("code")).toHaveText(LEGACY_COMMAND);
        // #10172: opened, the strip stays compact: Copy command is whole in the
        // pane at 800x600 without scrolling it.
        await expect(page.locator(id("agent-legacy-service-copy-agent-lab"))).toBeInViewport({
          ratio: 1,
        });
        await parkPointer(page);
        await shot(page, "legacy-service-command", id("sidebar"));
      });

      test("not-installed", async ({ page }) => {
        await boot(page, theme, NOT_INSTALLED_ERRORS, ["agent-edge"]);
        await expect(page.locator(id("agent-node-agent-edge"))).toHaveClass(
          /connection-list__group--expanded/
        );
        const reason = page.locator(id("agent-reason-agent-edge"));
        await expect(reason).toContainText("not installed on agent-edge.example.com");
        await expect(page.locator(id("agent-reason-step-setup-agent-edge"))).toHaveText(
          "Set up agent"
        );
        // Said once (#7262): no second "not installed … yet" line, one Set up agent.
        await expect(page.locator(id("agent-empty-agent-edge"))).toHaveCount(0);
        await expect(page.locator(id("agent-empty-setup-agent-edge"))).toHaveCount(0);
        await expect(page.locator(id("agent-setup-agent-edge"))).toHaveCount(0);
        await expect(page.locator(id("agent-node-agent-edge"))).toContainText("not installed", {
          ignoreCase: true,
        });
        await shot(page, "not-installed", id("sidebar"));
      });
    });
  }
}

test.describe("a row's tooltip and its menu (#8523)", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("right-clicking a row's name closes its tooltip, and it stays closed under the menu", async ({
    page,
  }) => {
    await boot(page, "light");
    const header = page.locator(id("agent-header-agent-edge"));
    const name = header.locator(".connection-tree__label-tip");
    const tooltip = page.locator(".ui-tooltip__content");
    // The pointer rests on the name: its tooltip (name · state · address) opens.
    await name.hover();
    await expect(tooltip).toBeVisible();
    // Right-click where the pointer is: the menu opens and the tooltip goes.
    await name.click({ button: "right" });
    await expect(page.locator('[role="menu"]')).toBeVisible();
    await expect(tooltip).toHaveCount(0);
    // The pointer resting and moving on the name does not bring it back.
    const box = (await name.boundingBox())!;
    await page.mouse.move(box.x + 4, box.y + box.height / 2);
    await page.waitForTimeout(800);
    await expect(tooltip).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator('[role="menu"]')).toHaveCount(0);
  });

  test("Shift+F10 on a row whose tooltip shows closes the tooltip under the menu", async ({
    page,
  }) => {
    await boot(page, "light");
    const header = page.locator(id("agent-header-agent-edge"));
    const tooltip = page.locator(".ui-tooltip__content");
    // The pointer rests on the name while the keyboard opens the row's menu:
    // no pointer press closes the tooltip here, the menu opening does.
    await header.locator(".connection-tree__label-tip").hover();
    await expect(tooltip).toBeVisible();
    await page.locator(id("agent-row-agent-edge")).focus();
    await page.keyboard.press("Shift+F10");
    await expect(page.locator('[role="menu"]')).toBeVisible();
    await expect(tooltip).toHaveCount(0);
    await page.waitForTimeout(800);
    await expect(tooltip).toHaveCount(0);
  });
});
