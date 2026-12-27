/**
 * #9360: the one "pick a host from ~/.ssh/config" dialog, opened from the SSH
 * editor's "Fill from ~/.ssh/config…" beside Host, in its four states:
 *
 * - a long host list, with the search box above it;
 * - that list searched down to one host, the match marked;
 * - a config that could not be read: the backend's reason and Try again;
 * - a config with no hosts: which file was read, and that `Include`d files count.
 *
 * Each at the default and the minimum window, in dark and light, audited for
 * layout. Run `pnpm exec playwright test -c tests/visual/playwright.config.ts
 * sshConfigHostPicker --workers=1`. The shots land in
 * `test-results/screens/ssh-config-host-picker/`, named
 * `<state>--<window>--<theme>.png`, with `index.json` beside them.
 */

import { expect, test, type Page } from "@playwright/test";

import {
  boot,
  CAPTURE_THEMES,
  CAPTURE_WINDOWS,
  CaptureSet,
  id,
  restPointer,
  store,
} from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";

/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const EDITOR = '.connection-editor:not([style*="display: none"])';
const DIALOG = id("ssh-connection-import-dialog");

const SSH_ROW = {
  id: "Work/Build host",
  name: "Build host",
  folderId: "Work",
  config: {
    type: "ssh",
    config: { host: "build.example.com", port: 22, username: "alice", authMethod: "agent" },
  },
};

/** A real-sized `~/.ssh/config`: 14 hosts, one behind a bastion. All synthetic. */
const HOSTS = [
  ...["web-1", "web-2", "web-3", "api-1", "api-2", "cache-1", "queue-1", "db-prod-1"].map(
    (name) => ({
      name,
      host: `${name}.example.test`,
      port: 22,
      username: "deploy",
      authMethod: "agent",
      proxyJump: [],
    })
  ),
  {
    name: "db-prod-3",
    host: "db3.internal.example.test",
    port: 22,
    username: "dba",
    authMethod: "key",
    keyPath: "/home/visual/.ssh/id_ed25519",
    proxyJump: [{ host: "bastion.example.test", port: 22, username: "jump", authMethod: "agent" }],
  },
  ...["staging", "ci-runner", "monitor", "backup", "nas"].map((name) => ({
    name,
    host: `${name}.lan.example.test`,
    port: 2222,
    username: "admin",
    authMethod: "agent",
    proxyJump: [],
  })),
];

const READ_FAILURE = {
  code: "file_operation_failed",
  message: "Couldn't open /home/visual/.ssh/config.d/work: Permission denied (os error 13)",
};

type State = "list" | "search" | "error" | "empty";

const STATES: Record<State, string> = {
  list: "Fill an SSH connection from a ~/.ssh/config with many hosts: can I find mine quickly?",
  search: "Search the ~/.ssh/config hosts for one: is the match clear, and can I pick it?",
  error: "~/.ssh/config could not be read: why, and what can I do about it?",
  empty: "~/.ssh/config lists no hosts: which file was read, and where else may my hosts be?",
};

const SCENARIOS: Record<State, VisualScenario> = {
  list: {
    builtinTypes: true,
    extraConnections: [SSH_ROW],
    answers: { import_ssh_config_connections: HOSTS },
  },
  search: {
    builtinTypes: true,
    extraConnections: [SSH_ROW],
    answers: { import_ssh_config_connections: HOSTS },
  },
  error: {
    builtinTypes: true,
    extraConnections: [SSH_ROW],
    rejects: { import_ssh_config_connections: READ_FAILURE },
  },
  empty: {
    builtinTypes: true,
    extraConnections: [SSH_ROW],
    answers: { import_ssh_config_connections: [] },
  },
};

const CAPTURES = new CaptureSet("ssh-config-host-picker", STATES);

test.beforeAll(() => CAPTURES.writeIndex());

/** Open the SSH editor and its "Fill from ~/.ssh/config…" picker. */
async function openPicker(page: Page): Promise<void> {
  await store(page, "openConnectionEditorTab", SSH_ROW.id);
  const open = page.locator(`${EDITOR} ${id("ssh-config-import-connection-open")}`);
  await open.click();
  await expect(page.locator(DIALOG)).toBeVisible();
  await expect(page.locator(id("ssh-connection-import-loading"))).toHaveCount(0);
}

for (const win of CAPTURE_WINDOWS) {
  for (const theme of CAPTURE_THEMES) {
    test.describe(`ssh config host picker at ${win.width}x${win.height}, ${theme}`, () => {
      test.use({ viewport: win });

      test("a long list shows the search box", async ({ page }) => {
        await boot(page, SCENARIOS.list, theme);
        await openPicker(page);
        const search = page.locator(id("ssh-connection-import-search"));
        await expect(search).toBeFocused();
        await expect(page.locator(`${DIALOG} [data-host]`)).toHaveCount(HOSTS.length);
        await restPointer(page);
        await CAPTURES.shoot(page, "list", win, theme, DIALOG);
      });

      test("search narrows the list to the match", async ({ page }) => {
        await boot(page, SCENARIOS.search, theme);
        await openPicker(page);
        await page.locator(id("ssh-connection-import-search")).fill("dba");
        await expect(page.locator(`${DIALOG} [data-host]`)).toHaveCount(1);
        await expect(page.locator(id("ssh-connection-import-host-db-prod-3"))).toContainText(
          "dba@db3.internal.example.test"
        );
        await page.locator(id("ssh-connection-import-search")).fill("prod");
        await expect(page.locator(`${DIALOG} [data-host]`)).toHaveCount(2);
        await expect(page.locator(`${DIALOG} mark.search-match`).first()).toHaveText("prod");
        await restPointer(page);
        await CAPTURES.shoot(page, "search", win, theme, DIALOG);
      });

      test("a failed read gives the reason and Try again", async ({ page }) => {
        await boot(page, SCENARIOS.error, theme);
        await openPicker(page);
        await expect(page.locator(id("ssh-connection-import-error-reason"))).toHaveText(
          READ_FAILURE.message
        );
        await expect(page.locator(id("ssh-connection-import-retry"))).toHaveText("Try again");
        await restPointer(page);
        await CAPTURES.shoot(page, "error", win, theme, DIALOG);
      });

      test("an empty config names the file and Include", async ({ page }) => {
        await boot(page, SCENARIOS.empty, theme);
        await openPicker(page);
        const empty = page.locator(id("ssh-connection-import-empty"));
        await expect(empty).toContainText("~/.ssh/config");
        await expect(empty).toContainText("Include");
        await restPointer(page);
        await CAPTURES.shoot(page, "empty", win, theme, DIALOG);
      });
    });
  }
}
