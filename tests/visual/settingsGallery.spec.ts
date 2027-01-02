/**
 * #5860: Settings grouped by object, at the minimum window and the usual one, in
 * dark and light, for a usability review by someone who did not build it.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts settingsGallery`.
 * The shots land in `test-results/screens/settings-grouping/`, named
 * `<surface>--<state>--<window>--<theme>.png`, with `index.json` beside them: what the
 * user wants to do in each, so a reviewer grades a situation and not a picture.
 * Every shot is also audited for layout, so a broken state fails here.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { meaningTone } from "./meaningTone";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "settings-grouping");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;
const PANEL = id("settings-panel");
const KEYCHAIN: VisualScenario = { credentialStore: { mode: "os_keychain", status: "unlocked" } };
const STAMP = "2026-11-02T09:00:00Z";
/** Shared credentials (#9755): one used by a connection and a remote agent, one unused. */
const SHARED_CREDENTIALS: VisualScenario = {
  ...KEYCHAIN,
  answers: {
    list_named_credentials: [
      {
        credential: { id: "nc-ops", name: "Ops team password", kind: "password", createdAt: STAMP },
        usages: [
          { ownerKind: "connection", ownerId: "c-prod-db", ownerName: "Prod database" },
          { ownerKind: "connection", ownerId: "c-bastion", ownerName: "Bastion" },
          { ownerKind: "agent", ownerId: "agent-pi", ownerName: "Raspberry Pi" },
        ],
      },
      {
        credential: {
          id: "nc-deploy",
          name: "Deploy key passphrase",
          kind: "key_passphrase",
          createdAt: STAMP,
        },
        usages: [],
      },
    ],
  },
};
const SECTION = (id: string, label: string, itemCount: number, extra = {}) => ({
  id,
  label,
  description: "",
  containsSecrets: false,
  requiresEncryption: false,
  present: itemCount > 0,
  itemCount,
  ...extra,
});
/** A master-password store with a backup's sections and an older export to restore. */
const BACKUP: VisualScenario = {
  credentialStore: { mode: "master_password", status: "unlocked" },
  openFile: { path: "/Users/ana/Backups/credential-vault.json", text: "{}" },
  answers: {
    list_backup_sections: [
      SECTION("connections", "Connections", 12),
      SECTION("settings", "Settings", 1),
      SECTION("workspaces", "Workspaces", 3),
      SECTION("macros", "Automations", 5),
      SECTION("sshKnownHosts", "Trusted SSH host keys", 8, { requiresEncryption: true }),
      SECTION("sharedCredentials", "Shared credentials", 0),
    ],
    preview_credential_vault_import: {
      createdAt: "2026-10-01T09:30:00Z",
      targetMode: "master_password",
      totalCount: 7,
      newCount: 5,
      unchangedCount: 1,
      conflictCount: 1,
      conflicts: [{ connectionId: "c1", credentialType: "password", ownerName: "Prod DB" }],
      unknownOwnerCount: 0,
    },
  },
};

/**
 * Saved connections, one on the lab agent, that set their own font size,
 * cursor and line ending (#7894). The fixture's Build Box sets a font size too.
 */
const CONNECTION_OVERRIDES: VisualScenario = {
  extraConnections: [
    {
      id: "ovr-prod",
      name: "Prod DB",
      folderId: null,
      config: { type: "local", config: { shell: "bash" } },
      terminalOptions: { fontSize: 18, lineHeight: 1.4, cursorStyle: "underline" },
    },
  ],
  agentDefinitions: {
    "agent-lab": [
      {
        id: "ovr-bench",
        name: "Bench board",
        sessionType: "shell",
        config: { shell: "bash" },
        persistent: false,
        folderId: null,
        terminalOptions: { fontSize: 20, lineEnding: "crlf" },
      },
    ],
  },
};

/** A remembered key with its type and the date it was trusted (#6968). */
const KEY = (fingerprint: string, keyType: string | null, addedAt: string | null) => ({
  fingerprint,
  key_type: keyType,
  added_at: addedAt,
});
/** A remembered host whose keys carry details. */
const HOST = (host: string, ...keys: ReturnType<typeof KEY>[]) => ({
  host,
  fingerprints: keys.map((k) => k.fingerprint),
  keys,
});
/** Several remembered hosts: one with a rotated key, one from before details (#6968). */
const TRUSTED_HOSTS = [
  HOST(
    "bastion.example.com:22",
    KEY("SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8", "ssh-ed25519", "2026-03-14T09:12:00Z")
  ),
  HOST(
    "build.example.com:22",
    KEY(
      "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU",
      "ssh-ed25519",
      "2026-11-02T16:40:00Z"
    ),
    KEY(
      "SHA256:Qm9vdHN0cmFwIGtleSBvbmUgcnNhIGZhbGxiYWNrMDE",
      "rsa-sha2-512",
      "2025-07-21T08:05:00Z"
    )
  ),
  HOST(
    "db.internal:2222",
    KEY(
      "SHA256:ZGIuaW50ZXJuYWwgaG9zdCBrZXkgZWNkc2EgMjU2MDA",
      "ecdsa-sha2-nistp256",
      "2026-12-01T11:00:00Z"
    )
  ),
  HOST(
    "legacy.example.org:22",
    KEY("SHA256:bGVnYWN5IGtleSB3aXRoIG5vIGRldGFpbHMgc3RvcmVkMDA", null, null)
  ),
];
/** More hosts than the filter threshold, so the filter field shows (#6968). */
const MANY_TRUSTED_HOSTS = [
  ...TRUSTED_HOSTS,
  ...["ci-runner-1", "ci-runner-2", "ci-runner-3", "web-1", "web-2", "web-3"].map((name, i) =>
    HOST(
      `${name}.example.com:22`,
      KEY(
        `SHA256:${name.replace(/-/g, "")}aG9zdCBrZXkgZm9yIHRoZSBmaWx0ZXIwMDAw${i}`,
        "ssh-ed25519",
        "2026-10-0" + (i + 1) + "T10:00:00Z"
      )
    )
  ),
];

/** A remembered RDP certificate with its subject and trust date (#8656). */
const CERT = (fingerprint: string, subject: string | null, addedAt: string | null) => ({
  fingerprint,
  subject,
  added_at: addedAt,
});
/** A remembered RDP host whose certificates carry details. */
const RDP_HOST = (host: string, ...keys: ReturnType<typeof CERT>[]) => ({
  host,
  fingerprints: keys.map((k) => k.fingerprint),
  keys,
});
/**
 * Remembered RDP certificates (#8648): one host with a renewed certificate,
 * the old one trusted before termiHub recorded details (#8656). Keys follow
 * the store (#10137): the bare host on the default port 3389, `host:port`
 * on any other.
 */
const RDP_TRUSTED_HOSTS = [
  RDP_HOST(
    "desktop.example.com",
    CERT(
      "sha256:3F:A9:11:0C:5B:E2:7D:48:90:AA:16:CF:02:6E:B3:58:D1:44:7A:9E:0B:62:F5:C8:13:27:8D:EE:41:96:BC:05",
      "CN=desktop.example.com",
      "2026-11-28T14:20:00Z"
    ),
    CERT(
      "sha256:C4:07:6D:E1:92:3B:A8:5F:21:7C:E0:4A:B9:16:D3:68:0F:85:2E:C1:7A:94:3D:B6:58:E2:01:9F:4C:A3:77:D0",
      null,
      null
    )
  ),
  RDP_HOST(
    "terminal-server.internal:3390",
    CERT(
      "sha256:81:5E:F2:39:0A:C6:D7:14:6B:9E:A2:53:E8:0D:47:BC:2F:91:68:D5:0E:A4:7B:C3:16:F9:82:5D:E0:3A:B4:6C",
      null,
      "2026-09-15T08:30:00Z"
    )
  ),
];

/** Every state, and what the user wants to do there. */
const STATES = {
  "nav--general": "Find a setting by browsing: which group holds what?",
  "nav--advanced-open": "Find the X server or portable mode, folded under Advanced.",
  "general--plugins": "Turn plugins on or manage them, found by browsing under General.",
  "general--plugins-add":
    "Add a plugin from a file, a URL or the index, all in one place; change the index (#6678).",
  "general--open-in-termihub": "Add termiHub to the file manager's menu.",
  "general--not-saved":
    "A switch's save failed: see Not saved beside it, why in the toast, and Retry (#7135, #9431).",
  "connections--defaults":
    "Set the user and key a new SSH connection starts with, X11 forwarding, and the file browser.",
  "connections--monitoring": "Choose what is monitored on the hosts one connects to.",
  "connections--serial": "Set which serial ports are offered.",
  "connections--external-files": "Keep connections in a file shared with others.",
  "automation--schedules": "Find where the scheduled runs are and what they do.",
  "automation--schedules-opened": "Open schedules was chosen: the list, next to its automations.",
  "automation--local-programs":
    "Let automations run programs on this computer, and see which are allowed (#6677).",
  "security--trusted-hosts": "Forget a remembered SSH host key: where is the list? (#6677)",
  "security--saved-passwords":
    "Forget one connection's saved password, or every leftover at once: which connections have one? (#6965, #9321)",
  "security--saved-passwords-menu":
    "Reach a saved password's row menu from the keyboard: arrow to the row, Shift+F10 (#9758)",
  "security--shared-credentials":
    "Change the shared password many connections use: which credentials are there, and who uses each? (#9755)",
  "security--shared-credentials-menu":
    "Reach a shared credential's Rename, Change secret and Delete from the keyboard: Shift+F10 (#9755)",
  "security--shared-credentials-in-use":
    "Delete a shared credential connections still use: see which, and open one to switch it (#9755)",
  "security--shared-credential-new":
    "Make a new shared credential: Create is off and the footer says what is still missing (#9756)",
  "security--shared-credential-name-taken":
    "Name a new shared credential like an existing one: told on the Name field while typing (#9756)",
  "security--trusted-hosts-populated":
    "Forget the right key among several hosts: which key is which type, trusted when? Copy one to send it (#6968, #10126)",
  "security--trusted-hosts-forgot":
    "Forgot a key by mistake: the toast says which, and Undo puts it back (#10126)",
  "security--trusted-hosts-filtered": "Find one host in a long list of trusted hosts (#6968)",
  "security--trusted-hosts-rdp":
    "Recognise a remembered RDP certificate by the glyph the prompt showed (#8648)",
  "security--password-backup":
    "Back up the passwords saved in the system credential store: where does that happen?",
  "security--password-backup-off": "Passwords are not saved: is there anything to back up?",
  "security--storage-picked":
    "Hear the storage options with the arrow keys, then choose one: nothing switches until you press the button (#9432)",
  "data--backup": "Back up everything, or restore passwords from an older termiHub's export.",
  "data--import": "Bring connections over from another tool once.",
  "data--import-help":
    "Import from PuTTY on a Mac: the row stays short; the “?” says how to get the sessions over (#8704).",
  "data--backup-off":
    "Passwords are not saved: restore an older termiHub's export anyway, or move only connections.",
  "data--backup-dialog":
    "Back up: see that the saved passwords go into the file, and how they are locked.",
  "data--backup-passphrase":
    "Saving without a passphrase is not possible with credentials: does it look unavailable, and why? (#8061)",
  "data--older-export-pick":
    "Restore the passwords of a file an older termiHub's Export vault made: pick it, type its passphrase.",
  "data--older-export-preview":
    "See what the old file would restore and what to do about a password that differs.",
  "data--older-export-overwrite":
    "Choose the file's version of a password that differs: see which one and what that replaces (#8702).",
  "advanced--portable": "Find portable mode, folded under Advanced.",
  "connections--x-server-link":
    "Find where termiHub's own X server is set up from the X11 forwarding default (#8077).",
  "terminal--font-link":
    "Change the terminal font: it is not on the Terminal page, but where is it?",
  "terminal--defaults":
    "See which terminal settings still follow their default and which were changed (#7893).",
  "terminal--changed": "Undo one changed setting without resetting everything (#7893).",
  "general--defaults": "See whether the default shell and log level were changed (#7893).",
  "general--other-shell":
    "Make a shell termiHub does not detect the default for New terminal (#7896).",
  "general--other-shell-missing": "Notice that the Other shell path cannot start, and why (#7896).",
  "general--plugin-catalog-blocked":
    "See that a catalog plugin this computer cannot install is held back, not failed (#8239), with one click to the update check (#9975).",
  "general--plugin-catalog-blocked-tooltip":
    "Learn in plain words why a catalog plugin is held back, from the keyboard (#9849).",
  "general--row-actions":
    "Report a problem or export diagnostics: each row's buttons sit in the same place (#8056).",
  "security--row-actions":
    "Lock the passwords now or change the master password: where are the buttons? (#8056)",
  "appearance--row-actions":
    "Make, edit or delete a custom theme with the buttons beside its row's label (#9434).",
  "updates--row-actions":
    "Check for updates or copy the build info with the buttons beside each row's label (#9434).",
  "security--change-master-password":
    "Change the master password: see the minimum and a mismatch while typing, before pressing Change (#8645).",
  "security--change-master-password-strength":
    "Change the master password: tell a weak new password from a strong one before pressing Change (#9317).",
  "safety--defaults": "See that every confirmation and warning is still at its default (#7897).",
  "safety--changed":
    "Turn one switched-off warning back on without hunting for it, and see the opt-in background-tab prompt on (#7897, #10214).",
  "x-server--changed":
    "See that the X server is no longer provided as shipped, and undo it (#7897).",
  "updates--changed": "Turn automatic update checks back on after switching them off (#7897).",
  "appearance--connection-overrides":
    "Change the font size, and see which connections keep their own and open one (#7894).",
  "appearance--theme-list":
    "Pick a theme that follows the computer's dark or light mode: it is first in the list (#8720).",
  "appearance--zoom-link":
    "Make the whole interface bigger: Appearance points to Interface size under Accessibility (#8720).",
  "terminal--connection-overrides":
    "Change the cursor or line ending, and see that some connections keep their own (#7894).",
  "accessibility--page":
    "Stop the cursor blinking, or find where the text size and theme are set (#6559).",
  "accessibility--size":
    "Make the whole interface bigger: a one-line hint, the keys behind the ? help, Text size still in view (#10213).",
  "editor--page": "Change how the built-in editor shows and saves files.",
  "keyboard--page": "Find or change a keyboard shortcut.",
  "keyboard--search-pinned":
    "Search the shortcut table: the field sits right on the rows it finds and stays pinned while they scroll (#9778).",
  "keyboard--reset-undo":
    "Reset a changed shortcut to its default by mistake: Undo brings it back, focus stays on the row (#9141).",
  "keyboard--unset-only": "List only the shortcuts that have no key yet, to set one (#9775).",
  "keyboard--recording":
    "Record a new shortcut: the row says it is listening, which keys steer it, and Cancel (#8406).",
  "keyboard--taken":
    "Record a key another action has: see who has it, Show it, or Reassign it here (#5842, #8406).",
  "keyboard--taken-automation":
    "Record a key an automation's hotkey uses: see which automation, Show it, or Reassign (#9142).",
  "keyboard--reset-conflict":
    "Reset a shortcut whose default another action took since: Reassign or Cancel (#8910).",
  "keyboard--collision":
    "See that two rows share a key and which one runs, then Show the other or Change (#8910).",
  "keyboard--import":
    "Import a shortcuts file: see what changes, then Import with a normal button, as Undo follows (#8986).",
  "keyboard--import-nothing":
    "Import a file none of whose shortcuts can be used: Import is greyed out and says why (#8986).",
  "search--old-name": "Search by the old name 'vault': find where backing up passwords went.",
  "search--advanced": "Search by the old group name 'advanced': find what used to be folded there.",
  "search--ssh-default": "Search 'default user': find the SSH default where it lives now.",
  "search--host-key": "Search 'host key': find the remembered host keys on Trusted hosts (#6677).",
  "search--key":
    "Search the Settings bar for a key, 'ctrl shift w': find it in Keyboard shortcuts, not a dead end (#9143).",
  "keyboard--key-search":
    "Follow that search to Keyboard: the table shows the rows with Ctrl+Shift+W, the search kept (#9143).",
  "search--changed": "Search 'changed': see every setting changed from its default (#7920).",
  "search--changed-none":
    "Search 'changed' with nothing changed: learn all are at default (#7920).",
} as const;
type State = keyof typeof STATES;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot the app and open Settings on `category`. */
async function boot(
  page: Page,
  theme: string,
  category: string,
  scenario: VisualScenario = {}
): Promise<void> {
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    { populated: true, ...scenario }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(
    async ([t, cat]) => {
      const state = window.__visual.store.getState() as unknown as {
        loadSchedules(): Promise<void>;
        loadCredentialStoreStatus?: () => Promise<void>;
        openSettingsTab(target: { category: string }): void;
      };
      await state.loadSchedules();
      await state.loadCredentialStoreStatus?.();
      window.__visual.applyTheme(t);
      state.openSettingsTab({ category: cat });
    },
    [theme, category] as const
  );
  await page.locator(PANEL).waitFor();
  await expect(page.locator(".settings-panel__lazy-fallback")).toHaveCount(0);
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
  for (const theme of THEMES) {
    const where = `${viewport.width}x${viewport.height}--${theme}`;

    test.describe(`settings grouping gallery ${where}`, () => {
      test.use({ viewport, timezoneId: "UTC", locale: "en-US" });

      /**
       * Screenshot a state and audit the Settings panel's layout. `failureToast`
       * is set by the one state whose failure toast is what it shows.
       */
      async function shot(
        page: Page,
        state: State,
        root = PANEL,
        { failureToast = false } = {}
      ): Promise<void> {
        await parkPointer(page);
        await settle(page);
        const path = join(DIR, `${state}--${where}.png`);
        await page.screenshot({ path });
        await test.info().attach(state, { path, contentType: "image/png" });
        const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
        expect.soft(issues, state).toEqual([]);
        // A Settings page that loads normally raises no error (#8452): an
        // unanswered mock or an unguarded load shows up here, not in review.
        const errors = await page
          .locator("[data-sonner-toast][data-type=error]")
          .evaluateAll((toasts) => toasts.map((t) => t.textContent?.trim() ?? ""));
        if (!failureToast) expect.soft(errors, `${state}: error toasts`).toEqual([]);
      }

      /**
       * Open a category from the nav, as a user would: from the compact
       * strip's More menu when it does not fit the strip (#6389).
       */
      async function open(page: Page, category: string): Promise<void> {
        const tab = page.locator(id(`settings-nav-${category}`));
        if ((await tab.getAttribute("data-nav-overflow")) === "true") {
          await page.locator(id("settings-more-categories")).click();
          await page.locator(id(`settings-more-category-${category}`)).click();
        } else {
          await tab.click();
        }
        await expect(page.locator(id(`settings-nav-${category}`))).toHaveAttribute(
          "aria-selected",
          "true"
        );
      }

      test("nav", async ({ page }) => {
        await boot(page, theme, "general");
        await shot(page, "nav--general");
        const toggle = page.locator(id("settings-navgroup-advanced-toggle"));
        if (await toggle.isVisible()) await toggle.click();
        await open(page, "x-server");
        await shot(page, "nav--advanced-open");
      });

      test("general", async ({ page }) => {
        await boot(page, theme, "plugins");
        await shot(page, "general--plugins");
        await page.locator(id("plugin-url-install-toggle")).click();
        await page.locator(id("plugin-catalog-url-disclosure")).click();
        await page.locator(id("plugin-url-install")).scrollIntoViewIfNeeded();
        await shot(page, "general--plugins-add");
        await open(page, "shell-integration");
        await shot(page, "general--open-in-termihub");
      });

      test("connections", async ({ page }) => {
        await boot(page, theme, "connection-defaults");
        await page.locator(id("connection-defaults-settings")).waitFor();
        await shot(page, "connections--defaults");
        for (const [category, state] of [
          ["monitoring", "connections--monitoring"],
          ["serial", "connections--serial"],
          ["external-files", "connections--external-files"],
        ] as const) {
          await open(page, category);
          await shot(page, state);
        }
      });

      test("automation", async ({ page }) => {
        await boot(page, theme, "schedules");
        await page.locator(id("schedules-settings-summary")).waitFor();
        await shot(page, "automation--schedules");
        await page.locator(id("schedules-settings-open")).click();
        await page.locator(id("schedules-section")).waitFor();
        await shot(page, "automation--schedules-opened", "body");
      });

      test("automation, local programs", async ({ page }) => {
        await boot(page, theme, "local-programs", {
          localProgramsOn: true,
          allowedPrograms: ["/usr/bin/notify-send"],
        });
        await page.locator(id("workflow-local-process-toggle")).waitFor();
        await page.locator(id("workflow-allowlist")).waitFor();
        await shot(page, "automation--local-programs");
      });

      test("security, trusted hosts", async ({ page }) => {
        await boot(page, theme, "trusted-hosts", {
          answers: {
            ssh_trust_list: [
              { host: "build.example.com:22", fingerprints: ["SHA256:Qm9vdHN0cmFwIGtleSBvbmU"] },
            ],
          },
        });
        await page.locator(id("ssh-trust-host")).waitFor();
        await shot(page, "security--trusted-hosts");
      });

      test("security, saved connection passwords", async ({ page }) => {
        await boot(page, theme, "security", {
          ...KEYCHAIN,
          answers: {
            list_saved_secret_owners: [
              { ownerId: "c-bastion", name: "Bastion", kinds: ["keyPassphrase", "field"] },
              { ownerId: "c-prod-db", name: "Prod database", kinds: ["password"] },
              {
                ownerId: "connection-file:0f9e8d7c-1111-4222-8333-444455556666:c-build",
                name: "Build server (team-connections.json)",
                kinds: ["password"],
              },
              // Leftovers (#9321): grouped at the end, each told apart by its short id.
              { ownerId: "5d41402a-bc4b-4a76-b971-9d911017c592", name: null, kinds: ["password"] },
              { ownerId: "7215ee9c-7d9d-4229-a9e3-1b0e7d0f2c1a", name: null, kinds: ["password"] },
              { ownerId: "embedded-server:srv-old:ftp", name: null, kinds: ["password"] },
            ],
          },
        });
        const section = page.locator(id("saved-connection-secrets"));
        await page.locator(id("saved-connection-secrets-list")).waitFor();
        await expect(page.locator(id("saved-connection-secrets-count"))).toContainText(
          "Saved for 3 connections"
        );
        await expect(page.locator(id("saved-connection-secrets-leftovers-title"))).toHaveText(
          "Not used by any connection (3)"
        );
        await section.scrollIntoViewIfNeeded();
        await shot(page, "security--saved-passwords");
      });

      test("security, saved connection passwords row menu by keyboard", async ({ page }) => {
        await boot(page, theme, "security", {
          ...KEYCHAIN,
          answers: {
            list_saved_secret_owners: [
              { ownerId: "c-bastion", name: "Bastion", kinds: ["keyPassphrase", "field"] },
              { ownerId: "c-prod-db", name: "Prod database", kinds: ["password"] },
              { ownerId: "5d41402a-bc4b-4a76-b971-9d911017c592", name: null, kinds: ["password"] },
            ],
          },
        });
        const list = page.locator(id("saved-connection-secrets-list"));
        await list.waitFor();
        // One Tab stop (#9758): the first row; the arrows move to the next.
        await page.locator(id("saved-connection-secret-c-bastion")).focus();
        await page.keyboard.press("ArrowDown");
        const row = page.locator(id("saved-connection-secret-c-prod-db"));
        await expect(row).toBeFocused();
        await expect(list.locator('[tabindex="0"]')).toHaveCount(1);
        await page.locator(id("saved-connection-secrets")).scrollIntoViewIfNeeded();
        await page.keyboard.press("Shift+F10");
        await expect(
          page.locator(id("saved-connection-secret-c-prod-db-context-menu"))
        ).toBeVisible();
        await shot(page, "security--saved-passwords-menu");
      });

      test("security, shared credentials, row menu and in use (#9755)", async ({ page }) => {
        await boot(page, theme, "security", SHARED_CREDENTIALS);
        const list = page.locator(id("shared-credentials-list"));
        await list.waitFor();
        await expect(page.locator(id("shared-credential-nc-ops"))).toContainText(
          "Used by 3 connections"
        );
        await page.locator(id("shared-credentials")).scrollIntoViewIfNeeded();
        await shot(page, "security--shared-credentials");
        const row = page.locator(id("shared-credential-nc-ops"));
        await row.focus();
        await page.keyboard.press("Shift+F10");
        await expect(page.locator(id("shared-credential-nc-ops-context-menu"))).toBeVisible();
        await shot(page, "security--shared-credentials-menu");
        await page.locator(id("shared-credential-delete-nc-ops")).click();
        const dialog = page.locator(id("shared-credential-in-use-dialog"));
        await dialog.waitFor();
        await expect(page.locator(id("confirm-delete-dialog"))).toHaveCount(0);
        await expect(dialog.locator('[data-testid^="shared-credential-user-"]')).toHaveCount(3);
        await shot(page, "security--shared-credentials-in-use", "body");
        await page.locator(id("shared-credential-in-use-close")).click();
        await expect(dialog).toHaveCount(0);
        await expect(row).toBeFocused();
      });

      test("security, new shared credential (#9756)", async ({ page }) => {
        await boot(page, theme, "security", SHARED_CREDENTIALS);
        await page.locator(id("shared-credentials-create")).click();
        await page.locator(id("shared-credential-dialog-title")).waitFor();
        await expect(page.locator(id("shared-credential-submit-reason"))).toHaveText(
          "Enter a name."
        );
        await shot(page, "security--shared-credential-new", "body");
        await page.locator(id("shared-credential-name")).fill("ops TEAM password");
        await expect(page.locator(id("shared-credential-name-error"))).toHaveText(
          "A shared credential named “ops TEAM password” already exists."
        );
        await shot(page, "security--shared-credential-name-taken", "body");
      });

      test("security, trusted hosts populated", async ({ page }) => {
        await boot(page, theme, "trusted-hosts", { answers: { ssh_trust_list: TRUSTED_HOSTS } });
        await expect(page.locator(id("ssh-trust-host"))).toHaveCount(TRUSTED_HOSTS.length);
        await expect(page.locator(id("ssh-trust-known-hosts-note"))).toContainText(
          "~/.ssh/known_hosts"
        );
        // Every key with recorded details shows them; the legacy key has none.
        await expect(page.locator(id("ssh-trust-key-detail"))).toHaveCount(4);
        // The glyph the host-key prompt drew, beside every key (#8648).
        await expect(page.locator(id("ssh-trust-fingerprint-glyph"))).toHaveCount(5);
        await expect(page.locator(id("ssh-trust-filter"))).toHaveCount(0);
        await shot(page, "security--trusted-hosts-populated");
      });

      test("security, trusted hosts forgot with undo", async ({ page }) => {
        await boot(page, theme, "trusted-hosts", {
          answers: { ssh_trust_list: TRUSTED_HOSTS, ssh_trust_forget: true },
        });
        await expect(page.locator(id("ssh-trust-fingerprint-copy"))).toHaveCount(5);
        await page
          .getByRole("button", {
            name: "Forget host key SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU for build.example.com:22",
          })
          .click();
        const toast = page.locator(id("ssh-trust-forget-toast"));
        await expect(toast).toContainText("Forgot the host key of build.example.com:22");
        await expect(page.locator(id("ssh-trust-forget-toast-undo"))).toBeVisible();
        await shot(page, "security--trusted-hosts-forgot");
      });

      test("security, trusted hosts filtered", async ({ page }) => {
        await boot(page, theme, "trusted-hosts", {
          answers: { ssh_trust_list: MANY_TRUSTED_HOSTS },
        });
        await page.locator(id("ssh-trust-filter")).fill("build");
        await expect(page.locator(id("ssh-trust-host"))).toHaveCount(1);
        await shot(page, "security--trusted-hosts-filtered");
      });

      test("security, trusted RDP certificates", async ({ page }) => {
        await boot(page, theme, "trusted-hosts", {
          answers: { rdp_trust_list: RDP_TRUSTED_HOSTS },
        });
        const section = page.locator(id("settings-rdp-trust"));
        await expect(page.locator(id("rdp-trust-host"))).toHaveCount(RDP_TRUSTED_HOSTS.length);
        // The same list as SSH (#8648): a glyph beside every certificate.
        await expect(page.locator(id("rdp-trust-fingerprint-glyph"))).toHaveCount(3);
        // A detail line under each certificate with recorded details (#8656).
        await expect(page.locator(id("rdp-trust-key-detail"))).toHaveCount(2);
        await section.scrollIntoViewIfNeeded();
        await shot(page, "security--trusted-hosts-rdp");
      });

      test("security and data", async ({ page }) => {
        await boot(page, theme, "security", KEYCHAIN);
        const section = page.locator(id("password-backup"));
        await expect(page.locator(id("password-backup-open"))).toBeVisible();
        await section.scrollIntoViewIfNeeded();
        await shot(page, "security--password-backup");
        await page.locator(id("password-backup-open")).click();
        await page.locator(id("older-password-import")).waitFor();
        await shot(page, "data--backup");
        await open(page, "import");
        // Each importer's hint is what was found plus one line; details sit behind "?" (#8704).
        for (const row of ["mobaxterm", "putty", "ssh-config", "inventory"]) {
          await expect(
            page.locator(`${id(`import-migration-${row}`)} .import-migration__line`),
            row
          ).toHaveCount(1);
        }
        // Your preferences move from here too (#8914).
        for (const row of ["settings-only", "shortcuts", "themes"]) {
          await expect(page.locator(id(`import-migration-${row}`)), row).toBeVisible();
        }
        await shot(page, "data--import");
        await page.locator(id("import-migration-putty-help")).click();
        await expect(page.locator(id("import-migration-putty-help-content"))).toContainText(
          ".reg file"
        );
        await shot(page, "data--import-help");
      });

      test("backup and the older export", async ({ page }) => {
        await boot(page, theme, "backup", BACKUP);
        await page.locator(id("backup-export-btn")).click();
        await page.locator(id("backup-export-sections")).waitFor();
        await shot(page, "data--backup-dialog", "body");
        // The passphrase step: the blocked "Save without a passphrase" reads as
        // unavailable, label and box together, with its reason (#8061).
        await page.locator(id("backup-export-next")).click();
        await expect(page.locator(id("backup-export-plain"))).toBeDisabled();
        await expect(page.locator(id("backup-export-plain-detail"))).toBeVisible();
        await shot(page, "data--backup-passphrase", "body");
        await page.keyboard.press("Escape");
        await expect(page.locator(id("backup-export-plain"))).toHaveCount(0);
        await page.locator(id("older-password-import-btn")).click();
        await page.locator(id("vault-import-choose-file")).click();
        await expect(page.locator(id("vault-import-file-name"))).toHaveText(
          "credential-vault.json"
        );
        await page.locator(id("vault-import-passphrase")).fill("correct horse battery");
        await shot(page, "data--older-export-pick", "body");
        await page.locator(id("vault-import-preview")).click();
        await page.locator(id("vault-import-preview-panel")).waitFor();
        // Restore is the next step, not already done: no carried-over success flash (#8403).
        const restore = page.locator(id("vault-import-submit"));
        await expect(restore).toHaveClass(/ui-btn--primary/);
        await expect(restore).not.toHaveClass(/ui-btn--success/);
        await shot(page, "data--older-export-preview", "body");
        // The shared conflict choice (#8702): the names and, on "Use the
        // versions in the file", what that replaces.
        await page.locator(id("vault-import-conflicts-names")).locator("summary").click();
        await page.locator(id("vault-import-conflicts-overwrite")).click();
        await expect(page.locator(id("vault-import-conflicts-warning"))).toBeVisible();
        await shot(page, "data--older-export-overwrite", "body");
      });

      test("portable mode and the terminal font", async ({ page }) => {
        await boot(page, theme, "portable");
        // In the compact strip Portable mode sits in the More menu (#6389).
        const portable = page.locator(id("settings-nav-portable"));
        if ((await portable.getAttribute("data-nav-overflow")) !== "true")
          await portable.scrollIntoViewIfNeeded();
        await shot(page, "advanced--portable");
        await open(page, "terminal");
        await page.locator(id("settings-terminal-font-link")).waitFor();
        await shot(page, "terminal--font-link");
      });

      test("security, storage card picked with the keyboard (#9432)", async ({ page }) => {
        await boot(page, theme, "security");
        const keychain = page.locator(id("storage-mode-os-keychain"));
        await keychain.focus();
        // Held like a real key press: Radix selects when focus lands while the arrow is down.
        await page.keyboard.press("ArrowDown", { delay: 50 });
        // The arrow only picks Master password: no set-up form, one switch button.
        await expect(page.locator(id("storage-mode-master-password"))).toHaveAttribute(
          "aria-checked",
          "true"
        );
        await expect(page.locator(id("master-password-setup"))).toHaveCount(0);
        await expect(page.locator(id("storage-mode-switch-btn"))).toHaveText(
          "Switch to Master password…"
        );
        await shot(page, "security--storage-picked");
      });

      test("security, passwords not saved", async ({ page }) => {
        await boot(page, theme, "security");
        const section = page.locator(id("password-backup"));
        await expect(page.locator(id("password-backup-unavailable"))).toBeVisible();
        await section.scrollIntoViewIfNeeded();
        await shot(page, "security--password-backup-off");
        // Backup & restore says what is missing next to the way to fix it (#6480).
        await open(page, "backup");
        await expect(page.locator(id("older-password-import-setup-storage"))).toBeVisible();
        await expect(page.locator(id("backup-restore-import-link"))).toBeVisible();
        await shot(page, "data--backup-off");
      });

      test("row actions sit in one place on every page (#8056)", async ({ page }) => {
        await boot(page, theme, "general");
        await page.locator(id("settings-report-problem")).scrollIntoViewIfNeeded();
        await shot(page, "general--row-actions");
        await boot(page, theme, "security", BACKUP);
        await page.locator(id("change-master-password-btn")).scrollIntoViewIfNeeded();
        await expect(page.locator(id("password-lock-now-btn"))).toBeVisible();
        await shot(page, "security--row-actions");
        await boot(page, theme, "appearance");
        await page.locator(id("appearance-theme-new")).scrollIntoViewIfNeeded();
        await expect(page.locator(id("appearance-theme-new"))).toHaveText("New theme…");
        await shot(page, "appearance--row-actions");
        await open(page, "updates");
        await page.locator(id("update-copy-build-info")).scrollIntoViewIfNeeded();
        await shot(page, "updates--row-actions");
      });

      test("change master password: the shared new-password fields (#8645)", async ({ page }) => {
        await boot(page, theme, "security", BACKUP);
        await page.locator(id("change-master-password-btn")).click();
        const dialog = page.locator(id("change-password-dialog"));
        await dialog.waitFor();
        await expect(page.locator(id("change-master-password-warning"))).toBeVisible();
        await page.locator(id("change-master-password-current")).fill("old master pw");
        await page.locator(id("change-master-password-input")).fill("short");
        await page.locator(id("change-master-password-confirm-input")).fill("shx");
        await expect(page.locator(id("change-master-password-hint"))).toHaveText(
          "3 more characters needed (at least 8)."
        );
        await expect(page.locator(id("change-master-password-mismatch"))).toHaveText(
          "Passwords do not match."
        );
        await dialog.scrollIntoViewIfNeeded();
        await shot(page, "security--change-master-password");
        // The shared strength meter rates it once the minimum is met (#9317).
        await page.locator(id("change-master-password-input")).fill("Password1");
        await page.locator(id("change-master-password-confirm-input")).fill("Password1");
        await expect(page.locator(id("change-master-password-strength"))).toHaveAttribute(
          "data-strength",
          "weak"
        );
        await dialog.scrollIntoViewIfNeeded();
        await shot(page, "security--change-master-password-strength");
      });

      test("default markers on selects and switches (#7893)", async ({ page }) => {
        await boot(page, theme, "terminal");
        await expect(page.locator(id("settings-cursor-style-default"))).toHaveText("Default");
        await expect(page.locator(id("settings-cursor-blink-default"))).toHaveText("Default");
        await page.locator(id("settings-cursor-style")).scrollIntoViewIfNeeded();
        await shot(page, "terminal--defaults");
        await open(page, "general");
        await expect(page.locator(id("settings-default-shell-default"))).toHaveText("Default");
        await expect(page.locator(id("settings-file-log-level-default"))).toBeAttached();
        await shot(page, "general--defaults");
      });

      test("reset on changed selects and switches (#7893)", async ({ page }) => {
        await boot(page, theme, "terminal", {
          settingsOverrides: { cursorStyle: "bar", cursorBlink: false, defaultLineEnding: "lf" },
        });
        for (const field of ["cursor-style", "cursor-blink", "line-ending"]) {
          await expect(page.locator(id(`settings-${field}-reset`))).toHaveText("Reset to default");
        }
        await expect(page.locator(id("settings-right-click-behavior-default"))).toHaveText(
          "Default"
        );
        await page.locator(id("settings-cursor-style")).scrollIntoViewIfNeeded();
        await shot(page, "terminal--changed");
      });

      test("default shell: other shell by its path (#7896)", async ({ page }) => {
        await boot(page, theme, "general", {
          settingsOverrides: {
            defaultShell: "custom",
            defaultCustomShellPath: "/opt/local/bin/tcsh",
          },
          answers: { check_custom_shell_path: null },
        });
        await expect(page.locator(id("settings-default-shell"))).toContainText("Other shell…");
        await expect(page.locator(id("settings-default-shell-path"))).toHaveValue(
          "/opt/local/bin/tcsh"
        );
        await expect(page.locator(id("settings-default-shell-path-hint"))).toContainText(
          "The program New terminal opens."
        );
        await shot(page, "general--other-shell");
      });

      test("default shell: other shell path not found (#7896)", async ({ page }) => {
        await boot(page, theme, "general", {
          settingsOverrides: {
            defaultShell: "custom",
            defaultCustomShellPath: "/opt/local/bin/tcsh",
          },
          answers: { check_custom_shell_path: "notFound" },
        });
        await expect(page.locator(id("settings-default-shell-path-hint"))).toHaveText(
          "The shell program /opt/local/bin/tcsh was not found. New terminal cannot open it."
        );
        // Saved but flagged: one tone, amber, and no red invalid border (#8240).
        const input = page.locator(id("settings-default-shell-path"));
        await expect(input).not.toHaveAttribute("aria-invalid", /.*/);
        const tone = await page.evaluate(meaningTone, {
          selector: `${id("settings-default-shell-path-hint")} svg`,
        });
        expect(tone.color).toBe(tone.warning);
        const border = await input.evaluate((el) => getComputedStyle(el).borderTopColor);
        expect(border).not.toBe(tone.error);
        await shot(page, "general--other-shell-missing");
      });

      test("plugin catalog: a badge that holds an install back (#8239)", async ({ page }) => {
        const entry = (id: string, name: string, minHostAbi: string, native: boolean) => ({
          id,
          name,
          description: `${name} for the visual check`,
          author: "Visual",
          version: "1.2.0",
          minHostAbi,
          native,
          toolchain: native ? { rustc: "1.90.0 (abc)", panicStrategy: "unwind" } : undefined,
          packages: [{ platforms: ["any"], url: `https://e.com/${id}`, sha256: "a".repeat(64) }],
        });
        await boot(page, theme, "plugins", {
          answers: {
            fetch_plugin_index: {
              url: "https://plugins.example.com/index.json",
              isDefault: true,
              signature: "verified",
              entries: [
                {
                  entry: entry("serial-tools", "Serial Tools", "1.0", false),
                  abiCompatible: true,
                  hostAbi: "1.1",
                  platformSupported: true,
                  hostPlatform: "aarch64-apple-darwin",
                  toolchain: "notApplicable",
                  installStatus: "notInstalled",
                  installable: true,
                },
                {
                  entry: entry("kube-native", "Kubernetes Native", "2.0", true),
                  abiCompatible: false,
                  hostAbi: "1.1",
                  platformSupported: true,
                  hostPlatform: "aarch64-apple-darwin",
                  toolchain: "mismatch",
                  installStatus: "notInstalled",
                  installable: false,
                  blockedReason:
                    "Needs a newer termiHub (plugin interface 2.0; this termiHub has 1.1). Update termiHub to install it.",
                },
              ],
            },
          },
        });
        await page.locator(id("plugin-catalog-load")).click();
        const badge = page.locator(id("plugin-catalog-abi-kube-native"));
        await expect(badge).toHaveAttribute("data-tone", "blocked");
        // Plain words, and a fitting entry draws no compatibility chips (#9849).
        await expect(badge).toHaveText("Needs a newer termiHub");
        await expect(page.locator(id("plugin-catalog-abi-serial-tools"))).toHaveCount(0);
        await expect(page.locator(id("plugin-catalog-platform-serial-tools"))).toHaveCount(0);
        // The sidebar Blocked mark's amber "no" sign, not a failure's red.
        const tone = await page.evaluate(meaningTone, {
          selector: `${id("plugin-catalog-abi-kube-native")} svg.lucide-ban`,
        });
        expect(tone.color).toBe(tone.warning);
        // One cause, one badge and one next step, no "ABI" jargon (#9949).
        await expect(page.locator(id("plugin-catalog-toolchain-kube-native"))).toHaveCount(0);
        await expect(page.locator(id("plugin-catalog-blocked-kube-native"))).toHaveText(
          "Update termiHub to install it. Check for updates"
        );
        // One click to the update check, in the shared inline link look (#9975).
        await expect(page.locator(id("plugin-catalog-check-updates-kube-native"))).toHaveClass(
          /ui-field-link/
        );
        await page.locator(id("plugin-catalog-entry-kube-native")).scrollIntoViewIfNeeded();
        await shot(page, "general--plugin-catalog-blocked");
        // The badge explains itself in the shared Tooltip on keyboard focus (#9849).
        await badge.focus();
        await expect(page.getByRole("tooltip")).toContainText("needs a newer version of termiHub");
        await shot(page, "general--plugin-catalog-blocked-tooltip");
      });

      test("default markers on the remaining pages (#7897)", async ({ page }) => {
        await boot(page, theme, "safety-prompts");
        for (const field of ["confirm-close-background-tab", "warn-multi-line-paste"]) {
          await expect(page.locator(id(`settings-${field}-default`))).toHaveText("Default");
        }
        await shot(page, "safety--defaults");
      });

      test("reset on the remaining pages (#7897)", async ({ page }) => {
        await boot(page, theme, "safety-prompts", {
          settingsOverrides: {
            confirmCloseBackgroundTab: true,
            warnMultiLinePaste: false,
            confirmUndoableDelete: false,
            provideXServerAutomatically: true,
            stopXServerWhenIdle: false,
            updates: { autoCheck: false },
          },
        });
        for (const field of [
          "confirm-close-background-tab",
          "warn-multi-line-paste",
          "confirm-undoable-delete",
        ]) {
          await expect(page.locator(id(`settings-${field}-reset`))).toHaveText("Reset to default");
        }
        // The opt-in background-tab prompt shows switched on, beside the other
        // close prompts (#10214).
        const backgroundTab = page.locator(id("settings-confirm-close-background-tab"));
        await expect(backgroundTab).toHaveAttribute("aria-checked", "true");
        await page.locator(id("settings-warn-multi-line-paste")).scrollIntoViewIfNeeded();
        await expect(backgroundTab).toBeInViewport();
        await shot(page, "safety--changed");
        const toggle = page.locator(id("settings-navgroup-advanced-toggle"));
        if (await toggle.isVisible()) await toggle.click();
        await open(page, "x-server");
        await expect(page.locator(id("settings-stop-x-server-idle-reset"))).toHaveText(
          "Reset to default"
        );
        await shot(page, "x-server--changed");
        await open(page, "updates");
        await expect(page.locator(id("update-auto-check-reset"))).toHaveText("Reset to default");
        await page.locator(id("update-auto-check")).scrollIntoViewIfNeeded();
        await shot(page, "updates--changed");
      });

      test("connections that keep their own value (#7894)", async ({ page }) => {
        await boot(page, theme, "appearance", CONNECTION_OVERRIDES);
        await expect(page.locator(id("connection-override-fontSize"))).toContainText(
          "3 connections use their own font size and keep it."
        );
        await page.locator(id("connection-override-toggle-fontSize")).click();
        await expect(page.locator(`${id("connection-override-list-fontSize")} button`)).toHaveCount(
          3
        );
        await expect(page.locator(id("connection-override-lineHeight"))).toContainText(
          "2 connections use their own line height and keep it."
        );
        await page.locator(id("connection-override-fontSize")).scrollIntoViewIfNeeded();
        await shot(page, "appearance--connection-overrides");
        await open(page, "terminal");
        await expect(page.locator(id("connection-override-lineEnding"))).toContainText(
          "2 connections use their own line ending and keep it."
        );
        await page.locator(id("connection-override-cursorStyle")).scrollIntoViewIfNeeded();
        await shot(page, "terminal--connection-overrides");
      });

      test("System leads the theme list (#8720)", async ({ page }) => {
        await boot(page, theme, "appearance");
        await page.locator(id("appearance-theme-select")).click();
        const options = page.getByRole("option");
        await expect(options.first()).toHaveText("System (dark or light)");
        await shot(page, "appearance--theme-list");
      });

      test("Appearance points to Interface size (#8720)", async ({ page }) => {
        await boot(page, theme, "appearance");
        const link = page.locator(id("settings-appearance-zoom-link"));
        await expect(page.locator(id("settings-appearance-zoom-link-line"))).toContainText(
          "Interface size is under Accessibility."
        );
        await link.scrollIntoViewIfNeeded();
        await shot(page, "appearance--zoom-link");
        await link.click();
        await expect(page.locator(id("settings-interface-zoom-hint"))).toBeVisible();
      });

      test("opened override names are one link per row (#8453)", async ({ page }) => {
        await boot(page, theme, "appearance", CONNECTION_OVERRIDES);
        await page.locator(id("connection-override-toggle-fontSize")).click();
        const links = page.locator(`${id("connection-override-list-fontSize")} li > button`);
        await expect(links).toHaveCount(3);
        const tops: number[] = [];
        for (const link of await links.all()) {
          await expect(link).toHaveClass(/ui-btn--link/);
          tops.push((await link.boundingBox())!.y);
        }
        // One name per row: every link starts below the one before it.
        for (let i = 1; i < tops.length; i++) expect(tops[i]).toBeGreaterThan(tops[i - 1]);
      });

      test("links to another settings page share one look (#8077)", async ({ page }) => {
        /** The computed look of one cross-page link: colour, underline, chevron. */
        async function look(testId: string): Promise<string> {
          const link = page.locator(id(testId));
          await link.scrollIntoViewIfNeeded();
          await expect(link).toHaveClass(/settings-page-link/);
          await expect(link.locator("svg.lucide-chevron-right")).toHaveCount(1);
          return link.evaluate((el) => {
            const cs = getComputedStyle(el);
            return [cs.color, cs.textDecorationLine, cs.backgroundColor, cs.fontSize].join(" | ");
          });
        }
        await boot(page, theme, "connection-defaults");
        const xServer = await look("settings-default-x11-xserver-link");
        await shot(page, "connections--x-server-link");
        const looks = [xServer];
        for (const [category, testId] of [
          ["terminal", "settings-terminal-font-link"],
          ["backup", "backup-restore-import-link"],
          ["accessibility", "settings-a11y-text-size-link"],
          ["appearance", "settings-appearance-zoom-link"],
          ["import", "import-migration-backup-link"],
        ] as const) {
          await open(page, category);
          looks.push(await look(testId));
        }
        expect(xServer).toContain("underline");
        expect(new Set(looks).size, looks.join("\n")).toBe(1);
      });

      test("Interface size keeps a one-line hint (#10213)", async ({ page }) => {
        await boot(page, theme, "accessibility");
        const hint = page.locator(id("settings-interface-zoom-hint"));
        await hint.scrollIntoViewIfNeeded();
        await expect(hint).toHaveText("Zoom for the whole window, from 50 to 300 %.");
        const lineHeight = await hint.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
        expect((await hint.boundingBox())!.height).toBeLessThan(lineHeight * 1.5);
        await expect(page.locator(id("settings-a11y-text-size-link"))).toBeInViewport();
        await shot(page, "accessibility--size");
      });

      test("accessibility, editor and keyboard", async ({ page }) => {
        await boot(page, theme, "accessibility");
        await page.locator(id("settings-a11y-cursor-blink")).waitFor();
        await expect(page.locator(id("settings-a11y-text-size-link"))).toContainText(
          "Appearance settings"
        );
        await shot(page, "accessibility--page");
        await open(page, "editor");
        await shot(page, "editor--page");
        await open(page, "keyboard");
        // An unbound row is as tall as a bound one with its Clear button, and
        // upright like every other row (#8454).
        const unbound = page.locator("[data-unbound='true']").first();
        const clear = page.locator("[data-testid^='keybinding-unbind-']").first();
        const [unboundBox, clearBox] = [await unbound.boundingBox(), await clear.boundingBox()];
        expect(unboundBox && clearBox && Math.abs(unboundBox.height - clearBox.height)).toBe(0);
        await expect(unbound).toHaveCSS("font-style", "normal");
        // It says the overlay's "Not set" in the UI font, not a key (#8538).
        const unset = unbound.locator(".unset-shortcut");
        await expect(unset).toHaveText("Not set");
        await expect(unset).not.toHaveCSS("font-family", /monospace/);
        // The table's search is labelled and sits apart from the Settings
        // search, at every window size (#8538).
        const label = page.locator(id("keyboard-settings-search-label"));
        await expect(label).toHaveText("Find a shortcut by name or key");
        await expect(label).toBeVisible();
        const settingsSearch = await page
          .locator(`${PANEL} [aria-label="Search settings"]`)
          .boundingBox();
        const shortcutSearch = await page.locator(id("keyboard-settings-search")).boundingBox();
        expect(settingsSearch && shortcutSearch).toBeTruthy();
        expect(shortcutSearch!.y - (settingsSearch!.y + settingsSearch!.height)).toBeGreaterThan(
          80
        );
        // The page actions sit at the top, above the search and the rows
        // (#8913, #8985, #9778).
        await expect(page.locator(id("keyboard-settings-import-json"))).toBeInViewport();
        await expect(page.locator(id("keyboard-settings-export-json"))).toBeInViewport();
        await shot(page, "keyboard--page");
        // The search row sits right on the table and stays pinned while the
        // rows scroll under it, so a search shows its rows under the field at
        // every window size (#9778).
        const searchBar = page.locator(id("keyboard-settings-search-bar"));
        await page.locator(id("keyboard-settings-search")).fill("terminal");
        const rows = page.locator(`${PANEL} [data-testid^='keybinding-row-']`);
        await expect(rows.first()).toBeInViewport();
        const [barBox, rowBox] = [await searchBar.boundingBox(), await rows.first().boundingBox()];
        expect(rowBox!.y - (barBox!.y + barBox!.height)).toBeLessThan(80);
        await expect(page.locator(id("keyboard-settings-changed-only"))).toBeInViewport();
        await rows.last().scrollIntoViewIfNeeded();
        await expect(page.locator(id("keyboard-settings-search"))).toBeInViewport();
        await expect(page.locator(id("keyboard-settings-changed-only"))).toBeInViewport();
        // "Not set" sits beside it, on the same row (#9775).
        await expect(page.locator(id("keyboard-settings-unset-only"))).toBeInViewport();
        await shot(page, "keyboard--search-pinned");
      });

      test("keyboard Not set lists only the shortcuts with no key (#9775)", async ({ page }) => {
        await boot(page, theme, "keyboard");
        const chip = page.locator(id("keyboard-settings-unset-only"));
        await expect(chip).toHaveText(/^Not set · \d+$/);
        await chip.click();
        await expect(chip).toHaveAttribute("aria-pressed", "true");
        await expect(page.locator(id("keybinding-row-new-connection"))).toBeVisible();
        await expect(page.locator(id("keybinding-row-toggle-sidebar"))).toHaveCount(0);
        await expect(page.locator(id("keyboard-settings-group-title-connections"))).toHaveText(
          "Connections"
        );
        await shot(page, "keyboard--unset-only");
      });

      test("keyboard reset to default offers Undo (#9141)", async ({ page }) => {
        await boot(page, theme, "keyboard");
        await page.locator(id("keyboard-settings-search")).fill("Toggle sidebar");
        await page.locator(id("keybinding-unbind-toggle-sidebar")).click();
        await page.locator(id("keybinding-reset-toggle-sidebar")).click();
        const toast = page.locator(id("keybinding-reset-toast"));
        await expect(toast).toContainText("Toggle sidebar shortcut reset to");
        await expect(page.locator(id("keybinding-reset-toast-undo"))).toBeVisible();
        // The reset button is gone; focus is back on the row's binding.
        await expect(page.locator(id("keybinding-binding-toggle-sidebar"))).toBeFocused();
        await shot(page, "keyboard--reset-undo");
      });

      test("keyboard recording a shortcut (#8406)", async ({ page }) => {
        await boot(page, theme, "keyboard");
        await page.locator(id("keybinding-change-open-settings")).click();
        const hint = page.locator(id("keybinding-recording-hint-open-settings"));
        await expect(hint).toBeVisible();
        await expect(page.locator(id("keybinding-cancel-open-settings"))).toBeVisible();
        await hint.scrollIntoViewIfNeeded();
        await shot(page, "keyboard--recording");
      });

      test("keyboard recording a key another action has (#5842)", async ({ page }) => {
        await boot(page, theme, "keyboard");
        await page.locator(id("keybinding-change-open-settings")).click();
        await page.keyboard.press("Control+Shift+B");
        const notice = page.locator(`${PANEL} ${id("keyboard-settings-conflict")}`);
        await expect(notice).toContainText("Toggle sidebar");
        await expect(page.locator(id("keybinding-conflict-reassign"))).toHaveText("Reassign");
        await expect(page.locator(id("keybinding-conflict-show"))).toHaveText(
          "Show “Toggle sidebar”"
        );
        await notice.scrollIntoViewIfNeeded();
        await shot(page, "keyboard--taken");
      });

      test("keyboard recording a key an automation's hotkey has (#9142)", async ({ page }) => {
        await boot(page, theme, "keyboard");
        await page.evaluate(() => {
          const store = window.__visual.store as unknown as {
            setState(state: Record<string, unknown>): void;
          };
          store.setState({
            automations: [
              {
                id: "hk-nginx",
                name: "Restart nginx",
                tags: [],
                steps: [],
                triggers: [{ kind: "hotkey", binding: "Ctrl+Alt+K" }],
                createdAt: "",
                updatedAt: "",
              },
            ],
          });
        });
        await page.locator(id("keybinding-change-open-settings")).click();
        await page.keyboard.press("Control+Alt+K");
        const notice = page.locator(`${PANEL} ${id("keyboard-settings-conflict")}`);
        await expect(notice).toContainText("Restart nginx");
        await expect(page.locator(id("keybinding-conflict-show"))).toHaveText(
          "Show “Restart nginx”"
        );
        await notice.scrollIntoViewIfNeeded();
        await shot(page, "keyboard--taken-automation");
      });

      test("keyboard reset to a default another action took (#8910)", async ({ page }) => {
        // Ctrl+Tab was moved from Next tab to New terminal earlier.
        await boot(page, theme, "keyboard", {
          settingsOverrides: {
            keybindingOverrides: [
              { action: "next-tab", key: "Ctrl+Shift+J" },
              { action: "new-terminal", key: "Ctrl+Tab" },
            ],
          },
        });
        await page.locator(id("keybinding-reset-next-tab")).click();
        const notice = page.locator(`${PANEL} ${id("keyboard-settings-conflict")}`);
        await expect(notice).toContainText(
          "The default “Ctrl+Tab” is already used by “New terminal”"
        );
        await expect(page.locator(id("keybinding-conflict-reassign"))).toBeVisible();
        await notice.scrollIntoViewIfNeeded();
        await shot(page, "keyboard--reset-conflict");
      });

      test("keyboard rows that share a key (#8910)", async ({ page }) => {
        // An import or an update's new default left Open settings on Toggle sidebar's key.
        await boot(page, theme, "keyboard", {
          settingsOverrides: {
            keybindingOverrides: [{ action: "open-settings", key: "Ctrl+Shift+B" }],
          },
        });
        const note = page.locator(id("keybinding-collision-open-settings"));
        await expect(note).toContainText(
          "Also used by “Toggle sidebar”. Only “Toggle sidebar” runs."
        );
        await expect(page.locator(id("keybinding-collision-toggle-sidebar"))).toBeVisible();
        await note.scrollIntoViewIfNeeded();
        await shot(page, "keyboard--collision");
      });

      test("keyboard import preview", async ({ page }) => {
        /** A shortcuts file without a platform, so no Cmd/Ctrl offer on any runner. */
        const file = (bindings: { action: string; key: string }[]) => ({
          openFile: { path: "/tmp/shortcuts.json", text: JSON.stringify({ version: 1, bindings }) },
        });
        const confirm = page.locator(id("confirm-keybinding-import-confirm"));
        const reason = page.locator(id("confirm-keybinding-import-confirm-reason"));

        await boot(page, theme, "keyboard", file([{ action: "toggle-sidebar", key: "Alt+B" }]));
        await page.locator(id("keyboard-settings-import-json")).click();
        await page.locator(id("keybinding-import-preview")).waitFor();
        // Undo follows, so Import is a normal button, not a red one (#8986).
        await expect(confirm).toBeEnabled();
        await expect(confirm).toHaveClass(/ui-btn--primary/);
        await expect(reason).toHaveCount(0);
        await shot(page, "keyboard--import", "body");
      });

      test("keyboard import preview, nothing to change", async ({ page }) => {
        await boot(page, theme, "keyboard", {
          openFile: {
            path: "/tmp/shortcuts.json",
            text: JSON.stringify({
              version: 1,
              bindings: [{ action: "no-such-action", key: "Ctrl+Alt+z" }],
            }),
          },
        });
        await page.locator(id("keyboard-settings-import-json")).click();
        await page.locator(id("keybinding-import-preview")).waitFor();
        // Greyed out with the reason, like the backup and workspace previews (#8986).
        const confirm = page.locator(id("confirm-keybinding-import-confirm"));
        await expect(confirm).toBeDisabled();
        await expect(page.locator(id("confirm-keybinding-import-confirm-reason"))).toHaveText(
          /^Nothing would change: /
        );
        await expect(page.locator(id("confirm-keybinding-import-dialog"))).not.toContainText(
          "will be replaced"
        );
        await shot(page, "keyboard--import-nothing", "body");
      });

      test.describe("a core setting's failed save (#7135, #9431)", () => {
        // The failure toast with its Retry is what this state shows.
        test.use({ failureToastInShots: true });

        test("general switch Not saved with Retry", async ({ page }) => {
          await boot(page, theme, "general");
          const toggle = page.locator(id("settings-experimental-features"));
          await toggle.scrollIntoViewIfNeeded();
          // The next save fails, as the backend's does when settings.json is read-only.
          await page.evaluate(() => {
            const scenario = (window.__VISUAL_SCENARIO__ ??= {});
            scenario.rejects = {
              ...scenario.rejects,
              save_settings: "Permission denied (os error 13)",
            };
          });
          await toggle.click();
          await expect(page.locator(id("settings-not-saved-mark"))).toBeVisible();
          const toast = page.locator("[data-sonner-toast][data-type=error]");
          await expect(toast).toBeVisible();
          await expect(toast.getByRole("button", { name: "Retry" })).toBeVisible();
          await shot(page, "general--not-saved", PANEL, { failureToast: true });
        });
      });

      test("search", async ({ page }) => {
        await boot(page, theme, "general", KEYCHAIN);
        const search = page.locator(`${PANEL} [aria-label="Search settings"]`);
        await search.fill("vault");
        await page.locator(id("password-backup")).waitFor();
        await shot(page, "search--old-name");
        await search.fill("advanced");
        await page.locator(id("schedules-settings")).waitFor();
        // Best match first (#8404): the Advanced group, not Plugins.
        await expect(
          page.locator("[data-testid^='settings-result-path-']").first()
        ).toHaveAttribute("data-testid", "settings-result-path-x-server");
        await shot(page, "search--advanced");
        await search.fill("default user");
        await page.locator(id("settings-default-user")).waitFor();
        await shot(page, "search--ssh-default");
        await search.fill("host key");
        await page.locator(id("settings-ssh-trust")).waitFor();
        await expect(page.locator(id("settings-result-path-trusted-hosts"))).toContainText(
          "Trusted hosts"
        );
        // Only the matching Stored data row, not the whole Backup page (#8404).
        await expect(page.locator(id("backup-export-btn"))).toHaveCount(0);
        await shot(page, "search--host-key");
        // A key search hands over to Keyboard with the search kept (#9143).
        await search.fill("ctrl shift w");
        const findKey = page.locator(id("settings-shortcut-results-find-key"));
        await expect(findKey).toHaveText("Find ‘Ctrl+Shift+W’ in Keyboard shortcuts");
        await expect(page.locator(id("settings-no-results"))).toHaveCount(0);
        await shot(page, "search--key");
        await findKey.click();
        await expect(page.locator(id("keyboard-settings-search"))).toHaveValue("ctrl shift w");
        await expect(page.locator("[data-testid^='keybinding-row-']").first()).toBeVisible();
        await shot(page, "keyboard--key-search");
      });

      test("search, changed settings (#7920)", async ({ page }) => {
        await boot(page, theme, "general", {
          settingsOverrides: { cursorBlink: false, fontSize: 16, theme: "light" },
        });
        const search = page.locator(`${PANEL} [aria-label="Search settings"]`);
        await search.fill("changed");
        await expect(page.locator(id("settings-font-size-reset"))).toHaveText("Reset to default");
        await expect(page.locator(id("settings-cursor-blink-reset"))).toBeVisible();
        await expect(page.locator(`${PANEL} .settings-default-marker__tag`)).toHaveCount(0);
        await shot(page, "search--changed");
      });

      test("search, nothing changed (#7920)", async ({ page }) => {
        // The harness turns experimental features on; back to the default.
        await boot(page, theme, "general", {
          settingsOverrides: { experimentalFeaturesEnabled: false },
        });
        await page.locator(`${PANEL} [aria-label="Search settings"]`).fill("changed");
        await expect(page.locator(id("settings-no-results"))).toContainText(
          "Every setting is at its default."
        );
        await shot(page, "search--changed-none");
      });
    });
  }
}
