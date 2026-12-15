/**
 * A fingerprint in the shared {@link TrustPrompt} is never cut (#6699). On a
 * possible man-in-the-middle screen a fingerprint cut on a group boundary looks
 * complete, so the user would compare half a key. These tests pin that:
 *
 * - the full value is rendered, for a real-length OpenSSH and a hex digest;
 * - no style that could clip it (ellipsis, `overflow: hidden/auto/scroll`,
 *   `nowrap`, a line clamp) applies to a fingerprint element, in the CSS or
 *   inline;
 * - the copy button sits outside the fingerprint box;
 * - Reject is its own footer group, a group gap away from the accepts, and
 *   takes focus in both dialogs.
 *
 * The rendered check at 800x600 and 1280x800 is tests/visual/hostKeyPrompt.spec.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { createRoot, Root } from "react-dom/client";
import { TrustPrompt, type TrustFact } from "./TrustPrompt";

const uiCss = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "ui.css"), "utf8");

/** Real-length values: an OpenSSH SHA-256 and an RDP certificate hex digest. */
const OLD_SSH = "SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8";
const NEW_SSH = "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU";
const RDP_HEX =
  "sha256:3F:A9:11:0C:5B:E2:7D:48:90:AA:16:CF:02:6E:B3:58:D1:44:7A:9E:" +
  "0B:62:F5:C8:13:27:8D:EE:41:96:BC:05";

/** The classes a fingerprint value is built from (#6699). */
const FINGERPRINT_CLASSES = [
  "ui-trust-prompt__fact-value--mono",
  "ui-trust-prompt__fact-text",
  "ui-trust-prompt__fingerprint",
  "ui-trust-prompt__fact-chunk",
  "ui-trust-prompt__fact-group",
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

let container: HTMLDivElement;
let root: Root;

function fact(label: string, value: string, testId: string): TrustFact {
  return {
    label,
    value,
    mono: true,
    copyable: true,
    glyph: true,
    testId,
    copyTestId: `${testId}-copy`,
    glyphTestId: `${testId}-glyph`,
  };
}

function renderPrompt(changed: boolean, facts: TrustFact[]) {
  act(() =>
    root.render(
      <TrustPrompt
        open
        changed={changed}
        unknownTitle="Unknown host key"
        changedTitle="Host key changed"
        unknownLead="not yet trusted for:"
        changedLead="different key for:"
        changedWarningSubject="host key for this server"
        facts={facts}
        onReject={vi.fn()}
        onAcceptOnce={vi.fn()}
        onAcceptForHost={vi.fn()}
        changedAcceptForHostLabel="Replace trusted key"
        modalTestId="tp-prompt"
        rejectTestId="tp-reject"
        acceptOnceTestId="tp-accept-once"
        acceptForHostTestId="tp-accept-remember"
        warningTestId="tp-mitm-warning"
      />
    )
  );
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** The fingerprint text box inside a fact's `<dd>`. */
const box = (id: string) =>
  byTestId(id)?.querySelector<HTMLElement>(".ui-trust-prompt__fingerprint");

describe("TrustPrompt fingerprints are never cut (#6699)", () => {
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

  it("renders both full fingerprints of a changed key", () => {
    renderPrompt(true, [
      fact("Previously trusted", OLD_SSH, "fp-old"),
      fact("Now", NEW_SSH, "fp-new"),
    ]);
    expect(box("fp-old")?.textContent).toBe(OLD_SSH);
    expect(box("fp-new")?.textContent).toBe(NEW_SSH);
  });

  it("renders a full certificate hex digest", () => {
    renderPrompt(false, [fact("Fingerprint", RDP_HEX, "fp-cert")]);
    expect(box("fp-cert")?.textContent).toBe(RDP_HEX);
  });

  it("styles no fingerprint element to clip, scroll or ellipsize", () => {
    const offending = cssRules(uiCss).filter(
      (r) => FINGERPRINT_CLASSES.some((c) => r.selector.includes(c)) && CLIPPING.test(r.body)
    );
    expect(offending.map((r) => r.selector)).toEqual([]);
    // The box wraps, anywhere if it must.
    const boxRule = cssRules(uiCss).find((r) => r.selector === ".ui-trust-prompt__fingerprint");
    expect(boxRule?.body).toMatch(/overflow-wrap\s*:\s*anywhere/);
  });

  it("puts no inline clipping style or truncation helper on a fingerprint", () => {
    renderPrompt(true, [
      fact("Previously trusted", OLD_SSH, "fp-old"),
      fact("Now", NEW_SSH, "fp-new"),
    ]);
    for (const id of ["fp-old", "fp-new"]) {
      const dd = byTestId(id)!;
      for (const el of [dd, ...dd.querySelectorAll<HTMLElement>("*")]) {
        if (el.closest("button, svg")) continue;
        expect(CLIPPING.test(el.getAttribute("style") ?? "")).toBe(false);
        expect(el.className.toString()).not.toMatch(/truncat|ellipsis|clamp/i);
      }
    }
  });

  it("keeps the copy button outside the fingerprint box", () => {
    renderPrompt(true, [
      fact("Previously trusted", OLD_SSH, "fp-old"),
      fact("Now", NEW_SSH, "fp-new"),
    ]);
    for (const id of ["fp-old", "fp-new"]) {
      const copy = byTestId(`${id}-copy`)!;
      expect(copy).not.toBeNull();
      expect(box(id)!.contains(copy)).toBe(false);
    }
  });

  it.each([true, false])("sets Reject apart from the accepts (changed: %s)", (changed) => {
    renderPrompt(changed, [fact("Fingerprint", NEW_SSH, "fp-new")]);
    const reject = byTestId("tp-reject")!;
    const accepts = byTestId("tp-accept-once")!.parentElement!;
    expect(accepts.classList.contains("ui-trust-prompt__accepts")).toBe(true);
    expect(byTestId("tp-accept-remember")!.parentElement).toBe(accepts);
    expect(accepts.contains(reject)).toBe(false);
    // The safe default: Reject has focus on open.
    expect(document.activeElement).toBe(reject);
  });

  it("separates the two footer groups by a group gap", () => {
    const actions = cssRules(uiCss).find((r) => r.selector === ".ui-trust-prompt__actions");
    expect(actions?.body).toMatch(/column-gap\s*:\s*var\(--spacing-(?:lg|xl)\)/);
    expect(actions?.body).toMatch(/justify-content\s*:\s*space-between/);
  });
});
