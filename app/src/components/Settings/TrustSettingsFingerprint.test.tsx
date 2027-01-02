/**
 * The Settings lists of remembered SSH host keys and RDP certificates show each
 * fingerprint in full (#6704), with the same never-truncated box as the trust
 * prompts (#6699). A user forgetting one of several keys for a host compares the
 * values, and a cut that falls on a group boundary looks complete. These tests
 * pin that:
 *
 * - the full value is rendered, for a real-length OpenSSH and a hex digest;
 * - no style that could clip it (ellipsis, `overflow: hidden/auto/scroll`,
 *   `nowrap`, a line clamp) applies to a fingerprint element, in either
 *   stylesheet or inline, and it no longer uses `settings-panel__file-path`;
 * - the copy and forget buttons sit outside the fingerprint box.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { TooltipProvider } from "@/components/ui";
import { SshTrustSettings } from "./SshTrustSettings";
import { RdpTrustSettings } from "./RdpTrustSettings";

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), failure: vi.fn(), info: vi.fn() },
  };
});

const here = dirname(fileURLToPath(import.meta.url));
const uiCss = readFileSync(join(here, "../ui/ui.css"), "utf8");
const settingsCss = readFileSync(join(here, "../../styles/settings-form.css"), "utf8");

/** A 47-character OpenSSH SHA-256 fingerprint and a 32-byte hex certificate digest. */
const SSH_FP = "SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8";
const SSH_FP_2 = "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU";
const RDP_HEX =
  "sha256:3F:A9:11:0C:5B:E2:7D:48:90:AA:16:CF:02:6E:B3:58:D1:44:7A:9E:" +
  "0B:62:F5:C8:13:27:8D:EE:41:96:BC:05";

/** The classes a fingerprint in a Settings trust list is built from. */
const FINGERPRINT_CLASSES = [
  "ui-trust-prompt__fingerprint",
  "ui-trust-prompt__fact-chunk",
  "ui-trust-prompt__fact-group",
  "settings-panel__fingerprint",
];

/** A declaration that could hide part of a value. */
const CLIPPING =
  /text-overflow\s*:|(?:^|[;\s])overflow(?:-x|-y)?\s*:\s*(?:hidden|auto|scroll|clip)|white-space\s*:\s*(?:nowrap|pre)\b|line-clamp\s*:/;

/** Every innermost `selector { declarations }` rule in a stylesheet. */
function cssRules(css: string): { selector: string; body: string }[] {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...noComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim(),
    body: m[2],
  }));
}

const mockedInvoke = vi.mocked(invoke);

let container: HTMLDivElement;
let root: Root;

const KINDS = [
  { kind: "ssh", Component: SshTrustSettings, values: [SSH_FP, SSH_FP_2] },
  { kind: "rdp", Component: RdpTrustSettings, values: [RDP_HEX] },
] as const;

async function renderKind(
  kind: "ssh" | "rdp",
  Component: typeof SshTrustSettings,
  fingerprints: readonly string[]
) {
  mockedInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === `${kind}_trust_list`) return [{ host: "server.example", fingerprints }];
    return true;
  });
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <Component />
      </TooltipProvider>
    );
  });
}

const boxes = (kind: string) => [
  ...container.querySelectorAll<HTMLElement>(`[data-testid="${kind}-trust-fingerprint"]`),
];

describe("Settings trust lists show fingerprints in full (#6704)", () => {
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

  it.each(KINDS)("renders every full fingerprint ($kind)", async ({ kind, Component, values }) => {
    await renderKind(kind, Component, values);
    const rendered = boxes(kind);
    expect(rendered.map((b) => b.textContent)).toEqual([...values]);
    for (const b of rendered) {
      expect(b.classList.contains("ui-trust-prompt__fingerprint")).toBe(true);
      // Not the ellipsizing file-path class any more.
      expect(b.closest(".settings-panel__file-path")).toBeNull();
    }
    expect(container.querySelector(".settings-panel__file-path")).toBeNull();
  });

  it.each(KINDS)(
    "puts no inline clipping style or truncation helper on a fingerprint ($kind)",
    async ({ kind, Component, values }) => {
      await renderKind(kind, Component, values);
      for (const b of boxes(kind)) {
        for (const el of [b, ...b.querySelectorAll<HTMLElement>("*")]) {
          expect(CLIPPING.test(el.getAttribute("style") ?? "")).toBe(false);
          expect(el.className.toString()).not.toMatch(/truncat|ellipsis|clamp|file-path/i);
        }
      }
    }
  );

  it.each(KINDS)(
    "keeps the copy and forget buttons outside the fingerprint box ($kind)",
    async ({ kind, Component, values }) => {
      await renderKind(kind, Component, values);
      for (const b of boxes(kind)) {
        const row = b.closest("li")!;
        const buttons = [...row.querySelectorAll("button")];
        expect(buttons.map((x) => x.getAttribute("aria-label")?.split(" ")[0])).toEqual([
          "Copy",
          "Forget",
        ]);
        for (const button of buttons) {
          expect(button.getAttribute("aria-label")).toContain(b.textContent!);
          expect(b.contains(button)).toBe(false);
        }
      }
    }
  );

  it("styles no fingerprint element to clip, scroll or ellipsize", () => {
    const offending = [...cssRules(uiCss), ...cssRules(settingsCss)].filter(
      (r) => FINGERPRINT_CLASSES.some((c) => r.selector.includes(c)) && CLIPPING.test(r.body)
    );
    expect(offending.map((r) => r.selector)).toEqual([]);
    const boxRule = cssRules(uiCss).find((r) => r.selector === ".ui-trust-prompt__fingerprint");
    expect(boxRule?.body).toMatch(/overflow-wrap\s*:\s*anywhere/);
  });
});
