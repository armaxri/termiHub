/**
 * #6699: on a host-key or certificate trust prompt every fingerprint is shown
 * in full. A fingerprint cut at the right edge on a group boundary looks
 * complete, so on a possible man-in-the-middle screen the user would compare
 * half a key. At 800x600 and 1280x800 this checks, for the changed SSH key
 * (old and new fingerprint), the first-contact SSH key and the changed RDP
 * certificate (old and new fingerprint, #6792):
 *
 * - the fingerprint text is the full value and nothing of it scrolls or is
 *   clipped: every piece lies inside its box, the box inside the dialog;
 * - the copy button sits outside the box, at least 6 px away;
 * - Reject is set apart from the accepts by a wider gap than the accepts
 *   have between them, and has focus.
 *
 * The #7755/#7768/#7769 states are shot too (#7819): an old key recorded in
 * known_hosts (the "Replace trusted key…" button, #8252), a host known only
 * under another key type, and the certificate-authority notice. The
 * confirmation before termiHub replaces the old known_hosts key shows the host
 * and port, both fingerprints and the file in full (#8252); when the file
 * cannot be changed it shows the reason and the copyable `ssh-keygen -R`
 * command, which must fit in the dialog, and an `@revoked` line for the host
 * blocks the replace with an explanation.
 *
 * The RDP certificate prompt carries the SSH prompt's aids (#10125): a changed
 * certificate offers "Replace trusted certificate" and lists what changed, and
 * first contact and a change alike have "How do I check?" with a PowerShell
 * line that must fit in the dialog.
 *
 * Runs the real app against the in-browser IPC mock; the SSH prompts arrive as
 * backend events, the RDP prompt as the session's pending prompt.
 */

import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualScenario } from "./harness/mockBackend";
import { parkPointer } from "./parkPointer";
import type { VisualHandle } from "./harness/visualHandle";
import { SCREENS } from "./surfaces";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const OLD_FP = "SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8";
const NEW_FP = "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU";
const CERT_FP =
  "sha256:3F:A9:11:0C:5B:E2:7D:48:90:AA:16:CF:02:6E:B3:58:D1:44:7A:9E:" +
  "0B:62:F5:C8:13:27:8D:EE:41:96:BC:05";
const OLD_CERT_FP =
  "sha256:A0:17:5C:E9:22:4B:D8:61:0F:93:7E:C4:38:B5:06:DA:6F:12:E0:84:" +
  "9B:3D:57:C1:F8:2A:4E:90:65:B7:13:DC";
const RDP_SESSION = "rd-hostkey-visual";
const VIEWPORTS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
] as const;

/** The smallest gap between a fingerprint box and its copy button. */
const MIN_COPY_GAP = 6;

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function boot(page: Page, scenario: VisualScenario = {}): Promise<void> {
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = s;
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator("[data-testid=sidebar]").waitFor();
}

/** Extra fields for one SSH prompt: the #7755/#7768/#7769 states (#7819). */
interface SshPromptExtra {
  port?: number;
  /** Where the old key is recorded (#7755). */
  source?: "termihub" | "knownHosts" | "both";
  /** The old key's type, e.g. `ssh-rsa` for another key type (#7768). */
  previousType?: string;
  otherKeyType?: boolean;
  certAuthority?: boolean;
}

async function sshPrompt(
  page: Page,
  changed: boolean,
  hop = false,
  extra: SshPromptExtra = {}
): Promise<void> {
  await page.evaluate(
    ([isChanged, oldFp, newFp, isHop, x]) =>
      window.__visual.emit("ssh-host-key-prompt", {
        prompt_id: "visual-hostkey",
        host: isHop ? "bastion.example.com" : "prod.example",
        port: x.port ?? 22,
        key_type: "ssh-ed25519",
        fingerprint: newFp,
        changed: isChanged,
        previous_keys: isChanged
          ? [
              {
                key_type: x.previousType ?? "ssh-ed25519",
                fingerprint: oldFp,
                ...(x.source ? { source: x.source } : {}),
              },
            ]
          : null,
        owner: null,
        connection_name: "prod",
        // #6968: a jump host's prompt says it is for a hop.
        ...(isHop ? { role: { kind: "jumpHost", index: 1, count: 2 } } : {}),
        ...(x.otherKeyType ? { other_key_type: true } : {}),
        ...(x.certAuthority ? { cert_authority: true } : {}),
      }),
    [changed, OLD_FP, NEW_FP, hop, extra] as const
  );
  await page.locator("[data-testid=ssh-hostkey-prompt]").waitFor();
  await settle(page);
}

/**
 * The fallback `ssh-keygen -R` command in the replace confirmation (#8252) is
 * shown whole, inside the dialog and the viewport, its copy button beside it.
 */
async function expectCommandFits(
  page: Page,
  command: string,
  codeId = "ssh-known-hosts-replace-command",
  dialogId = "ssh-known-hosts-replace"
) {
  await page.locator(`[data-testid=${codeId}]`).scrollIntoViewIfNeeded();
  const report = await page.evaluate(
    ([codeTestId, dialogTestId]) => {
      const code = document.querySelector<HTMLElement>(`[data-testid="${codeTestId}"]`);
      const copy = document.querySelector<HTMLElement>(`[data-testid="${codeTestId}-copy"]`);
      const dialog = document.querySelector<HTMLElement>(`[data-testid="${dialogTestId}"]`);
      if (!code || !copy || !dialog) return null;
      const c = code.getBoundingClientRect();
      const b = copy.getBoundingClientRect();
      const d = dialog.getBoundingClientRect();
      return {
        text: code.textContent,
        scrolls: code.scrollWidth > code.clientWidth + 1,
        inDialog: c.left >= d.left && c.right <= d.right && b.right <= d.right,
        inViewport: c.bottom <= window.innerHeight && b.bottom <= window.innerHeight,
        copyGap: b.left - c.right,
      };
    },
    [codeId, dialogId] as const
  );
  expect(report, "ssh-keygen command rendered").not.toBeNull();
  expect(report!.text).toBe(command);
  expect(report!.scrolls).toBe(false);
  expect(report!.inDialog).toBe(true);
  expect(report!.inViewport).toBe(true);
  expect(report!.copyGap).toBeGreaterThanOrEqual(MIN_COPY_GAP);
}

/** The replace confirmation's answers: the file and the one old key (#8252). */
const KNOWN_HOSTS_FILE = "/Users/ana/.ssh/known_hosts";
const REPLACE_PREVIEW = {
  file: KNOWN_HOSTS_FILE,
  keys: [{ key_type: "ssh-ed25519", fingerprint: OLD_FP }],
  wildcard_lines: [],
  revoked_lines: [],
  error: null,
};

/** Open "Replace trusted key…" on a changed key recorded in known_hosts. */
async function openReplaceConfirm(page: Page): Promise<void> {
  await sshPrompt(page, true, false, { port: 2222, source: "knownHosts" });
  await page.locator("[data-testid=ssh-hostkey-accept-remember]").click();
  await page.locator("[data-testid=ssh-known-hosts-replace]").waitFor();
  await expect(page.locator("[data-testid=ssh-known-hosts-replace-file]")).toHaveText(
    KNOWN_HOSTS_FILE
  );
}

/**
 * The certificate prompt the RDP session is waiting on. The backend raises it
 * as the connect returns, before the tab listens, so the tab picks it up from
 * `remote_desktop_pending_cert_prompt` (#4004). The scenario answers that
 * query, which drives the prompt without racing an emitted event against the
 * tab's subscription.
 */
const CERT_PROMPT = {
  session_id: RDP_SESSION,
  host: "desk.example",
  fingerprint: CERT_FP,
  subject: "CN=desk.example",
  changed: true,
  // Remembered by the RDP trust store for this host (#6792).
  previous_fingerprints: [OLD_CERT_FP],
};

/** First contact with the connection's own RDP host (#10125). */
const FIRST_CERT_PROMPT = {
  session_id: RDP_SESSION,
  host: "desk.example",
  fingerprint: CERT_FP,
  subject: "CN=desk.example",
  changed: false,
};

/** The RDP "How do I check?" PowerShell line (#10125), opened and fitted. */
async function expectRdpCheckFits(page: Page) {
  await page.locator("[data-testid=cert-check-summary]").click();
  const command = await page.locator("[data-testid=cert-check-command]").textContent();
  expect(command).toContain("GetPublicKey()");
  await expectCommandFits(page, command ?? "", "cert-check-command", "remote-desktop-cert-prompt");
  await parkPointer(page);
}

/**
 * The prompt for a server the session was redirected to (#8475): the
 * connection opened desk.example, which sent the session on to rdsh-07.
 */
const REDIRECT_CERT_PROMPT = {
  session_id: RDP_SESSION,
  host: "rdsh-07.corp.example",
  fingerprint: CERT_FP,
  subject: "CN=rdsh-07.corp.example",
  changed: false,
  redirected_from: "desk.example",
  redirect_hop: 1,
};

async function rdpCertPrompt(page: Page): Promise<void> {
  await page.evaluate(() => {
    const config = { type: "rdp", config: { host: "desk.example", port: 3389, username: "ana" } };
    window.__visual.store
      .getState()
      .addTab("desk.example", "rdp", config, { contentType: "remote-desktop" });
  });
  await page.locator("[data-testid=remote-desktop-cert-prompt]").waitFor();
  await settle(page);
}

/** Every fingerprint's full value is on screen, inside its box and the dialog. */
async function expectFullyVisible(page: Page, dialog: string, testId: string, value: string) {
  const report = await page.evaluate(
    ([dialogId, id]) => {
      const dd = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      const box = dd?.querySelector<HTMLElement>(".ui-trust-prompt__fingerprint");
      const modal = document.querySelector<HTMLElement>(`[data-testid="${dialogId}"]`);
      const copy = document.querySelector<HTMLElement>(`[data-testid="${id}-copy"]`);
      if (!dd || !box || !modal || !copy) return null;
      const b = box.getBoundingClientRect();
      const m = modal.getBoundingClientRect();
      const c = copy.getBoundingClientRect();
      const pieces = [...box.querySelectorAll<HTMLElement>(".ui-trust-prompt__fact-group")];
      const outside = pieces
        .filter((p) => {
          const r = p.getBoundingClientRect();
          return r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.width === 0;
        })
        .map((p) => p.textContent);
      // Any clipping ancestor up to the dialog would hide part of the value.
      const scrolls: string[] = [];
      for (let el: HTMLElement | null = box; el && el !== modal; el = el.parentElement) {
        if (el.scrollWidth > el.clientWidth + 1) scrolls.push(el.className || el.tagName);
      }
      const style = getComputedStyle(box);
      return {
        text: box.textContent,
        outside,
        scrolls,
        textOverflow: style.textOverflow,
        whiteSpace: style.whiteSpace,
        boxInDialog: b.left >= m.left && b.right <= m.right,
        dialogInViewport: m.left >= 0 && m.right <= window.innerWidth,
        copyGap: c.left - b.right,
      };
    },
    [dialog, testId] as const
  );
  expect(report, `${testId} rendered`).not.toBeNull();
  expect(report!.text).toBe(value);
  expect(report!.outside).toEqual([]);
  expect(report!.scrolls).toEqual([]);
  expect(report!.textOverflow).not.toBe("ellipsis");
  expect(report!.whiteSpace).not.toBe("nowrap");
  expect(report!.boxInDialog).toBe(true);
  expect(report!.dialogInViewport).toBe(true);
  expect(report!.copyGap).toBeGreaterThanOrEqual(MIN_COPY_GAP);
}

/** Reject has focus and a wider gap to the accepts than they have between them. */
async function expectRejectApart(page: Page, prefix: string, changed: boolean) {
  const rect = (id: string) =>
    page.locator(`[data-testid=${prefix}-${id}]`).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top };
    });
  const reject = await rect("reject");
  const once = await rect("accept-once");
  const remember = await rect("accept-remember");
  const inner = remember.left - once.right;
  const sameRow = Math.abs(reject.top - once.top) < 2;
  if (sameRow) {
    const outer = changed ? reject.left - remember.right : once.left - reject.right;
    expect(outer, "Reject is a group gap away from the accepts").toBeGreaterThanOrEqual(16);
    expect(outer).toBeGreaterThan(inner);
  }
  await expect(page.locator(`[data-testid=${prefix}-reject]`)).toBeFocused();
}

async function shoot(page: Page, testId: string, name: string, size: string) {
  await page
    .locator(`[data-testid=${testId}]`)
    .screenshot({ path: join(SCREENS, "hostkey-prompt", `${name}-${size}.png`) });
}

for (const viewport of VIEWPORTS) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`trust prompts at ${size}`, () => {
    test.use({ viewport });

    test("a changed host key shows the old and the new fingerprint in full", async ({ page }) => {
      await boot(page);
      await sshPrompt(page, true);
      await expectFullyVisible(page, "ssh-hostkey-prompt", "ssh-hostkey-prev-fingerprint", OLD_FP);
      await expectFullyVisible(page, "ssh-hostkey-prompt", "ssh-hostkey-fingerprint", NEW_FP);
      await expectRejectApart(page, "ssh-hostkey", true);
      await shoot(page, "ssh-hostkey-prompt", "ssh-changed", size);
    });

    test("an unknown host key shows its fingerprint in full", async ({ page }) => {
      await boot(page);
      await sshPrompt(page, false);
      await expectFullyVisible(page, "ssh-hostkey-prompt", "ssh-hostkey-fingerprint", NEW_FP);
      await expect(page.locator("[data-testid=ssh-hostkey-fingerprint-glyph]")).toBeVisible();
      await expectRejectApart(page, "ssh-hostkey", false);
      await shoot(page, "ssh-hostkey-prompt", "ssh-unknown", size);
    });

    test("first contact draws the unverified shield and says how to check (#8844)", async ({
      page,
    }) => {
      await boot(page);
      await sshPrompt(page, false);
      const title = page.locator("[data-testid=ssh-hostkey-prompt] .ui-trust-prompt__title");
      await expect(title.locator(".lucide-shield-question-mark")).toBeVisible();
      await expect(title.locator(".lucide-shield-check")).toHaveCount(0);
      await page.locator("[data-testid=ssh-hostkey-check-summary]").click();
      await expectCommandFits(
        page,
        "ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub",
        "ssh-hostkey-check-command",
        "ssh-hostkey-prompt"
      );
      await expectFullyVisible(page, "ssh-hostkey-prompt", "ssh-hostkey-fingerprint", NEW_FP);
      await shoot(page, "ssh-hostkey-prompt", "ssh-unknown-how-to-check", size);
    });

    test("a changed key says how to check the new key (#8844)", async ({ page }) => {
      await boot(page);
      await sshPrompt(page, true);
      await page.locator("[data-testid=ssh-hostkey-check-summary]").click();
      await expectCommandFits(
        page,
        "ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub",
        "ssh-hostkey-check-command",
        "ssh-hostkey-prompt"
      );
      await shoot(page, "ssh-hostkey-prompt", "ssh-changed-how-to-check", size);
    });

    test("a jump host's prompt says it is for a hop (#6968)", async ({ page }) => {
      await boot(page);
      await sshPrompt(page, false, true);
      await expect(page.locator("[data-testid=ssh-hostkey-role]")).toHaveText("Jump host 1 of 2");
      await expect(page.locator("[data-testid=ssh-hostkey-connection]")).toHaveText("prod");
      await expectFullyVisible(page, "ssh-hostkey-prompt", "ssh-hostkey-fingerprint", NEW_FP);
      await shoot(page, "ssh-hostkey-prompt", "ssh-unknown-jump-host", size);
    });

    test("an old key in known_hosts offers Replace trusted key… (#7819, #8252)", async ({
      page,
    }) => {
      await boot(page);
      await sshPrompt(page, true, false, { port: 2222, source: "knownHosts" });
      await expect(page.locator("[data-testid=ssh-hostkey-accept-remember]")).toHaveText(
        "Replace trusted key…"
      );
      await expect(page.locator("[data-testid=ssh-hostkey-prompt]")).toContainText(
        "asks before writing it"
      );
      await expectFullyVisible(page, "ssh-hostkey-prompt", "ssh-hostkey-prev-fingerprint", OLD_FP);
      await expectFullyVisible(page, "ssh-hostkey-prompt", "ssh-hostkey-fingerprint", NEW_FP);
      await expectRejectApart(page, "ssh-hostkey", true);
      await shoot(page, "ssh-hostkey-prompt", "ssh-changed-known-hosts", size);
    });

    test("replacing the known_hosts key asks first, naming host, keys and file (#8252)", async ({
      page,
    }) => {
      await boot(page, { answers: { ssh_known_hosts_replace_preview: REPLACE_PREVIEW } });
      await openReplaceConfirm(page);
      await expect(page.locator("[data-testid=ssh-known-hosts-replace-host]")).toHaveText(
        "[prod.example]:2222"
      );
      await expect(page.locator("[data-testid=ssh-known-hosts-replace-confirm]")).toBeEnabled();
      await expect(page.locator("[data-testid=ssh-known-hosts-replace-backup]")).toContainText(
        `${KNOWN_HOSTS_FILE}.old`
      );
      await settle(page);
      // Both fingerprints and the file in full, inside the dialog, nothing cut.
      const report = await page.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>("[data-testid=ssh-known-hosts-replace]");
        const ids = [
          "ssh-known-hosts-replace-old",
          "ssh-known-hosts-replace-new",
          "ssh-known-hosts-replace-file",
        ];
        if (!dialog) return null;
        const d = dialog.getBoundingClientRect();
        return ids.map((id) => {
          const el = document.querySelector<HTMLElement>(`[data-testid=${id}]`);
          const r = el?.getBoundingClientRect();
          return {
            id,
            text: el?.textContent ?? null,
            inside: !!r && r.left >= d.left && r.right <= d.right && r.width > 0,
            scrolls: !!el && el.scrollWidth > el.clientWidth + 1,
          };
        });
      });
      expect(report).not.toBeNull();
      expect(report!.map((r) => r.text)).toEqual([OLD_FP, NEW_FP, KNOWN_HOSTS_FILE]);
      for (const r of report!) {
        expect(r.inside, `${r.id} inside the dialog`).toBe(true);
        expect(r.scrolls, `${r.id} not cut`).toBe(false);
      }
      // The same glyph and copy as the changed-key prompt one step before (#9320).
      for (const id of ["ssh-known-hosts-replace-old", "ssh-known-hosts-replace-new"]) {
        await expect(page.locator(`[data-testid=${id}-glyph]`)).toBeVisible();
        await expect(page.locator(`[data-testid=${id}-copy]`)).toBeVisible();
      }
      await shoot(page, "ssh-known-hosts-replace", "ssh-known-hosts-replace-confirm", size);
    });

    test("a failed replace says why and shows ssh-keygen -R (#8252)", async ({ page }) => {
      await boot(page, {
        answers: {
          ssh_known_hosts_replace_preview: REPLACE_PREVIEW,
          ssh_known_hosts_replace: {
            outcome: "failed",
            file: KNOWN_HOSTS_FILE,
            reason: `termiHub could not write ${KNOWN_HOSTS_FILE}: Permission denied (os error 13). The file was not changed.`,
          },
        },
      });
      await openReplaceConfirm(page);
      await page.locator("[data-testid=ssh-known-hosts-replace-confirm]").click();
      await page.locator("[data-testid=ssh-known-hosts-replace-error]").waitFor();
      await expect(page.locator("[data-testid=ssh-known-hosts-replace-error]")).toContainText(
        "The file was not changed"
      );
      await settle(page);
      await expectCommandFits(page, "ssh-keygen -R '[prod.example]:2222'");
      await shoot(page, "ssh-known-hosts-replace", "ssh-known-hosts-replace-failed", size);
    });

    test("an @revoked line for the host blocks the replace and says why (#8252)", async ({
      page,
    }) => {
      await boot(page, {
        answers: {
          ssh_known_hosts_replace_preview: { ...REPLACE_PREVIEW, revoked_lines: [7] },
        },
      });
      await openReplaceConfirm(page);
      await expect(page.locator("[data-testid=ssh-known-hosts-replace-revoked]")).toContainText(
        "Line 7"
      );
      await expect(page.locator("[data-testid=ssh-known-hosts-replace-confirm]")).toBeDisabled();
      await settle(page);
      await shoot(page, "ssh-known-hosts-replace", "ssh-known-hosts-replace-revoked", size);
    });

    test("a host known only under another key type says so once (#7768, #7819)", async ({
      page,
    }) => {
      await boot(page);
      await sshPrompt(page, true, false, {
        source: "knownHosts",
        previousType: "ssh-rsa",
        otherKeyType: true,
      });
      // The old key's type is in its fingerprint label only, not repeated (#7860).
      await expect(page.locator("[data-testid=ssh-hostkey-prev-fingerprint-type]")).toHaveText(
        "ssh-rsa"
      );
      await expect(page.locator("[data-testid=ssh-hostkey-changes]")).toHaveText(
        "The server now presents ssh-ed25519."
      );
      await expect(page.locator("[data-testid=ssh-hostkey-accept-remember]")).toHaveText(
        "Replace trusted key…"
      );
      await expectRejectApart(page, "ssh-hostkey", true);
      await shoot(page, "ssh-hostkey-prompt", "ssh-other-key-type", size);
    });

    test("a host a known_hosts CA covers shows the certificate notice (#7769)", async ({
      page,
    }) => {
      await boot(page);
      await sshPrompt(page, false, false, { certAuthority: true });
      await expect(page.locator("[data-testid=ssh-hostkey-cert-authority]")).toBeVisible();
      await expectFullyVisible(page, "ssh-hostkey-prompt", "ssh-hostkey-fingerprint", NEW_FP);
      await expectRejectApart(page, "ssh-hostkey", false);
      await shoot(page, "ssh-hostkey-prompt", "ssh-cert-authority", size);
    });

    test("a changed RDP certificate shows the old and the new fingerprint in full", async ({
      page,
    }) => {
      await boot(page, {
        answers: {
          remote_desktop_connect: RDP_SESSION,
          remote_desktop_file_channel: { status: "notOffered" },
          remote_desktop_pending_cert_prompt: CERT_PROMPT,
        },
      });
      await rdpCertPrompt(page);
      await expectFullyVisible(
        page,
        "remote-desktop-cert-prompt",
        "cert-prev-fingerprint",
        OLD_CERT_FP
      );
      await expectFullyVisible(page, "remote-desktop-cert-prompt", "cert-fingerprint", CERT_FP);
      // The rows name the comparison, as the SSH dialog's do (#6792).
      await expect(
        page.locator("[data-testid=cert-prev-fingerprint]").locator("xpath=preceding-sibling::*[1]")
      ).toHaveText("Previously trusted");
      await expect(
        page.locator("[data-testid=cert-fingerprint]").locator("xpath=preceding-sibling::*[1]")
      ).toHaveText("Now presented");
      // The changed-key wording and what-changed list, as SSH's (#10125).
      await expect(page.locator("[data-testid=cert-accept-remember]")).toHaveText(
        "Replace trusted certificate"
      );
      await expect(page.locator("[data-testid=cert-changes]")).toHaveText(
        "The fingerprint is different from the certificate trusted before."
      );
      await expect(page.locator("[data-testid=cert-host]")).toHaveText("desk.example");
      await expectRejectApart(page, "cert", true);
      await shoot(page, "remote-desktop-cert-prompt", "rdp-cert-changed", size);
    });

    test("a changed RDP certificate says how to check it in PowerShell (#10125)", async ({
      page,
    }) => {
      await boot(page, {
        answers: {
          remote_desktop_connect: RDP_SESSION,
          remote_desktop_file_channel: { status: "notOffered" },
          remote_desktop_pending_cert_prompt: CERT_PROMPT,
        },
      });
      await rdpCertPrompt(page);
      await expectRdpCheckFits(page);
      await shoot(page, "remote-desktop-cert-prompt", "rdp-cert-changed-how-to-check", size);
    });

    test("first contact with an RDP certificate says how to check it (#10125)", async ({
      page,
    }) => {
      await boot(page, {
        answers: {
          remote_desktop_connect: RDP_SESSION,
          remote_desktop_file_channel: { status: "notOffered" },
          remote_desktop_pending_cert_prompt: FIRST_CERT_PROMPT,
        },
      });
      await rdpCertPrompt(page);
      await expect(page.locator("[data-testid=cert-accept-remember]")).toHaveText(
        "Accept for host"
      );
      await expect(page.locator("[data-testid=cert-changes]")).toHaveCount(0);
      await expectFullyVisible(page, "remote-desktop-cert-prompt", "cert-fingerprint", CERT_FP);
      await expectRejectApart(page, "cert", false);
      await parkPointer(page);
      await shoot(page, "remote-desktop-cert-prompt", "rdp-cert-unknown", size);
      await expectRdpCheckFits(page);
      await shoot(page, "remote-desktop-cert-prompt", "rdp-cert-unknown-how-to-check", size);
    });

    test("a redirect target's certificate says which server sent the session on (#8475)", async ({
      page,
    }) => {
      await boot(page, {
        answers: {
          remote_desktop_connect: RDP_SESSION,
          remote_desktop_file_channel: { status: "notOffered" },
          remote_desktop_pending_cert_prompt: REDIRECT_CERT_PROMPT,
        },
      });
      await rdpCertPrompt(page);
      await expect(
        page.locator("[data-testid=remote-desktop-cert-prompt] .ui-trust-prompt__lead")
      ).toHaveText(
        "desk.example sent you on to rdsh-07.corp.example. Its certificate is not yet trusted:"
      );
      await expect(page.locator("[data-testid=cert-host]")).toHaveText("rdsh-07.corp.example");
      await expect(page.locator("[data-testid=cert-redirected-from]")).toHaveText("desk.example");
      await expectFullyVisible(page, "remote-desktop-cert-prompt", "cert-fingerprint", CERT_FP);
      // Not yet trusted (#8844): the neutral shield, and no SSH check command.
      const certTitle = page.locator(
        "[data-testid=remote-desktop-cert-prompt] .ui-trust-prompt__title"
      );
      await expect(certTitle.locator(".lucide-shield-question-mark")).toBeVisible();
      await expect(page.locator("[data-testid=ssh-hostkey-check]")).toHaveCount(0);
      await expectRejectApart(page, "cert", false);
      await shoot(page, "remote-desktop-cert-prompt", "rdp-cert-redirect", size);
    });
  });
}
