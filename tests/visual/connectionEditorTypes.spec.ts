/**
 * #6648: the connection editor's Connection page for every built-in type that
 * had no capture (Serial, Telnet, Docker in its three container modes, WSL,
 * FTP, VNC and RDP), rendered from the real backend schemas
 * (harness/builtinConnectionTypes.json), plus the footer's Test states:
 * reached, refused and canceled. Each at the default and the minimum window,
 * in dark and light, audited for layout.
 *
 * #7901: a new SSH connection, the first connection most people make: the
 * editor right after SSH is picked (every field still blank, the "Still
 * needed" line in the footer) and its Authentication method list opened.
 *
 * #8890: SSH agent picked as the method: "Set up SSH agent" right under it,
 * then the route (Jump host, SSH tunnels), Advanced, Proxy and Details last.
 *
 * #9446: a Type change keeps what was typed: host and user typed for SSH, then
 * Telnet picked; and a saved connection's new type names what it drops.
 *
 * #10057: the SSH Test failures a first connection most often meets: a
 * rejected password, a jump host that rejects the sign-in, a host key that was
 * not accepted and a host name that does not resolve.
 *
 * #10271: the Docker and WSL pickers' failure and empty states: the runtime
 * unreachable (Details open), no containers, no Compose services, an agent too
 * old to list containers, and a WSL distribution list that could not be read.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts connectionEditorTypes --workers=1`.
 * The shots land in `test-results/screens/editor-types/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  store,
} from "./captureKit";
import { TEST_HOSTS } from "./harness/editorTypeIds";
import type { VisualScenario } from "./harness/mockBackend";

/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const EDITOR = '.connection-editor:not([style*="display: none"])';

interface TypeInfo {
  typeId: string;
  schema: { groups: { fields: { key: string; default?: unknown }[] }[] };
}

const TYPES: TypeInfo[] = JSON.parse(
  readFileSync(join(import.meta.dirname, "harness", "builtinConnectionTypes.json"), "utf8")
);

/** A type's schema defaults, as the editor stores them in a connection it creates. */
function schemaDefaults(type: string): Record<string, unknown> {
  const info = TYPES.find((t) => t.typeId === type);
  const fields = info?.schema.groups.flatMap((g) => g.fields) ?? [];
  return Object.fromEntries(
    fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default])
  );
}

/**
 * One saved connection per editor state, in the wire shape, holding every
 * schema default like a connection the editor saved.
 */
const row = <C extends Record<string, unknown>>(name: string, type: string, config: C) => ({
  id: `Work/${name}`,
  name,
  folderId: "Work",
  config: { type, config: { ...schemaDefaults(type), ...config } },
});

const ROWS = {
  serial: row("Bench console", "serial", {
    port: "/dev/ttyUSB0",
    baudRate: "115200",
    dataBits: "8",
    stopBits: "1",
    parity: "none",
    flowControl: "none",
  }),
  telnet: row("Core switch", "telnet", {
    host: "switch-core.lab.example",
    port: 23,
    authMethod: "password",
    username: "admin",
  }),
  "docker-new": row("Throwaway Ubuntu", "docker", {
    containerMode: "new",
    image: "ubuntu:24.04",
    shell: "/bin/bash",
    workingDirectory: "/workspace",
    removeOnExit: true,
  }),
  "docker-existing": row("Running web container", "docker", {
    containerMode: "existing",
    existingContainer: "shop-web-1",
    shell: "sh",
  }),
  "docker-compose": row("Compose web service", "docker", {
    containerMode: "compose",
    composeService: "shop/web",
  }),
  wsl: row("Ubuntu on WSL", "wsl", { distribution: "Ubuntu-24.04", startingDirectory: "~/src" }),
  ftp: row("Firmware mirror", "ftp", { host: "ftp.example.com", port: 21, anonymous: true }),
  vnc: row("Lab screen", "vnc", { host: "lab-screen.example.com", port: 5900 }),
  rdp: row("Build desktop", "rdp", {
    host: "build-win.example.com",
    port: 3389,
    username: "builder",
    domain: "CORP",
  }),
} as const;

/** The Test states' connection: no sign-in, so a test needs no password prompt. */
const TEST_ROW = row("Lab console server", "telnet", { host: "console.lab.example", port: 23 });

/** The SSH Test states' connection: SSH agent, so a test needs no password prompt (#10057). */
const SSH_TEST_ROW = row("Build server", "ssh", {
  host: "build.lab.example",
  port: 22,
  username: "ops",
  authMethod: "agent",
});

/** An SSH connection that signs in with a password typed into the form (#10057). */
const SSH_PASSWORD_TEST_ROW = row("Staging web", "ssh", {
  host: TEST_HOSTS.authFailed,
  port: 22,
  username: "deploy",
  authMethod: "password",
  savePassword: false,
});

/** An SSH connection behind two jump hosts, the first of which rejects the sign-in (#10057). */
const SSH_HOPS_TEST_ROW = row("Database via bastions", "ssh", {
  host: "db.internal",
  port: 22,
  username: "ops",
  authMethod: "agent",
  proxyJump: [
    { host: TEST_HOSTS.hopRejects, port: 22, username: "jump", authMethod: "agent" },
    { host: "inner.example.com", port: 2222, username: "jump", authMethod: "agent" },
  ],
});

type TypeState = keyof typeof ROWS;

/**
 * The field each state is scrolled to, so the shot shows the type's own
 * fields (for Docker, the ones its container mode shows) rather than the
 * General block every type shares.
 */
const SCROLL_TO: Record<TypeState, string> = {
  serial: "port",
  telnet: "host",
  "docker-new": "containerMode",
  "docker-existing": "containerMode",
  "docker-compose": "containerMode",
  wsl: "distribution",
  ftp: "host",
  vnc: "host",
  rdp: "host",
};
/**
 * The field a state fills in first, where it is not the first required one.
 * Docker's container lists come from the runtime, so in Existing and Compose
 * mode Runtime is picked before the container (#8757) and is the field the
 * first view must show (#7912). The container picker below it still sits
 * under the fold at 800x600, even in the compact layout (#8765).
 */
const FIRST_FIELD: Partial<Record<TypeState, string>> = {
  "docker-existing": "runtime",
  "docker-compose": "runtime",
};
type TestState =
  | "test-reached"
  | "test-refused"
  | "test-canceled"
  | "test-auth-failed"
  | "test-hop-auth-failed"
  | "test-host-key-rejected"
  | "test-host-not-found";
type WslState = "wsl-no-distributions" | "wsl-distribution-missing" | "wsl-list-unreadable";
type SshState = "ssh-new" | "ssh-auth-open" | "ssh-agent-method";
type DockerState =
  | "docker-stopped-picked"
  | "docker-container-list"
  | "docker-runtime-unreachable"
  | "docker-no-containers"
  | "docker-no-services"
  | "docker-agent-too-old";
type TypeChangeState = "ssh-to-telnet" | "type-drop-note";
type JumpSwitchState = "ssh-jump-host-switch" | "rdp-jump-host-switch" | "vnc-jump-host-switch";

/** A Docker connection to the listed container that is stopped (#8757). */
const STOPPED_DOCKER_ROW = row("Old database", "docker", {
  containerMode: "existing",
  existingContainer: "postgres",
});

const STATES: Record<
  TypeState | TestState | WslState | SshState | DockerState | TypeChangeState | JumpSwitchState,
  string
> = {
  serial: "Edit a serial connection: port, speed and framing.",
  telnet: "Edit a Telnet connection that signs in with a password.",
  "docker-new": "Edit a Docker connection that starts a new container from an image.",
  "docker-existing": "Edit a Docker connection to a container that is already running.",
  "docker-compose": "Edit a Docker connection to a Compose service.",
  "docker-stopped-picked":
    "Edit a Docker connection to a stopped container: what happens when I connect?",
  "docker-container-list":
    "Pick the container from what Docker lists: which ones run, and which project are they in?",
  "docker-runtime-unreachable":
    "Pick a container while Docker is not running: what is wrong, and can I still go on?",
  "docker-no-containers":
    "Pick a container when Docker runs none: is the list broken, and what do I type?",
  "docker-no-services":
    "Pick a Compose service when there is none: what do I type, and in what form?",
  "docker-agent-too-old":
    "Pick a container on an agent too old to list them: why no list, and what now?",
  wsl: "Edit a WSL connection: distribution and starting directory.",
  ftp: "Edit an anonymous FTP connection.",
  vnc: "Edit a VNC connection.",
  rdp: "Edit an RDP connection with a user and domain.",
  "test-reached": "Test a Telnet connection that answers: did it work, and was anything saved?",
  "test-refused": "Test a Telnet connection whose port is closed: what went wrong?",
  "test-canceled": "Cancel a Telnet test that hangs: is it clear the test stopped?",
  "test-auth-failed":
    "Test an SSH connection whose password the server rejects: what do I fix, and where?",
  "test-hop-auth-failed":
    "Test an SSH connection whose first jump host rejects the sign-in: which hop, which field?",
  "test-host-key-rejected":
    "Test an SSH connection after I rejected its unknown host key: what happened, what now?",
  "test-host-not-found":
    "Test an SSH connection whose host name does not resolve: what went wrong?",
  "wsl-no-distributions":
    "Create a WSL connection on a computer with no distribution installed: what to do?",
  "wsl-distribution-missing":
    "Edit a WSL connection whose distribution was removed: is the saved one still visible?",
  "wsl-list-unreadable":
    "Edit a WSL connection when the distributions cannot be listed: why, and can I still go on?",
  "ssh-new": "Make my first SSH connection: what do I fill in?",
  "ssh-auth-open": "Which sign-in method does my server want?",
  "ssh-agent-method":
    "I picked SSH agent: what do I set up, and where do the jump host and tunnels go?",
  "ssh-to-telnet": "I typed host and user for SSH, then picked Telnet: do I have to retype them?",
  "type-drop-note": "I changed a saved Telnet connection to VNC: what will it lose?",
  "ssh-jump-host-switch": "Route an SSH connection through a jump host: how do I turn it on?",
  "rdp-jump-host-switch": "Route an RDP connection through a jump host: how do I turn it on?",
  "vnc-jump-host-switch": "Route a VNC connection through a jump host: how do I turn it on?",
};

const CAPTURES = new CaptureSet("editor-types", STATES);

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  extraConnections: [
    ...Object.values(ROWS),
    TEST_ROW,
    SSH_TEST_ROW,
    SSH_PASSWORD_TEST_ROW,
    SSH_HOPS_TEST_ROW,
  ],
  answers: {
    list_serial_ports: ["/dev/ttyUSB0", "/dev/ttyACM0", "/dev/tty.usbserial-A50285BI"],
    // The Port field lists devices (#6932).
    list_serial_port_infos: [
      { path: "/dev/ttyACM0", description: "Arduino Uno", vendorId: "2341", productId: "0043" },
      {
        path: "/dev/ttyUSB0",
        description: "FT232R USB UART",
        manufacturer: "FTDI",
        vendorId: "0403",
        productId: "6001",
      },
      { path: "/dev/cu.usbserial-A50285BI", description: "CP2102 USB to UART Bridge Controller" },
    ],
    list_docker_containers: [
      {
        id: "4f1c2a9e7b3d",
        name: "shop-web-1",
        image: "shop/web:2026.12",
        state: "running",
        status: "Up 3 hours",
        running: true,
        composeProject: "shop",
        composeService: "web",
      },
      {
        id: "9a8b7c6d5e4f",
        name: "postgres",
        image: "postgres:17",
        state: "exited",
        status: "Exited (0) 2 days ago",
        running: false,
      },
    ],
  },
};

/** The built-in types as `get_connection_types` sends them, WSL offering `distros` (#6991). */
function typesWithWslDistros(distros: string[]): unknown[] {
  const types = JSON.parse(
    readFileSync(join(import.meta.dirname, "harness", "builtinConnectionTypes.json"), "utf8")
  ) as TypeInfo[];
  for (const field of types.find((t) => t.typeId === "wsl")!.schema.groups[0].fields) {
    if (field.key !== "distribution") continue;
    const options = distros.map((d) => ({ value: d, label: d }));
    Object.assign(field, { fieldType: { type: "select", options }, default: distros[0] });
  }
  return types;
}

/**
 * The built-in types as `get_connection_types` sends them when the WSL list
 * could not be read (#8848): the warning notice with `reason` in the backend's
 * words (`list_unreadable_message` in `crates/core/src/backends/wsl_schema.rs`),
 * and Distribution as a text field, so a working distribution is still typed.
 */
function typesWithWslUnreadable(reason: string): unknown[] {
  const types = JSON.parse(
    readFileSync(join(import.meta.dirname, "harness", "builtinConnectionTypes.json"), "utf8")
  ) as TypeInfo[];
  const fields = types.find((t) => t.typeId === "wsl")!.schema.groups[0].fields;
  const at = fields.findIndex((f) => f.key === "distribution");
  const notice = {
    key: "distributionListUnreadable",
    label: "",
    description:
      `termiHub couldn't list your WSL distributions: ${reason.replace(/\.$/, "")}. ` +
      "Check that WSL works (run wsl --status), then refresh, or type the distribution's name.",
    fieldType: { type: "notice", severity: "warning" },
    required: false,
    supportsEnvExpansion: false,
    supportsTildeExpansion: false,
  };
  const distribution = {
    ...fields[at],
    fieldType: { type: "text" },
    default: undefined,
    placeholder: "e.g. Ubuntu",
  };
  fields.splice(at, 1, notice, distribution);
  return types;
}

/** What the Docker engine says when its daemon is down (#10271). */
const DOCKER_DOWN = {
  code: "runtime_unavailable",
  message:
    "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
};

/** {@link SCENARIO}'s answers without its container list, for a spec's own (#10271). */
function answersWithoutContainers(): Record<string, unknown> {
  const { list_docker_containers: _listed, ...rest } = SCENARIO.answers!;
  return rest;
}

/** The lab agent of the mock, and a Docker connection saved on it (#10271). */
const AGENT_LAB = "agent-lab";
const AGENT_DOCKER = {
  id: "agent-def-docker",
  name: "Lab web container",
  sessionType: "docker",
  config: { ...schemaDefaults("docker"), containerMode: "existing", existingContainer: "web" },
  persistent: false,
  folderId: null,
};

/** A WSL connection whose distribution is no longer installed (#6991). */
const STALE_WSL_ROW = row("Old Ubuntu", "wsl", { distribution: "Ubuntu-22.04" });

test.beforeAll(() => CAPTURES.writeIndex());

/** Open a seeded connection's editor and wait until its form has rendered. */
async function openEditor(page: Page, connectionId: string): Promise<void> {
  await store(page, "openConnectionEditorTab", connectionId);
  await page.locator(`${EDITOR} form, ${EDITOR} [role=tabpanel]`).first().waitFor();
  await expect(page.locator(`${EDITOR} ${id("connection-editor-test")}`)).toBeVisible();
}

/**
 * Open the editor of a new connection and pick SSH. A new connection starts as
 * a local shell, so the Type select is switched the way a user does it.
 */
async function openNewSshEditor(page: Page): Promise<void> {
  await store(page, "openConnectionEditorTab", "new");
  const editor = page.locator(EDITOR);
  await editor.locator(id("connection-editor-type-select")).click();
  await page.getByRole("option", { name: /^SSH/ }).click();
  await editor.locator(id("field-host")).waitFor();
  await expect(editor.locator(id("field-host"))).toHaveValue("");
  await expect(editor.locator(id("field-username"))).toHaveValue("");
}

/**
 * The keys of a type's required fields, in form order (#7912).
 */
function requiredKeys(type: string): string[] {
  const info = TYPES.find((t) => t.typeId === type) as
    | { schema: { groups: { fields: { key: string; required?: boolean }[] }[] } }
    | undefined;
  return (info?.schema.groups.flatMap((g) => g.fields) ?? [])
    .filter((f) => f.required)
    .map((f) => f.key);
}

/**
 * #7912: the editor opened at its top shows the type's first field (the
 * first required one when the type has any) inside the editor's scroll area,
 * not below the fold under the optional Description and Favorite.
 */
async function expectFirstFieldInView(page: Page, type: string, firstKey?: string): Promise<void> {
  const editor = page.locator(EDITOR);
  const keys = firstKey ? [firstKey] : requiredKeys(type);
  const field = keys.length
    ? editor.locator(keys.map((k) => id(`dynamic-field-${k}`)).join(", ")).first()
    : editor.locator('[data-testid^="dynamic-field-"]').first();
  await field.waitFor();
  const shown = await field.evaluate((el) => {
    let scroller = el.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement;
    }
    for (let node = el.parentElement; node; node = node.parentElement) node.scrollTop = 0;
    const box = el.getBoundingClientRect();
    const view = scroller?.getBoundingClientRect() ?? {
      top: 0,
      bottom: window.innerHeight,
    };
    const input = el.querySelector("input, button, select, textarea") ?? el;
    const control = input.getBoundingClientRect();
    return {
      key: el.getAttribute("data-testid"),
      top: Math.round(box.top),
      controlBottom: Math.round(control.bottom),
      viewTop: Math.round(view.top),
      viewBottom: Math.round(view.bottom),
    };
  });
  expect(
    shown.top >= shown.viewTop && shown.controlBottom <= shown.viewBottom,
    `${type}: ${shown.key} in the editor's first view (${JSON.stringify(shown)})`
  ).toBe(true);
}

/**
 * #8293: every choice's "More about" lines stay closed until asked for. The
 * chevron says closed, so the lines must not show.
 */
async function expectChoiceHelpClosed(page: Page): Promise<void> {
  const more = page.locator(`${EDITOR} .settings-form__choice-more`);
  const count = await more.count();
  for (let i = 0; i < count; i++) await expect(more.nth(i)).toBeHidden();
}

/**
 * #8294: with credential storage off, a save switch is disabled and carries
 * the one storage-off line and action, the same for every type and auth
 * method; the password field never says it a second time.
 */
async function expectStorageOffSwitch(page: Page): Promise<void> {
  await expect(page.locator(`${EDITOR} ${id("field-savePassword")}`)).toBeDisabled();
  const note = page.locator(`${EDITOR} ${id("field-savePassword-storage-off")}`);
  await expect(note).toHaveText(/^Passwords aren't saved\.\s*Turn on saving…$/);
  await expect(page.locator(`${EDITOR} ${id("field-password-not-saved")}`)).toHaveCount(0);
}

/**
 * #8296, #8298: a footer status line reads in full: its text is not cut by an
 * ellipsis or clipped, and it sits inside the footer.
 */
async function expectReadsInFull(page: Page, testId: string): Promise<void> {
  const line = page.locator(`${EDITOR} ${id(testId)}`);
  await expect(line).toBeVisible();
  const fit = await line.evaluate((el) => {
    const text = el.querySelector(".ui-inline-status__text") ?? el;
    const footer = el.closest('[data-testid="connection-editor-actions"]')!;
    const box = el.getBoundingClientRect();
    const bar = footer.getBoundingClientRect();
    return {
      scrollWidth: text.scrollWidth,
      clientWidth: text.clientWidth,
      inside: box.left >= bar.left - 1 && box.right <= bar.right + 1,
    };
  });
  expect(fit.scrollWidth, `${testId} is not cut (${JSON.stringify(fit)})`).toBeLessThanOrEqual(
    fit.clientWidth + 1
  );
  expect(fit.inside, `${testId} inside the footer (${JSON.stringify(fit)})`).toBe(true);
}

/**
 * #8757: the Docker editor picks the runtime before the container list it
 * fetches, marks stopped containers, and suggests shells.
 */
async function expectDockerExistingLayout(page: Page): Promise<void> {
  const editor = page.locator(EDITOR);
  const order = await editor
    .locator('[data-testid^="dynamic-field-"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
  const at = (key: string) => order.indexOf(`dynamic-field-${key}`);
  expect(at("containerMode")).toBeGreaterThanOrEqual(0);
  expect(at("runtime"), "Runtime right under the mode").toBe(at("containerMode") + 1);
  expect(at("runtime")).toBeLessThan(at("existingContainer"));
  // One picker, one status line; the list opens from the chevron (#9505).
  await expect(editor.locator(id("field-existingContainer-status"))).toHaveText(
    "2 containers found"
  );
  await expect(editor.locator(id("field-existingContainer-listbox"))).toHaveCount(0);
  await expect(editor.locator(id("field-shell-toggle"))).toBeVisible();
  await expect(editor.locator(id("dynamic-field-workingDirectory"))).toContainText(
    "Starting directory"
  );
}

/**
 * #8765: the editor drops its side nav while the form column beside it would
 * be under a readable width, so at 800x600 with the sidebar open it shows the
 * category row above a full-width form; at 1280x800 it keeps the side nav.
 */
async function expectReadableFormWidth(
  page: Page,
  win: { width: number; height: number }
): Promise<void> {
  const editor = page.locator(EDITOR);
  const layout = await editor.locator(id("connection-editor-body")).evaluate((body) => {
    const panel = body.querySelector('[data-testid="connection-editor-tabpanel"]')!;
    const style = getComputedStyle(panel);
    return {
      editor: Math.round(body.clientWidth),
      compact: body.classList.contains("connection-editor__body--compact"),
      form: Math.round(
        panel.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      ),
    };
  });
  const sidebar = page.locator('[data-testid="sidebar"]').first();
  await expect(sidebar, "the sidebar is open").toBeVisible();
  const detail = JSON.stringify(layout);
  if (win.width <= 800) {
    expect(layout.compact, `compact at ${win.width}x${win.height} (${detail})`).toBe(true);
    await expect(editor.locator('[role="tablist"]').first()).toBeVisible();
  } else {
    expect(layout.compact, `side nav at ${win.width}x${win.height} (${detail})`).toBe(false);
  }
  expect(layout.form, `form column readable (${detail})`).toBeGreaterThanOrEqual(380);
}

/** Point the open Telnet editor at `host` and run its Test. */
async function runTest(page: Page, host: string): Promise<void> {
  await openEditor(page, TEST_ROW.id);
  await page.locator(`${EDITOR} ${id("field-host")}`).fill(host);
  await page.locator(`${EDITOR} ${id("connection-editor-test")}`).click();
}

/** Open a seeded SSH connection's editor, optionally pointed at `host`, and run its Test. */
async function runSshTest(page: Page, connectionId: string, host?: string): Promise<void> {
  await openEditor(page, connectionId);
  if (host !== undefined) await page.locator(`${EDITOR} ${id("field-host")}`).fill(host);
  await page.locator(`${EDITOR} ${id("connection-editor-test")}`).click();
  await expect(page.locator(`${EDITOR} ${id("connection-editor-test")}`)).toHaveAttribute(
    "data-test-outcome",
    "failed"
  );
}

/** The failed Test's line: inside the editor, read in full, and no toast (#6645, #8296). */
async function expectTestFailure(page: Page, heading: string, goTo: string): Promise<void> {
  const result = page.locator(`${EDITOR} ${id("connection-editor-test-result")}`);
  await expect(result).toBeVisible();
  await expect(result).toHaveAttribute("data-kind", "error");
  await expect(result).toContainText(heading);
  await expectReadsInFull(page, "connection-editor-test-result");
  await expect(page.locator(`${EDITOR} ${id("connection-editor-test-fix")}`)).toHaveText(goTo);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`connection editor types at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("each built-in type's Connection page", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        for (const state of Object.keys(ROWS) as TypeState[]) {
          await openEditor(page, ROWS[state].id);
          await expectReadableFormWidth(page, win);
          await expectFirstFieldInView(page, ROWS[state].config.type, FIRST_FIELD[state]);
          await expectChoiceHelpClosed(page);
          if (state === "vnc" || state === "rdp") await expectStorageOffSwitch(page);
          await page
            .locator(`${EDITOR} ${id(`dynamic-field-${SCROLL_TO[state]}`)}`)
            .evaluate((el) => {
              (document.activeElement as HTMLElement | null)?.blur();
              el.scrollIntoView({ block: "start" });
            });
          if (state === "docker-existing") await expectDockerExistingLayout(page);
          if (state === "serial") {
            // The Port field counts the detected ports and names the device (#6932).
            await expect(page.locator(`${EDITOR} ${id("field-port-status")}`)).toHaveText(
              "3 ports found"
            );
            await expect(page.locator(`${EDITOR} ${id("field-port-note")}`)).toHaveText(
              "FT232R USB UART"
            );
            // Framing folds into one collapsed group that says it (#9105).
            await expect(
              page.locator(`${EDITOR} ${id("form-group-lineSettings-summary")}`)
            ).toHaveText("8-N-1, no flow control (the usual setting)");
            await expect(page.locator(`${EDITOR} ${id("field-parity")}`)).toBeHidden();
          }
          await restPointer(page);
          await CAPTURES.shoot(page, state, win, theme, EDITOR);
        }
      });

      test("Docker: a stopped container picked", async ({ page }) => {
        await boot(
          page,
          { ...SCENARIO, extraConnections: [...SCENARIO.extraConnections!, STOPPED_DOCKER_ROW] },
          theme
        );
        await openEditor(page, STOPPED_DOCKER_ROW.id);
        await expect(
          page.locator(`${EDITOR} ${id("field-existingContainer-stopped-hint")}`)
        ).toHaveText("Stopped. termiHub offers to start it when you connect.");
        await page.locator(`${EDITOR} ${id("dynamic-field-containerMode")}`).evaluate((el) => {
          (document.activeElement as HTMLElement | null)?.blur();
          el.scrollIntoView({ block: "start" });
        });
        await restPointer(page);
        await CAPTURES.shoot(page, "docker-stopped-picked", win, theme, EDITOR);
      });

      // #9505: the container list opens from the picker's chevron, grouped by
      // Compose project, the stopped container chipped.
      test("Docker: the container list open", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openEditor(page, ROWS["docker-existing"].id);
        const field = page.locator(`${EDITOR} ${id("dynamic-field-existingContainer")}`);
        await field.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await page.locator(`${EDITOR} ${id("field-existingContainer-toggle")}`).click();
        const list = page.locator(id("field-existingContainer-listbox"));
        await expect(list).toBeVisible();
        await expect(list.locator(".ui-combobox__group-label")).toHaveText([
          "Compose project: shop",
          "Other containers",
        ]);
        await expect(page.locator(id("field-existingContainer-chip-postgres"))).toHaveText(
          "Stopped"
        );
        await expect(page.locator(id("field-existingContainer-chip-shop-web-1"))).toHaveCount(0);
        await restPointer(page);
        await CAPTURES.shoot(page, "docker-container-list", win, theme, EDITOR);
      });

      // #6991: no distribution installed shows how to install one, not an
      // empty locked select; a removed one stays visible as "(not found)".
      // #9505: both on the picker's one status line, with Refresh.
      test("WSL: no distributions", async ({ page }) => {
        await boot(
          page,
          {
            ...SCENARIO,
            answers: { ...SCENARIO.answers, get_connection_types: typesWithWslDistros([]) },
          },
          theme
        );
        await openEditor(page, ROWS.wsl.id);
        // #10268: the saved distribution is named as the field's error, with
        // what to do, in place of the "none installed" status line.
        await expect(page.locator(`${EDITOR} ${id("field-distribution")}`)).toHaveAttribute(
          "aria-invalid",
          "true"
        );
        const error = page.locator(`${EDITOR} ${id("field-distribution-error")}`);
        await expect(error).toContainText("“Ubuntu-24.04” is not available");
        await expect(error).toContainText("No WSL distributions are installed");
        await expect(error).toContainText("wsl --install");
        await expect(page.locator(`${EDITOR} ${id("field-distribution-status")}`)).toHaveCount(0);
        await expect(page.locator(`${EDITOR} ${id("field-distribution-refresh")}`)).toBeVisible();
        await expect(page.locator(`${EDITOR} ${id("connection-editor-env-var-hint")}`)).toHaveCount(
          0
        );
        await page
          .locator(`${EDITOR} ${id("dynamic-field-distribution")}`)
          .evaluate((el) => el.scrollIntoView({ block: "start" }));
        await restPointer(page);
        await CAPTURES.shoot(page, "wsl-no-distributions", win, theme, EDITOR);
      });

      test("WSL: a removed distribution stays visible", async ({ page }) => {
        await boot(
          page,
          {
            ...SCENARIO,
            extraConnections: [...SCENARIO.extraConnections!, STALE_WSL_ROW],
            answers: {
              ...SCENARIO.answers,
              get_connection_types: typesWithWslDistros(["Ubuntu-24.04"]),
            },
          },
          theme
        );
        await openEditor(page, STALE_WSL_ROW.id);
        const input = page.locator(`${EDITOR} ${id("field-distribution")}`);
        await expect(input).toHaveValue("Ubuntu-22.04");
        await expect(input).toBeEnabled();
        // #10268: drawn invalid at once, the reason as the field's error.
        await expect(input).toHaveAttribute("aria-invalid", "true");
        await expect(page.locator(`${EDITOR} ${id("field-distribution-error")}`)).toContainText(
          "is not available on this computer any more"
        );
        await expect(page.locator(`${EDITOR} ${id("field-distribution-status")}`)).toHaveText(
          "1 distribution found"
        );
        await page
          .locator(`${EDITOR} ${id("dynamic-field-distribution")}`)
          .evaluate((el) => el.scrollIntoView({ block: "start" }));
        await restPointer(page);
        await CAPTURES.shoot(page, "wsl-distribution-missing", win, theme, EDITOR);
      });

      // #10285: the container field's description holds whether or not
      // anything is listed; the status line says what is.
      const NO_LIST_DESCRIPTION = "Name or ID of the container to open a shell in";

      // #10271: an unreachable runtime (Auto: Docker or Podman) says so, the
      // engine's words behind Details (open here); the name can still be typed.
      test("Docker: the runtime unreachable", async ({ page }) => {
        await boot(
          page,
          {
            ...SCENARIO,
            answers: answersWithoutContainers(),
            rejects: { list_docker_containers: DOCKER_DOWN },
          },
          theme
        );
        await openEditor(page, ROWS["docker-existing"].id);
        const field = page.locator(`${EDITOR} ${id("dynamic-field-existingContainer")}`);
        const status = field.locator(id("field-existingContainer-status"));
        await expect(status).toHaveText(
          "Docker or Podman is not running. You can still type the container name or ID."
        );
        await expect(status).toHaveAttribute("data-state", "unavailable");
        await expect(field.locator(id("field-existingContainer-status-line"))).toHaveClass(
          /settings-form__hint--warning/
        );
        await expect(field.locator(id("field-existingContainer"))).toBeEditable();
        await field.getByText("Details", { exact: true }).click();
        await expect(field.locator(id("field-existingContainer-status-details"))).toHaveText(
          DOCKER_DOWN.message
        );
        await expect(field.locator(id("field-existingContainer-status-details"))).toBeVisible();
        // #10285: the engine's words are Details' code block, not one more
        // hint line, and the description promises no list.
        await expect(field.locator(id("field-existingContainer-status-details"))).toHaveClass(
          "ui-disclosure__code"
        );
        await expect(field).toContainText(NO_LIST_DESCRIPTION);
        await expect(field).not.toContainText("listed containers");
        await expect(field.locator(id("field-existingContainer-refresh"))).toBeVisible();
        await field.evaluate((el) => {
          (document.activeElement as HTMLElement | null)?.blur();
          el.scrollIntoView({ block: "start" });
        });
        await restPointer(page);
        await CAPTURES.shoot(page, "docker-runtime-unreachable", win, theme, EDITOR);
      });

      test("Docker: no containers", async ({ page }) => {
        await boot(
          page,
          { ...SCENARIO, answers: { ...SCENARIO.answers, list_docker_containers: [] } },
          theme
        );
        await openEditor(page, ROWS["docker-existing"].id);
        const field = page.locator(`${EDITOR} ${id("dynamic-field-existingContainer")}`);
        const status = field.locator(id("field-existingContainer-status"));
        await expect(status).toHaveText("No containers found — type the container name or ID.");
        await expect(status).toHaveAttribute("data-state", "empty");
        await expect(field.locator(id("field-existingContainer"))).toHaveValue("shop-web-1");
        await expect(field.locator(id("field-existingContainer-error"))).toHaveCount(0);
        await expect(field).toContainText(NO_LIST_DESCRIPTION);
        await expect(field).not.toContainText("listed containers");
        await field.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await restPointer(page);
        await CAPTURES.shoot(page, "docker-no-containers", win, theme, EDITOR);
      });

      test("Docker: no Compose services", async ({ page }) => {
        await boot(
          page,
          { ...SCENARIO, answers: { ...SCENARIO.answers, list_docker_containers: [] } },
          theme
        );
        await openEditor(page, ROWS["docker-compose"].id);
        const field = page.locator(`${EDITOR} ${id("dynamic-field-composeService")}`);
        const status = field.locator(id("field-composeService-status"));
        await expect(status).toHaveText(
          "No Docker Compose services found — type the service as project/service."
        );
        await expect(status).toHaveAttribute("data-state", "empty");
        await expect(field.locator(id("field-composeService"))).toHaveValue("shop/web");
        await field.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await restPointer(page);
        await CAPTURES.shoot(page, "docker-no-services", win, theme, EDITOR);
      });

      // An agent that predates container listing: no list, no Refresh, and
      // the name is typed.
      test("Docker: an agent too old to list containers", async ({ page }) => {
        await boot(
          page,
          {
            ...SCENARIO,
            agentDefinitions: { [AGENT_LAB]: [AGENT_DOCKER] },
            agentConnectionTypes: true,
            answers: {
              ...SCENARIO.answers,
              list_agent_docker_containers: { supported: false, containers: [] },
            },
          },
          theme
        );
        await store(page, "openAgentDefinitionEditorTab", AGENT_LAB, AGENT_DOCKER.id);
        const field = page.locator(`${EDITOR} ${id("dynamic-field-existingContainer")}`);
        const status = field.locator(id("field-existingContainer-status"));
        await expect(status).toHaveText(
          "This agent version cannot list containers — update the agent, or type the container name or ID."
        );
        await expect(status).toHaveAttribute("data-state", "unavailable");
        await expect(field.locator(id("field-existingContainer-refresh"))).toHaveCount(0);
        await expect(field.locator(id("field-existingContainer"))).toHaveValue("web");
        await expect(field).toContainText(NO_LIST_DESCRIPTION);
        await expect(field).not.toContainText("listed containers");
        await field.evaluate((el) => {
          (document.activeElement as HTMLElement | null)?.blur();
          el.scrollIntoView({ block: "start" });
        });
        await restPointer(page);
        await CAPTURES.shoot(page, "docker-agent-too-old", win, theme, EDITOR);
      });

      // #8848: a list that could not be read names why, `wsl --status` as
      // code, in the warning tone; the distribution is typed meanwhile.
      test("WSL: the distribution list unreadable", async ({ page }) => {
        await boot(
          page,
          {
            ...SCENARIO,
            answers: {
              ...SCENARIO.answers,
              get_connection_types: typesWithWslUnreadable("WSL isn't enabled."),
            },
          },
          theme
        );
        await openEditor(page, ROWS.wsl.id);
        const field = page.locator(`${EDITOR} ${id("dynamic-field-distribution")}`);
        const status = field.locator(id("field-distribution-status"));
        await expect(status).toHaveText(
          "termiHub couldn't list your WSL distributions: WSL isn't enabled. Check that WSL " +
            "works (run wsl --status), then refresh, or type the distribution's name."
        );
        await expect(status).toHaveAttribute("data-state", "unavailable");
        await expect(status.locator("code")).toHaveText("wsl --status");
        await expect(field.locator(id("field-distribution-status-line"))).toHaveClass(
          /settings-form__hint--warning/
        );
        // The notice is the status line, not a second box of its own.
        await expect(
          page.locator(`${EDITOR} ${id("dynamic-field-distributionListUnreadable")}`)
        ).toHaveCount(0);
        const input = field.locator(id("field-distribution"));
        await expect(input).toHaveValue("Ubuntu-24.04");
        await expect(input).toBeEditable();
        await expect(input).not.toHaveAttribute("aria-invalid", "true");
        await field.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await restPointer(page);
        await CAPTURES.shoot(page, "wsl-list-unreadable", win, theme, EDITOR);
      });

      // #7901: a new SSH connection, every field blank, nothing typed yet.
      test("SSH: a new connection", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openNewSshEditor(page);
        await expect(
          page.locator(`${EDITOR} ${id("connection-editor-still-needed")}`)
        ).toBeVisible();
        await expectChoiceHelpClosed(page);
        await expectStorageOffSwitch(page);
        // #7912: Host shows without scrolling, and the footer's "host" leads to it.
        await expectFirstFieldInView(page, "ssh");
        const hostLink = page.locator(`${EDITOR} ${id("connection-editor-still-needed-host")}`);
        await hostLink.click();
        await expect(page.locator(`${EDITOR} ${id("field-host")}`)).toBeFocused();
        await page.locator(`${EDITOR} ${id("connection-editor-still-needed-username")}`).click();
        await expect(page.locator(`${EDITOR} ${id("field-username")}`)).toBeFocused();
        await expect(page.locator(`${EDITOR} ${id("field-username")}`)).toBeInViewport();
        // From the top, so the Type label shows above its select.
        await page.locator(`${EDITOR} ${id("connection-editor-type-select")}`).evaluate((el) => {
          (document.activeElement as HTMLElement | null)?.blur();
          for (let node = el.parentElement; node; node = node.parentElement) node.scrollTop = 0;
        });
        await restPointer(page);
        await CAPTURES.shoot(page, "ssh-new", win, theme, EDITOR);
      });

      // #9446: host and user typed for SSH survive picking Telnet; the port
      // follows the type.
      test("Type change: SSH to Telnet keeps host and user", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openNewSshEditor(page);
        const editor = page.locator(EDITOR);
        await editor.locator(id("field-host")).fill("switch-core.lab.example");
        await editor.locator(id("field-username")).fill("admin");
        await editor.locator(id("connection-editor-type-select")).click();
        await page.getByRole("option", { name: /^Telnet/ }).click();
        await expect(editor.locator(id("field-host"))).toHaveValue("switch-core.lab.example");
        await expect(editor.locator(id("field-port"))).toHaveValue("23");
        await expect(editor.locator(id("connection-editor-name-input"))).toHaveAttribute(
          "placeholder",
          "admin@switch-core.lab.example"
        );
        await editor.locator(id("connection-editor-type-select")).evaluate((el) => {
          (document.activeElement as HTMLElement | null)?.blur();
          for (let node = el.parentElement; node; node = node.parentElement) node.scrollTop = 0;
        });
        await restPointer(page);
        await CAPTURES.shoot(page, "ssh-to-telnet", win, theme, EDITOR);
      });

      // #9446: a saved connection switched to a type without its fields says
      // in one line under Type what will not be saved.
      test("Type change: a saved connection names what it drops", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openEditor(page, ROWS.telnet.id);
        const editor = page.locator(EDITOR);
        await editor.locator(id("connection-editor-type-select")).click();
        await page.getByRole("option", { name: /^VNC/ }).click();
        const note = editor.locator(id("connection-editor-type-drop-note"));
        await expect(note).toContainText("apply to VNC and won't be saved.");
        await editor.locator(id("connection-editor-type-select")).evaluate((el) => {
          (document.activeElement as HTMLElement | null)?.blur();
          for (let node = el.parentElement; node; node = node.parentElement) node.scrollTop = 0;
        });
        await restPointer(page);
        await CAPTURES.shoot(page, "type-drop-note", win, theme, EDITOR);
      });

      // #8298: a blocked save names every field still needed, each a link,
      // and reads in full (#8296).
      test("SSH: a blocked save", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openNewSshEditor(page);
        // Save and connect is aria-disabled: a forced click is the user's click.
        await page.locator(`${EDITOR} ${id("connection-editor-save-connect")}`).click({
          force: true,
        });
        const blocked = page.locator(`${EDITOR} ${id("connection-editor-blocked")}`);
        await expect(blocked).toHaveText("Not saved. Still needed: host, username");
        await expect(blocked.locator(id("connection-editor-still-needed-username"))).toBeVisible();
        await expectReadsInFull(page, "connection-editor-blocked");
      });

      // #8324: a port that is filled in but out of range needs fixing, not
      // filling in; its link still goes to the field.
      test("SSH: a wrong port is named under Fix", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openNewSshEditor(page);
        await page.locator(`${EDITOR} ${id("field-username")}`).fill("admin");
        await page.locator(`${EDITOR} ${id("field-port")}`).fill("99999");
        const stillNeeded = page.locator(`${EDITOR} ${id("connection-editor-still-needed")}`);
        await expect(stillNeeded).toHaveText("Still needed: host · Fix: port");
        await page.locator(`${EDITOR} ${id("connection-editor-save")}`).click({ force: true });
        const blocked = page.locator(`${EDITOR} ${id("connection-editor-blocked")}`);
        await expect(blocked).toHaveText("Not saved. Still needed: host · Fix: port");
        await blocked.locator(id("connection-editor-still-needed-port")).click();
        await expect(page.locator(`${EDITOR} ${id("field-port")}`)).toBeFocused();
      });

      // #8325: a refused Save never flashes the success state, not even when
      // the last missing field is filled in while it would still show.
      test("SSH: a refused save shows no success", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openNewSshEditor(page);
        const save = page.locator(`${EDITOR} ${id("connection-editor-save")}`);
        const saveConnect = page.locator(`${EDITOR} ${id("connection-editor-save-connect")}`);
        await saveConnect.click({ force: true });
        await save.click({ force: true });
        await page.locator(`${EDITOR} ${id("field-host")}`).fill("10.0.0.1");
        await page.locator(`${EDITOR} ${id("field-username")}`).fill("admin");
        await expect(save).toHaveAttribute("aria-disabled", "false");
        await expect(save).not.toHaveClass(/ui-btn--success/);
        await expect(saveConnect).not.toHaveClass(/ui-btn--success/);
      });

      // #7901: the sign-in methods a new SSH connection offers, list open.
      test("SSH: the authentication method list", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openNewSshEditor(page);
        const method = page.locator(`${EDITOR} ${id("field-authMethod")}`);
        await page
          .locator(`${EDITOR} ${id("dynamic-field-authMethod")}`)
          .evaluate((el) => el.scrollIntoView({ block: "start" }));
        await method.click();
        const list = page.locator(".ui-select__content");
        await list.waitFor();
        for (const option of ["SSH key", "Password", "SSH agent", /Keyboard/]) {
          await expect(list.getByRole("option", { name: option })).toBeVisible();
        }
        await expectChoiceHelpClosed(page);
        await restPointer(page);
        await CAPTURES.shoot(page, "ssh-auth-open", win, theme, EDITOR);
      });

      // #8890: the SSH page in task order, with SSH agent as the method.
      test("SSH: agent method and the page order", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openNewSshEditor(page);
        await page.locator(`${EDITOR} ${id("field-authMethod")}`).click();
        await page.getByRole("option", { name: "SSH agent" }).click();
        const setup = page.locator(
          `${EDITOR} ${id("form-group-authentication")} ${id("ssh-agent-setup-section")}`
        );
        await expect(setup).toBeVisible();
        const order = await page.locator(EDITOR).evaluate((editor) => {
          const ids = [
            "form-group-authentication",
            "jump-host-section",
            "connection-port-forwarding-section",
            "form-group-advanced",
            "form-group-proxy",
            "connection-editor-details",
          ];
          const all = Array.from(editor.querySelectorAll("[data-testid]")).map((el) =>
            el.getAttribute("data-testid")
          );
          return ids.map((testId) => all.indexOf(testId));
        });
        expect(order.every((at) => at >= 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        await page
          .locator(`${EDITOR} ${id("dynamic-field-authMethod")}`)
          .evaluate((el) => el.scrollIntoView({ block: "start" }));
        await expect(setup).toBeInViewport();
        await expectChoiceHelpClosed(page);
        await restPointer(page);
        await CAPTURES.shoot(page, "ssh-agent-method", win, theme, EDITOR);
      });

      // #10249: "Connect through a jump host" is an on/off field, so it is the
      // shared switch like every other one in the form, in each editor with it.
      test("Jump host: the on/off switch in SSH, RDP and VNC", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        const editors: [JumpSwitchState, () => Promise<void>][] = [
          ["ssh-jump-host-switch", () => openNewSshEditor(page)],
          ["rdp-jump-host-switch", () => openEditor(page, ROWS.rdp.id)],
          ["vnc-jump-host-switch", () => openEditor(page, ROWS.vnc.id)],
        ];
        for (const [state, open] of editors) {
          await open();
          const section = page.locator(`${EDITOR} ${id("jump-host-section")}`);
          const toggle = section.getByRole("switch", { name: "Connect through a jump host" });
          await expect(toggle).toHaveAttribute("data-testid", "jump-host-enabled");
          await expect(toggle).toHaveAttribute("aria-checked", "false");
          await expect(section.getByRole("checkbox")).toHaveCount(0);
          await section.evaluate((el) => {
            (document.activeElement as HTMLElement | null)?.blur();
            el.scrollIntoView({ block: "center" });
          });
          await restPointer(page);
          await CAPTURES.shoot(page, state, win, theme, EDITOR);
        }
      });

      // #8293: "More about <choice>" opens its lines and closes them again.
      // #8294: a password sign-in says "not saved" once, on the switch.
      test("SSH: More about the method, storage off with a password", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openNewSshEditor(page);
        await page.locator(`${EDITOR} ${id("field-authMethod")}`).click();
        await page.getByRole("option", { name: "Password" }).click();
        await expectStorageOffSwitch(page);
        const about = page.locator(`${EDITOR} ${id("field-authMethod-choice-about")}`);
        const lines = page.locator(`${EDITOR} .settings-form__choice-more`).first();
        await expect(about).toHaveAttribute("aria-expanded", "false");
        await expect(lines).toBeHidden();
        await about.click();
        await expect(about).toHaveAttribute("aria-expanded", "true");
        await expect(lines).toBeVisible();
        await about.click();
        await expect(about).toHaveAttribute("aria-expanded", "false");
        await expect(lines).toBeHidden();
      });

      // Each on a fresh page, so no result of an earlier test shows (#6648).
      test("Test: reached", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runTest(page, TEST_ROW.config.config.host);
        // The result names the target it reached and says nothing was saved (#6673).
        // Without auto-login there is no sign-in to check, so it says "Reached" (#9104).
        const result = page.locator(`${EDITOR} ${id("connection-editor-test-result")}`);
        await expect(result).toBeVisible();
        await expect(result).toContainText("Reached console.lab.example:23");
        await expect(result).toContainText("Nothing was saved.");
        await restPointer(page);
        await CAPTURES.shoot(page, "test-reached", win, theme, EDITOR);
      });

      test("Test: refused", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runTest(page, TEST_HOSTS.refused);
        await expect(page.locator(`${EDITOR} ${id("connection-editor-test")}`)).toHaveAttribute(
          "data-test-outcome",
          "failed"
        );
        // The failure shows beside the Test button, inside the editor, not in a toast (#6645).
        const result = page.locator(`${EDITOR} ${id("connection-editor-test-result")}`);
        await expect(result).toBeVisible();
        await expect(result).toHaveAttribute("data-kind", "error");
        await expect(result).toContainText("Connection refused");
        await expect(result).toContainText("nothing is accepting connections on this port");
        // #8296: the what-to-check half reads in full at every window, not cut mid-word.
        await expect(result).toContainText(
          "Check the port number and that the service is running on the host."
        );
        await expectReadsInFull(page, "connection-editor-test-result");
        // #9104: "Go to Port" is a link in the Still-needed links' look, not plain text.
        const goTo = page.locator(`${EDITOR} ${id("connection-editor-test-fix")}`);
        await expect(goTo).toHaveText("Go to Port");
        await expect(goTo).toHaveClass("ui-field-link");
        await expect(goTo).toHaveCSS("text-decoration-line", "underline");
        await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
        await restPointer(page);
        await CAPTURES.shoot(page, "test-refused", win, theme, EDITOR);
      });

      test("Test: canceled", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runTest(page, TEST_HOSTS.held);
        await page.locator(`${EDITOR} ${id("connection-editor-test-cancel")}`).click();
        await expect(page.locator(`${EDITOR} ${id("connection-editor-test-result")}`)).toHaveText(
          "Test canceled"
        );
        await restPointer(page);
        await CAPTURES.shoot(page, "test-canceled", win, theme, EDITOR);
      });

      // #10057: a wrong password. The sign-in is rejected at the target.
      test("Test: SSH authentication failed", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await openEditor(page, SSH_PASSWORD_TEST_ROW.id);
        await page.locator(`${EDITOR} ${id("field-password")}`).fill("not-the-password");
        await page.locator(`${EDITOR} ${id("connection-editor-test")}`).click();
        await expect(page.locator(`${EDITOR} ${id("connection-editor-test")}`)).toHaveAttribute(
          "data-test-outcome",
          "failed"
        );
        await expectTestFailure(page, "Sign-in rejected", "Go to Username");
        await restPointer(page);
        await CAPTURES.shoot(page, "test-auth-failed", win, theme, EDITOR);
      });

      // #10057, #8889: the first of two jump hosts rejects the sign-in; the line
      // names that hop and "Go to" focuses the hop's own field.
      test("Test: SSH sign-in rejected at a jump host", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runSshTest(page, SSH_HOPS_TEST_ROW.id);
        await expectTestFailure(
          page,
          `Sign-in rejected at hop 1 ${TEST_HOSTS.hopRejects}:22`,
          "Go to Hop 1 username"
        );
        // The rejecting hop's card in view with the line that names it.
        await page
          .locator(`${EDITOR} ${id("jump-host-card-0")}`)
          .evaluate((el) => el.scrollIntoView({ block: "start" }));
        await restPointer(page);
        await CAPTURES.shoot(page, "test-hop-auth-failed", win, theme, EDITOR);
        await page.locator(`${EDITOR} ${id("connection-editor-test-fix")}`).click();
        await expect(page.locator(`${EDITOR} ${id("jump-host-username-0")}`)).toBeFocused();
      });

      // #10057: the unknown host key was rejected (or left unanswered) in the prompt.
      test("Test: SSH host key not accepted", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runSshTest(page, SSH_TEST_ROW.id, TEST_HOSTS.hostKeyRejected);
        await expectTestFailure(page, "Host key not accepted", "Go to Host");
        await restPointer(page);
        await CAPTURES.shoot(page, "test-host-key-rejected", win, theme, EDITOR);
      });

      // #10057: a host name that does not resolve.
      test("Test: SSH host not found", async ({ page }) => {
        await boot(page, SCENARIO, theme);
        await runSshTest(page, SSH_TEST_ROW.id, TEST_HOSTS.notFound);
        await expectTestFailure(page, "Host not found", "Go to Host");
        await restPointer(page);
        await CAPTURES.shoot(page, "test-host-not-found", win, theme, EDITOR);
      });
    });
  }
}
