/**
 * The SSH host-key and RDP certificate lists on Settings ▸ Trusted hosts are
 * one implementation (#8648): both render {@link TrustedIdentityList}, so both
 * get the filter, the detail line, the same remove flow and the block glyph the
 * trust prompts draw beside a fingerprint (#5862, #6699). Every behaviour is
 * checked for both list kinds, plus a source guard that neither wrapper grows
 * its own copy of the list again.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { TooltipProvider, toast } from "@/components/ui";
import { flushAsync } from "@/test/flushAsync";
// The copy button is a ui primitive: it reaches the toast module directly.
import { toast as uiToast } from "@/components/ui/Toast";
import { fingerprintGlyphSignature } from "@/components/ui/FingerprintGlyph";
import { SshTrustSettings } from "./SshTrustSettings";
import { RdpTrustSettings } from "./RdpTrustSettings";
import { TRUST_LIST_FILTER_THRESHOLD } from "./TrustedIdentityList";

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), failure: vi.fn(), info: vi.fn(() => "undo-toast") },
  };
});

const mockedInvoke = vi.mocked(invoke);

type Host = {
  host: string;
  fingerprints: string[];
  keys?: { fingerprint: string; key_type: string | null; added_at: string | null }[];
};

const KINDS = [
  {
    kind: "ssh",
    Component: SshTrustSettings,
    port: 22,
    fp: (i: number) => `SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY${i}`,
    noun: "host key",
    // Two real, unrelated keys: different glyphs.
    pair: [
      "SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8",
      "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU",
    ],
  },
  {
    kind: "rdp",
    Component: RdpTrustSettings,
    // A non-default port keys by host:port, as SSH does (#10137).
    port: 3390,
    fp: (i: number) => `sha256:3F:A9:11:0C:5B:E2:7D:48:90:AA:16:CF:02:6E:B3:58:D1:44:7A:${i}0`,
    noun: "certificate",
    pair: [
      "sha256:3F:A9:11:0C:5B:E2:7D:48:90:AA:16:CF:02:6E:B3:58:D1:44:7A:9E:0B:62:F5:C8",
      "sha256:C4:07:6D:E1:92:3B:A8:5F:21:7C:E0:4A:B9:16:D3:68:0F:85:2E:C1:7A:94:3D:B6",
    ],
  },
] as const;

let container: HTMLDivElement;
let root: Root;

/**
 * A fake trust store: list, forget and restore (#10126) work on one copy of
 * `list`, so a reload after Undo shows what the backend holds.
 */
function setup(kind: string, list: Host[]) {
  let store: Host[] = structuredClone(list);
  mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    const a = (args ?? {}) as {
      host: string;
      fingerprint?: string | null;
      keys?: { fingerprint: string }[];
    };
    if (cmd === `${kind}_trust_list`) return structuredClone(store);
    if (cmd === `${kind}_trust_forget`) {
      store = store
        .map((h) =>
          h.host !== a.host
            ? h
            : a.fingerprint
              ? { ...h, fingerprints: h.fingerprints.filter((f) => f !== a.fingerprint) }
              : { ...h, fingerprints: [] }
        )
        .filter((h) => h.fingerprints.length > 0);
      return true;
    }
    if (cmd === `${kind}_trust_restore`) {
      const fps = (a.keys ?? []).map((k) => k.fingerprint);
      const existing = store.find((h) => h.host === a.host);
      if (existing) existing.fingerprints.push(...fps);
      else store.push({ host: a.host, fingerprints: fps, keys: a.keys as Host["keys"] });
      return true;
    }
    return undefined;
  });
}

/** The Undo of the last undo toast shown, as the toast's button runs it. */
async function undoLastToast() {
  const calls = vi.mocked(toast.info).mock.calls;
  const opts = calls[calls.length - 1][1] as { action: { onClick: () => void } };
  await act(async () => {
    opts.action.onClick();
  });
  await act(async () => {});
}

async function render(Component: typeof SshTrustSettings) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <Component />
      </TooltipProvider>
    );
  });
}

const all = (testId: string) => [
  ...container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
];

async function click(el: Element | null) {
  await act(async () => {
    el?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/** Set a controlled input's value the way a user typing would. */
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("TrustedIdentityList, for both trust lists (#8648)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it.each(KINDS)(
    "draws the prompt's glyph beside every fingerprint ($kind)",
    async ({ kind, Component, port, pair }) => {
      const fps = [...pair];
      setup(kind, [{ host: `server.example:${port}`, fingerprints: fps }]);
      await render(Component);

      const glyphs = all(`${kind}-trust-fingerprint-glyph`);
      expect(glyphs).toHaveLength(2);
      // The same drawing the trust prompt shows for that value, so a user
      // recognises the key they accepted.
      expect(glyphs.map((g) => g.getAttribute("data-glyph"))).toEqual(
        fps.map(fingerprintGlyphSignature)
      );
      expect(glyphs[0].getAttribute("data-glyph")).not.toBe(glyphs[1].getAttribute("data-glyph"));
      for (const g of glyphs) {
        expect(g.getAttribute("aria-hidden")).toBe("true");
        // In the row, beside (not inside) the fingerprint box.
        const row = g.closest("li")!;
        expect(row.querySelector(`[data-testid="${kind}-trust-fingerprint"]`)).not.toBeNull();
        expect(g.closest(`[data-testid="${kind}-trust-fingerprint"]`)).toBeNull();
      }
    }
  );

  it.each(KINDS)(
    "has no filter for a short list ($kind)",
    async ({ kind, Component, port, fp }) => {
      setup(kind, [{ host: `server.example:${port}`, fingerprints: [fp(1)] }]);
      await render(Component);
      expect(all(`${kind}-trust-filter`)).toHaveLength(0);
    }
  );

  it.each(KINDS)(
    "filters a long list by host and fingerprint ($kind)",
    async ({ kind, Component, port, fp }) => {
      const many: Host[] = Array.from({ length: TRUST_LIST_FILTER_THRESHOLD + 1 }, (_, i) => ({
        host: `host${i}.example:${port}`,
        fingerprints: [fp(i)],
      }));
      setup(kind, many);
      await render(Component);
      const input = all(`${kind}-trust-filter`)[0] as HTMLInputElement | undefined;
      expect(input).toBeDefined();
      expect(all(`${kind}-trust-host`)).toHaveLength(many.length);

      await type(input!, "host5");
      expect(all(`${kind}-trust-host`)).toHaveLength(1);
      expect(container.textContent).toContain(`host5.example:${port}`);

      await type(input!, fp(7));
      expect(all(`${kind}-trust-host`)).toHaveLength(1);
      expect(container.textContent).toContain(`host7.example:${port}`);

      await type(input!, "nowhere");
      expect(all(`${kind}-trust-host`)).toHaveLength(0);
      expect(all(`${kind}-trust-no-match`)).toHaveLength(1);
    }
  );

  it.each(KINDS)(
    "forgets one fingerprint, then the host, through the same flow ($kind)",
    async ({ kind, Component, port, fp, noun }) => {
      const host = `server.example:${port}`;
      setup(kind, [{ host, fingerprints: [fp(1), fp(2)] }]);
      await render(Component);

      await click(
        container.querySelector(`button[aria-label="Forget ${noun} ${fp(1)} for ${host}"]`)
      );
      expect(mockedInvoke).toHaveBeenCalledWith(`${kind}_trust_forget`, {
        host,
        fingerprint: fp(1),
      });
      expect(all(`${kind}-trust-fingerprint`).map((f) => f.textContent)).toEqual([fp(2)]);

      await click(
        container.querySelector(`button[aria-label="Forget all remembered ${noun}s for ${host}"]`)
      );
      expect(mockedInvoke).toHaveBeenCalledWith(`${kind}_trust_forget`, {
        host,
        fingerprint: null,
      });
      expect(all(`${kind}-trust-host`)).toHaveLength(0);
      expect(all(`${kind}-trust-empty`)).toHaveLength(1);
    }
  );

  it.each(KINDS)(
    "never says revoke: forgetting only asks again, it does not refuse ($kind)",
    async ({ kind, Component, port, fp, noun }) => {
      const host = `server.example:${port}`;
      setup(kind, [{ host, fingerprints: [fp(1)] }]);
      await render(Component);
      const section = all(`settings-${kind}-trust`)[0];
      // The SSH description names the known_hosts `@revoked` marker as the way
      // to refuse a key; nothing else may say revoke.
      expect(section.textContent?.replace(/@revoked/g, "")).not.toMatch(/revok/i);
      for (const el of section.querySelectorAll("[aria-label], [title]")) {
        expect(el.getAttribute("aria-label") ?? "").not.toMatch(/revok/i);
        expect(el.getAttribute("title") ?? "").not.toMatch(/revok/i);
      }
      expect(
        container.querySelector(`button[aria-label="Forget ${noun} ${fp(1)} for ${host}"]`)
      ).not.toBeNull();
    }
  );

  it.each(KINDS)(
    "offers Undo after forgetting one fingerprint, and Undo restores it with its details ($kind)",
    async ({ kind, Component, port, fp, noun }) => {
      const host = `server.example:${port}`;
      const keys =
        kind === "ssh"
          ? [{ fingerprint: fp(1), key_type: "ssh-ed25519", added_at: "2026-12-08T10:00:00Z" }]
          : [
              {
                fingerprint: fp(1),
                subject: "CN=server.example",
                added_at: "2026-12-08T10:00:00Z",
              },
            ];
      setup(kind, [{ host, fingerprints: [fp(1), fp(2)], keys: keys as Host["keys"] }]);
      await render(Component);

      await click(
        container.querySelector(`button[aria-label="Forget ${noun} ${fp(1)} for ${host}"]`)
      );
      // The shared undo toast (info style, one Undo button), no confirm dialog.
      expect(toast.info).toHaveBeenCalledWith(
        `Forgot the ${noun} of ${host}`,
        expect.objectContaining({
          action: expect.objectContaining({ label: "Undo" }),
          testId: `${kind}-trust-forget-toast`,
        })
      );
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();
      expect(all(`${kind}-trust-fingerprint`).map((f) => f.textContent)).toEqual([fp(2)]);

      await undoLastToast();
      // The exact key goes back through the restore command, with its details.
      expect(mockedInvoke).toHaveBeenCalledWith(`${kind}_trust_restore`, { host, keys });
      expect(
        all(`${kind}-trust-fingerprint`)
          .map((f) => f.textContent)
          .sort()
      ).toEqual([fp(1), fp(2)].sort());
    }
  );

  it.each(KINDS)(
    "offers Undo after forgetting a host, and Undo restores all its keys ($kind)",
    async ({ kind, Component, port, fp, noun }) => {
      const host = `server.example:${port}`;
      setup(kind, [{ host, fingerprints: [fp(1), fp(2)] }]);
      await render(Component);

      await click(
        container.querySelector(`button[aria-label="Forget all remembered ${noun}s for ${host}"]`)
      );
      expect(toast.info).toHaveBeenCalledWith(
        `Forgot the ${noun}s of ${host}`,
        expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })
      );
      expect(all(`${kind}-trust-host`)).toHaveLength(0);

      await undoLastToast();
      const restore = mockedInvoke.mock.calls.find(([cmd]) => cmd === `${kind}_trust_restore`);
      expect(
        (restore?.[1] as { keys: { fingerprint: string }[] }).keys.map((k) => k.fingerprint)
      ).toEqual([fp(1), fp(2)]);
      expect(all(`${kind}-trust-host`)).toHaveLength(1);
      expect(all(`${kind}-trust-fingerprint`).map((f) => f.textContent)).toEqual([fp(1), fp(2)]);
    }
  );

  it.each(KINDS)(
    "copies a fingerprint with the shared copy button ($kind)",
    async ({ kind, Component, port, fp }) => {
      const host = `server.example:${port}`;
      setup(kind, [{ host, fingerprints: [fp(1), fp(2)] }]);
      await render(Component);
      const success = vi.spyOn(uiToast, "success").mockReturnValue("id");
      const copies = all(`${kind}-trust-fingerprint-copy`);
      expect(copies).toHaveLength(2);
      expect(copies[1].getAttribute("aria-label")).toBe(`Copy fingerprint ${fp(2)} for ${host}`);
      await click(copies[1]);
      await flushAsync();
      expect(writeClipboard).toHaveBeenCalledWith(fp(2));
      expect(success).toHaveBeenCalledWith("Copied fingerprint to clipboard");
      success.mockRestore();
    }
  );

  it("shows the SSH key type and trusted-on date, and filters on the key type", async () => {
    const many: Host[] = Array.from({ length: TRUST_LIST_FILTER_THRESHOLD + 1 }, (_, i) => ({
      host: `host${i}.example:22`,
      fingerprints: [`SHA256:K${i}`],
      keys: [
        {
          fingerprint: `SHA256:K${i}`,
          key_type: i === 3 ? "ssh-rsa" : "ssh-ed25519",
          added_at: null,
        },
      ],
    }));
    setup("ssh", many);
    await render(SshTrustSettings);
    expect(all("ssh-trust-key-detail")).toHaveLength(many.length);
    await type(all("ssh-trust-filter")[0] as HTMLInputElement, "ssh-rsa");
    expect(all("ssh-trust-host")).toHaveLength(1);
    expect(all("ssh-trust-key-detail")[0].textContent).toBe("ssh-rsa");
  });

  it("shows no detail line where the store recorded none (rdp)", async () => {
    setup("rdp", [{ host: "server.example", fingerprints: ["sha256:AA:BB"] }]);
    await render(RdpTrustSettings);
    expect(all("rdp-trust-fingerprint")).toHaveLength(1);
    expect(all("rdp-trust-key-detail")).toHaveLength(0);
  });

  it("keeps each list a thin wrapper over the shared list (same look = same implementation)", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const file of ["SshTrustSettings.tsx", "RdpTrustSettings.tsx"]) {
      const src = readFileSync(join(here, file), "utf8");
      expect(src).toContain("<TrustedIdentityList");
      // The row parts live only in TrustedIdentityList.
      for (const part of [
        "FingerprintText",
        "FingerprintGlyph",
        "ClearDataButton",
        "SearchInput",
        "FingerprintCopyButton",
      ]) {
        expect(src, `${file} renders ${part} itself`).not.toContain(part);
      }
    }
  });
});
