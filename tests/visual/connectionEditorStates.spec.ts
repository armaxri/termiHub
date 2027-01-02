/**
 * #9107: connection-editor states the usability review could only read from
 * code, beside the per-type pages of `connectionEditorTypes.spec.ts`:
 *
 * - the local-shell editor, its Shell picker list and a custom shell's path (#9582),
 *   and an empty Shell that means the default shell (#9654);
 * - the unsaved-changes dialog over the editor, saveable and blocked;
 * - serial with no ports found, a saved port that is not connected, and a
 *   Test that fails because the port is busy or permission is denied;
 * - the lower half of the long Telnet (Login) and RDP/VNC (Display) pages;
 * - the RDP/VNC Resolution list open, each option with its one-line summary,
 *   and RDP's Dynamic-with-Fit-to-tab note with its Switch (#9448);
 * - a new remote agent after a passing Test: the shared footer with Test,
 *   Save and a primary Save and connect (#9358).
 *
 * Each at the default and the minimum window, in dark and light, audited for
 * layout. Run `pnpm exec playwright test -c tests/visual/playwright.config.ts
 * connectionEditorStates --workers=1`. The shots land in
 * `test-results/screens/editor-states/`, named `<state>--<window>--<theme>.png`,
 * with `index.json` beside them.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "./visualTest";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  store,
} from "./captureKit";
import { TEST_SERIAL_PORTS } from "./harness/editorTypeIds";
import type { VisualScenario } from "./harness/mockBackend";

/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const EDITOR = '.connection-editor:not([style*="display: none"])';
const DIALOG = id("unsaved-changes-dialog");

interface TypeInfo {
  typeId: string;
  schema: { groups: { fields: { key: string; default?: unknown }[] }[] };
}

const TYPES: TypeInfo[] = JSON.parse(
  readFileSync(join(import.meta.dirname, "harness", "builtinConnectionTypes.json"), "utf8")
);

/** A type's schema defaults, as the editor stores them in a connection it creates. */
function schemaDefaults(type: string): Record<string, unknown> {
  const fields = TYPES.find((t) => t.typeId === type)?.schema.groups.flatMap((g) => g.fields);
  return Object.fromEntries(
    (fields ?? []).filter((f) => f.default !== undefined).map((f) => [f.key, f.default])
  );
}

/** A saved connection in the wire shape, holding every schema default. */
const row = <C extends Record<string, unknown>>(name: string, type: string, config: C) => ({
  id: `Work/${name}`,
  name,
  folderId: "Work",
  config: { type, config: { ...schemaDefaults(type), ...config } },
});

const SERIAL_FRAMING = {
  baudRate: "115200",
  dataBits: "8",
  stopBits: "1",
  parity: "none",
  flowControl: "none",
};

const ROWS = {
  local: row("Project shell", "local", {
    shell: "bash",
    startingDirectory: "~/src/shop",
    initialCommand: "nvm use",
  }),
  localCustom: row("Xonsh", "local", {
    shell: "custom",
    customShellPath: "/opt/homebrew/bin/xonsh",
  }),
  telnet: row("Core switch", "telnet", {
    host: "switch-core.lab.example",
    port: 23,
    authMethod: "password",
    username: "admin",
  }),
  rdp: row("Build desktop", "rdp", {
    host: "build-win.example.com",
    port: 3389,
    username: "builder",
    domain: "CORP",
  }),
  vnc: row("Lab screen", "vnc", { host: "lab-screen.example.com", port: 5900 }),
  /** Saved on a port that is no longer plugged in. */
  serialUnplugged: row("Old bench board", "serial", { port: "/dev/ttyUSB7", ...SERIAL_FRAMING }),
  serialBusy: row("Shared console", "serial", { port: TEST_SERIAL_PORTS.busy, ...SERIAL_FRAMING }),
  serialDenied: row("Router console", "serial", {
    port: TEST_SERIAL_PORTS.denied,
    ...SERIAL_FRAMING,
  }),
} as const;

/** The ports the machine lists: the busy and the denied one are among them. */
const PORT_INFOS = [
  { path: "/dev/ttyACM0", description: "Arduino Uno", vendorId: "2341", productId: "0043" },
  {
    path: TEST_SERIAL_PORTS.busy,
    description: "CH340 serial converter",
    vendorId: "1a86",
    productId: "7523",
  },
  { path: TEST_SERIAL_PORTS.denied, description: "Onboard UART" },
];

/** Each long page's state: the connection, and the group whose end the shot shows. */
const LOWER_HALF = {
  "telnet-lower": { row: ROWS.telnet, group: "authentication" },
  "rdp-lower": { row: ROWS.rdp, group: "display" },
  "vnc-lower": { row: ROWS.vnc, group: "display" },
} as const;

type LowerState = keyof typeof LOWER_HALF;

/** The Display pages whose Resolution list is shot open (#9448). */
const RESOLUTION_OPEN = {
  "rdp-resolution-open": ROWS.rdp,
  "vnc-resolution-open": ROWS.vnc,
} as const;

type ResolutionState = keyof typeof RESOLUTION_OPEN;

type State =
  | "local"
  | "local-shell-list"
  | "local-custom-shell"
  | "local-default-shell"
  | "unsaved-saveable"
  | "unsaved-blocked"
  | "serial-no-ports"
  | "serial-not-connected"
  | "serial-test-busy"
  | "serial-test-denied"
  | "remote-agent-tested"
  | LowerState
  | ResolutionState;

const STATES: Record<State, string> = {
  local: "Edit a local shell connection: which shell, where it starts and what it runs first.",
  "local-shell-list":
    "Pick a local connection's shell: which shells this computer has, which is the default and what each runs.",
  "local-custom-shell":
    "Edit a local connection that runs a shell the list lacks: the program's path, typed into the same field.",
  "local-default-shell":
    "Leave a local connection's Shell empty: which shell will it open, and can I still save?",
  "unsaved-saveable":
    "Close a connection editor with a changed host: can I save, discard or keep editing?",
  "unsaved-blocked":
    "Close a connection editor whose host I cleared: why can't I save, and how do I fix it?",
  "serial-no-ports":
    "Create a serial connection with no device plugged in: what do I do to get a port?",
  "serial-not-connected":
    "Edit a serial connection whose device is unplugged: is the saved port still shown?",
  "serial-test-busy": "Test a serial port another program holds open: what went wrong?",
  "serial-test-denied": "Test a serial port I may not open: what went wrong and how do I fix it?",
  "remote-agent-tested":
    "Add a remote agent and test its SSH sign-in before saving: did it work, and how do I save and connect it?",
  "telnet-lower":
    "Scroll down a Telnet connection to the end of Authentication: the prompts and the login timeout.",
  "rdp-lower": "Scroll down an RDP connection to the end of its Display settings.",
  "vnc-lower": "Scroll down a VNC connection to the end of its Display settings.",
  "rdp-resolution-open":
    "Pick an RDP connection's Resolution: what does each option do, and why does Dynamic not resize?",
  "vnc-resolution-open": "Pick a VNC connection's Resolution: what does each option do?",
};

const CAPTURES = new CaptureSet("editor-states", STATES);

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  extraConnections: Object.values(ROWS),
  answers: {
    list_serial_ports: PORT_INFOS.map((p) => p.path),
    list_serial_port_infos: PORT_INFOS,
  },
};

/** The same machine with no serial device plugged in. */
const NO_PORTS_SCENARIO: VisualScenario = {
  ...SCENARIO,
  answers: { list_serial_ports: [], list_serial_port_infos: [] },
};

test.beforeAll(() => CAPTURES.writeIndex());

/** Open a seeded connection's editor and wait until its form has rendered. */
async function openEditor(page: Page, connectionId: string): Promise<void> {
  await store(page, "openConnectionEditorTab", connectionId);
  await page.locator(`${EDITOR} form, ${EDITOR} [role=tabpanel]`).first().waitFor();
  await expect(page.locator(`${EDITOR} ${id("connection-editor-test")}`)).toBeVisible();
}

/** Blur the focused field and scroll `testId` to the top of the editor. */
async function scrollToField(page: Page, testId: string): Promise<void> {
  await page.locator(`${EDITOR} ${id(testId)}`).evaluate((el) => {
    (document.activeElement as HTMLElement | null)?.blur();
    el.scrollIntoView({ block: "start" });
  });
}

/**
 * Scroll `field` to the bottom edge of the editor's form and return how far the
 * form scrolled, so a caller can tell the page is taller than the window.
 */
async function scrollToBottomOf(field: Locator): Promise<number> {
  return field.evaluate((el) => {
    (document.activeElement as HTMLElement | null)?.blur();
    el.scrollIntoView({ block: "end" });
    let scroller = el.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement;
    }
    return scroller?.scrollTop ?? 0;
  });
}

/** The keys of a schema group's fields, in form order. */
function groupKeys(type: string, group: string): string[] {
  const info = TYPES.find((t) => t.typeId === type) as
    | { schema: { groups: { key: string; fields: { key: string }[] }[] } }
    | undefined;
  return info?.schema.groups.find((g) => g.key === group)?.fields.map((f) => f.key) ?? [];
}

/** Change the open editor's host and press its Cancel. */
async function cancelWithHost(page: Page, host: string): Promise<void> {
  await openEditor(page, ROWS.telnet.id);
  await page.locator(`${EDITOR} ${id("field-host")}`).fill(host);
  await page.locator(`${EDITOR} ${id("connection-editor-cancel")}`).click();
  await expect(page.locator(DIALOG)).toBeVisible();
}

/** Run the open serial editor's Test and expect it to fail beside the button. */
async function runFailingSerialTest(page: Page): Promise<void> {
  await page.locator(`${EDITOR} ${id("connection-editor-test")}`).click();
  await expect(page.locator(`${EDITOR} ${id("connection-editor-test")}`)).toHaveAttribute(
    "data-test-outcome",
    "failed"
  );
  const result = page.locator(`${EDITOR} ${id("connection-editor-test-result")}`);
  await expect(result).toBeVisible();
  await expect(result).toHaveAttribute("data-kind", "error");
  // The heading does not name the port yet (#9118), so its words are not
  // asserted here. The failure shows in the editor, not in a toast (#6645).
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
}

/** Open the failed Test's Details: the backend's words name the port. */
async function expectDetailsNamePort(page: Page, port: string): Promise<void> {
  const details = page.locator(`${EDITOR} ${id("connection-editor-test-details")}`);
  await details.locator("summary, button").first().click();
  await expect(page.locator(`${EDITOR} ${id("connection-editor-test-raw")}`)).toContainText(port);
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`connection editor states at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("local shell", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openEditor(page, ROWS.local.id);
        const editor = page.locator(EDITOR);
        // The Shell is the detected-target picker (#9582): the picked shell,
        // the program it runs and how many shells were found. The field names
        // the shell as the list does (#9654).
        await expect(editor.locator(id("field-shell"))).toHaveValue("Bash");
        await expect(editor.locator(id("field-shell-note"))).toHaveText("Runs /bin/bash");
        await expect(editor.locator(id("field-shell-status"))).toHaveText("3 shells found");
        await expect(editor.locator(id("field-startingDirectory"))).toHaveValue("~/src/shop");
        await expect(editor.locator(id("field-initialCommand"))).toHaveValue("nvm use");
        // No separate shell program path field any more.
        await expect(editor.locator(id("dynamic-field-customShellPath"))).toHaveCount(0);
        await scrollToField(page, "dynamic-field-shell");
        await expect(editor.locator(id("dynamic-field-shell"))).toBeInViewport();
        await restPointer(page);
        await CAPTURES.shoot(page, "local", win, theme, EDITOR);

        // Its list: the detected shells, the default marked, each binary muted.
        await editor.locator(id("field-shell-toggle")).click();
        const list = page.locator(id("field-shell-listbox"));
        await expect(list.getByRole("option")).toHaveCount(3);
        await expect(page.locator(id("field-shell-chip-zsh"))).toHaveText("default");
        await expect(list).not.toContainText("Custom");
        await CAPTURES.shoot(page, "local-shell-list", win, theme, EDITOR);
      });

      test("local shell: a custom shell's path", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openEditor(page, ROWS.localCustom.id);
        const editor = page.locator(EDITOR);
        // A saved Custom... shell opens with its path in the Shell picker (#9582).
        await expect(editor.locator(id("field-shell"))).toHaveValue("/opt/homebrew/bin/xonsh");
        await expect(editor.locator(id("dynamic-field-customShellPath"))).toHaveCount(0);
        await expect(editor.locator(id("field-shell-error"))).toHaveCount(0);
        await scrollToField(page, "dynamic-field-shell");
        await restPointer(page);
        await CAPTURES.shoot(page, "local-custom-shell", win, theme, EDITOR);
      });

      test("local shell: an empty Shell means the default", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openEditor(page, ROWS.local.id);
        const editor = page.locator(EDITOR);
        // Empty means the marked default, as in Docker (#9654): the
        // placeholder names it, no "required" error, Save stays available.
        await editor.locator(id("field-shell")).fill("");
        await expect(editor.locator(id("field-shell"))).toHaveValue("");
        await expect(editor.locator(id("field-shell"))).toHaveAttribute(
          "placeholder",
          "Default (Zsh)"
        );
        await expect(editor.locator(id("field-shell-error"))).toHaveCount(0);
        await expect(editor.locator(id("connection-editor-save"))).not.toHaveAttribute(
          "aria-disabled",
          "true"
        );
        await scrollToField(page, "dynamic-field-shell");
        await restPointer(page);
        await expect(editor.locator(id("field-shell"))).toHaveValue("");
        await CAPTURES.shoot(page, "local-default-shell", win, theme, EDITOR);
      });

      test("unsaved changes: saveable", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await cancelWithHost(page, "switch-core-2.lab.example");
        const dialog = page.locator(DIALOG);
        await expect(dialog.locator(id("unsaved-changes-message"))).toContainText(ROWS.telnet.name);
        await expect(dialog.locator(id("unsaved-changes-cancel"))).toBeVisible();
        await expect(dialog.locator(id("unsaved-changes-just-close"))).toBeVisible();
        const save = dialog.locator(id("unsaved-changes-save-and-close"));
        await expect(save).toBeVisible();
        await expect(save).not.toHaveAttribute("aria-disabled", "true");
        await expect(dialog.locator(id("unsaved-changes-save-blocked"))).toHaveCount(0);
        await restPointer(page);
        await CAPTURES.shoot(page, "unsaved-saveable", win, theme, DIALOG);
        // Keep editing returns to the editor with the change still there.
        await dialog.locator(id("unsaved-changes-cancel")).click();
        await expect(dialog).toHaveCount(0);
        await expect(page.locator(`${EDITOR} ${id("field-host")}`)).toHaveValue(
          "switch-core-2.lab.example"
        );
      });

      test("unsaved changes: blocked", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await cancelWithHost(page, "");
        const dialog = page.locator(DIALOG);
        const save = dialog.locator(id("unsaved-changes-save-and-close"));
        await expect(save).toHaveAttribute("aria-disabled", "true");
        const blocked = dialog.locator(id("unsaved-changes-save-blocked"));
        await expect(blocked).toBeVisible();
        // The blocking line is what describes the unavailable Save and close.
        const blockedId = await blocked.getAttribute("id");
        expect(blockedId).toBeTruthy();
        await expect(save).toHaveAttribute("aria-describedby", blockedId!);
        const hostLink = dialog.locator(id("unsaved-changes-still-needed-host"));
        await expect(hostLink).toBeVisible();
        await restPointer(page);
        await CAPTURES.shoot(page, "unsaved-blocked", win, theme, DIALOG);
        // The link closes the dialog and goes to the field.
        await hostLink.click();
        await expect(dialog).toHaveCount(0);
        await expect(page.locator(`${EDITOR} ${id("field-host")}`)).toBeFocused();
      });

      test("serial: no ports found", async ({ page }) => {
        await boot(page, NO_PORTS_SCENARIO, theme);
        await store(page, "openConnectionEditorTab", "new");
        const editor = page.locator(EDITOR);
        await editor.locator(id("connection-editor-type-select")).click();
        await page.getByRole("option", { name: /^Serial/ }).click();
        const port = editor.locator(id("field-port"));
        await port.waitFor();
        await expect(port).toHaveValue("");
        const count = editor.locator(id("field-port-status"));
        await expect(count).toBeVisible();
        await expect(count).not.toContainText(/\d/);
        await expect(editor.locator(id("field-port-note"))).toHaveCount(0);
        await expect(editor.locator(id("field-port-unlisted"))).toHaveCount(0);
        await scrollToField(page, "dynamic-field-port");
        await expect(count).toBeInViewport();
        await restPointer(page);
        await CAPTURES.shoot(page, "serial-no-ports", win, theme, EDITOR);
      });

      test("serial: saved port not connected", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openEditor(page, ROWS.serialUnplugged.id);
        const editor = page.locator(EDITOR);
        // A rescan never changes the selection: the unplugged port stays.
        await expect(editor.locator(id("field-port"))).toHaveValue("/dev/ttyUSB7");
        const disconnected = editor.locator(id("field-port-unlisted"));
        await expect(disconnected).toBeVisible();
        await expect(disconnected).toContainText("/dev/ttyUSB7");
        await expect(editor.locator(id("field-port-note"))).toHaveCount(0);
        await expect(editor.locator(id("field-port-status"))).toContainText(
          String(PORT_INFOS.length)
        );
        await scrollToField(page, "dynamic-field-port");
        await expect(disconnected).toBeInViewport();
        await restPointer(page);
        await CAPTURES.shoot(page, "serial-not-connected", win, theme, EDITOR);
      });

      test("serial: Test fails, port busy", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openEditor(page, ROWS.serialBusy.id);
        await expect(page.locator(`${EDITOR} ${id("field-port-note")}`)).toHaveText(
          "CH340 serial converter"
        );
        await runFailingSerialTest(page);
        await restPointer(page);
        await CAPTURES.shoot(page, "serial-test-busy", win, theme, EDITOR);
        await expectDetailsNamePort(page, TEST_SERIAL_PORTS.busy);
      });

      test("serial: Test fails, permission denied", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openEditor(page, ROWS.serialDenied.id);
        await runFailingSerialTest(page);
        await restPointer(page);
        await CAPTURES.shoot(page, "serial-test-denied", win, theme, EDITOR);
        await expectDetailsNamePort(page, TEST_SERIAL_PORTS.denied);
      });

      test("new remote agent: Test passed", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await store(page, "openConnectionEditorTab", "new-remote-agent");
        const editor = page.locator(EDITOR);
        await editor.locator(id("field-host")).waitFor();
        await editor.locator(id("connection-editor-name-input")).fill("Build agent");
        await editor.locator(id("field-host")).fill("build.example.com");
        await editor.locator(id("field-username")).fill("builder");
        // A new agent signs in with an SSH key, as a new SSH connection does (#10055).
        const testButton = editor.locator(id("connection-editor-test"));
        await testButton.click();
        await expect(testButton).toHaveAttribute("data-test-outcome", "success");
        const result = editor.locator(id("connection-editor-test-result"));
        await expect(result).toContainText(
          "Signed in as builder on build.example.com:22. The agent is checked when you connect."
        );
        // The shared footer: Save and connect is the one primary, on the right.
        const actions = editor.locator(id("connection-editor-actions"));
        await expect(actions.locator("button.ui-btn--primary")).toHaveCount(1);
        await expect(actions.locator(id("connection-editor-save-connect"))).toHaveClass(
          /ui-btn--primary/
        );
        await expect(actions.locator(id("connection-editor-save"))).toBeVisible();
        await expect(actions).toBeInViewport();
        await restPointer(page);
        await CAPTURES.shoot(page, "remote-agent-tested", win, theme, EDITOR);
      });

      test("the lower half of the long pages", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        for (const state of Object.keys(LOWER_HALF) as LowerState[]) {
          const { row: saved, group } = LOWER_HALF[state];
          await openEditor(page, saved.id);
          const editor = page.locator(EDITOR);
          const groupBox = editor.locator(id(`form-group-${group}`));
          await expect(groupBox).toBeVisible();
          // The group's last field the form shows, scrolled to the form's bottom.
          const last = editor
            .locator(
              groupKeys(saved.config.type, group)
                .map((key) => id(`dynamic-field-${key}`))
                .join(", ")
            )
            .last();
          const scrolled = await scrollToBottomOf(last);
          expect(scrolled, `${state}: the page is taller than the window`).toBeGreaterThan(0);
          await expect(last).toBeInViewport();
          await expect(editor.locator(id("connection-editor-actions"))).toBeInViewport();
          await restPointer(page);
          await CAPTURES.shoot(page, state, win, theme, EDITOR);
        }
      });

      // #9448: Resolution explains each option in the list, like SSH Method.
      test("the Resolution list on the Display pages", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        for (const state of Object.keys(RESOLUTION_OPEN) as ResolutionState[]) {
          const saved = RESOLUTION_OPEN[state];
          await openEditor(page, saved.id);
          const editor = page.locator(EDITOR);
          // A new RDP connection is Dynamic with Fit to tab: the note says why
          // it will not resize, and offers the switch.
          const note = editor.locator(id("field-resolutionMode-scale-note"));
          if (state === "rdp-resolution-open") {
            await expect(note).toContainText("Resizes only with Scale mode");
            await expect(editor.locator(id("field-resolutionMode-scale-switch"))).toBeVisible();
          } else {
            await expect(note).toHaveCount(0);
          }
          await editor
            .locator(id("dynamic-field-resolutionMode"))
            .evaluate((el) => el.scrollIntoView({ block: "start" }));
          await editor.locator(id("field-resolutionMode")).click();
          const list = page.locator(".ui-select__content");
          await list.waitFor();
          await expect(list.getByRole("option", { name: /Dynamic \(follow tab\)/ })).toBeVisible();
          await expect(list.getByRole("option", { name: /Fixed size/ })).toBeVisible();
          await restPointer(page);
          await CAPTURES.shoot(page, state, win, theme, EDITOR);
          await page.keyboard.press("Escape");
          await expect(list).toBeHidden();
        }
      });
    });
  }
}
