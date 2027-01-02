/**
 * Tests for the shared {@link TrustPrompt} primitive — the
 * trust-on-first-use dialog behind both the SSH host-key and RDP certificate
 * prompts. Verifies the three verdicts fire the right callbacks, that a changed
 * identity surfaces the MITM warning, and that a fingerprint fact copies its
 * value to the clipboard and confirms.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { TrustPrompt, fingerprintChunks, fingerprintGroups, type TrustFact } from "./TrustPrompt";
import { toast } from "./Toast";
import { flushAsync } from "@/test/flushAsync";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => root.render(ui));
}

function click(testid: string) {
  act(() => {
    (document.querySelector(`[data-testid="${testid}"]`) as HTMLElement).click();
  });
}

const facts: TrustFact[] = [
  { label: "Host", value: "server.example:2222", testId: "tp-host" },
  {
    label: "Fingerprint",
    value: "SHA256:AABBCCDD",
    mono: true,
    testId: "tp-fingerprint",
    copyTestId: "tp-fingerprint-copy",
  },
];

function renderPrompt(props: Partial<React.ComponentProps<typeof TrustPrompt>> = {}) {
  const onReject = vi.fn();
  const onAcceptOnce = vi.fn();
  const onAcceptForHost = vi.fn();
  render(
    <TrustPrompt
      open
      changed={false}
      unknownTitle="Unknown host key"
      changedTitle="Host key changed"
      unknownLead="not yet trusted for:"
      changedLead="different key for:"
      changedWarningSubject="host key for this server"
      facts={facts}
      onReject={onReject}
      onAcceptOnce={onAcceptOnce}
      onAcceptForHost={onAcceptForHost}
      modalTestId="tp-prompt"
      rejectTestId="tp-reject"
      acceptOnceTestId="tp-accept-once"
      acceptForHostTestId="tp-accept-remember"
      warningTestId="tp-mitm-warning"
      {...props}
    />
  );
  return { onReject, onAcceptOnce, onAcceptForHost };
}

describe("TrustPrompt", () => {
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

  it("renders the facts and the three verdict buttons", () => {
    renderPrompt();
    expect(document.querySelector('[data-testid="tp-host"]')?.textContent).toBe(
      "server.example:2222"
    );
    expect(document.querySelector('[data-testid="tp-fingerprint"]')?.textContent).toBe(
      "SHA256:AABBCCDD"
    );
    expect(document.querySelector('[data-testid="tp-reject"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="tp-accept-once"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="tp-accept-remember"]')).not.toBeNull();
  });

  it("routes each verdict to its callback", () => {
    const { onReject, onAcceptOnce, onAcceptForHost } = renderPrompt();
    click("tp-reject");
    expect(onReject).toHaveBeenCalledTimes(1);
    click("tp-accept-once");
    expect(onAcceptOnce).toHaveBeenCalledTimes(1);
    click("tp-accept-remember");
    expect(onAcceptForHost).toHaveBeenCalledTimes(1);
  });

  it("hides the MITM warning for a new identity and shows it for a changed one", () => {
    renderPrompt({ changed: false });
    expect(document.querySelector('[data-testid="tp-mitm-warning"]')).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    renderPrompt({ changed: true });
    const warning = document.querySelector('[data-testid="tp-mitm-warning"]');
    expect(warning).not.toBeNull();
    expect(warning?.getAttribute("role")).toBe("alert");
    expect(warning?.textContent).toContain("changed");
  });

  it("marks a new identity with the neutral unverified shield, never the checked one (#8844)", () => {
    renderPrompt({ changed: false });
    const title = document.querySelector(".ui-trust-prompt__title");
    expect(title?.querySelector(".lucide-shield-question-mark")).not.toBeNull();
    expect(title?.querySelector(".lucide-shield-check")).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    renderPrompt({ changed: true });
    const changedTitle = document.querySelector(".ui-trust-prompt__title");
    expect(changedTitle?.querySelector(".lucide-shield-alert")).not.toBeNull();
    expect(changedTitle?.querySelector(".lucide-shield-question-mark")).toBeNull();
  });

  it("renders the verify help under the facts, for either identity (#8844)", () => {
    renderPrompt({ verifyHelp: <p data-testid="tp-verify-help">check it</p> });
    const help = document.querySelector('[data-testid="tp-verify-help"]');
    expect(help).not.toBeNull();
    const facts = document.querySelector(".ui-trust-prompt__facts")!;
    expect(facts.compareDocumentPosition(help!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("copies a fingerprint fact to the clipboard and confirms", async () => {
    const success = vi.spyOn(toast, "success").mockReturnValue("id");
    renderPrompt();
    click("tp-fingerprint-copy");
    // The copy is an async Button action: let its pending lifecycle settle in act.
    await flushAsync();
    expect(writeClipboard).toHaveBeenCalledWith("SHA256:AABBCCDD");
    success.mockRestore();
  });

  it("only fingerprint facts get a copy button", () => {
    renderPrompt();
    // The host fact is plain; the fingerprint is the shared FingerprintFact (#9320).
    expect(document.querySelector('[data-testid="tp-fingerprint-copy"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="tp-host"] button')).toBeNull();
  });

  const byTestId = (testid: string) => document.querySelector(`[data-testid="${testid}"]`);

  /** The button with `testid`'s variant class, e.g. `ui-btn--ghost`. */
  const variantOf = (testid: string) =>
    Array.from(document.querySelector(`[data-testid="${testid}"]`)?.classList ?? []).find((c) =>
      /^ui-btn--(primary|secondary|ghost|danger)$/.test(c)
    );

  it("keeps the usual verdict weights for a new identity", () => {
    renderPrompt({ changed: false });
    // Reject is a normal secondary button, not a faint ghost one (#5826).
    expect(variantOf("tp-reject")).toBe("ui-btn--secondary");
    expect(variantOf("tp-accept-once")).toBe("ui-btn--secondary");
    expect(variantOf("tp-accept-remember")).toBe("ui-btn--primary");
  });

  it("leads with Reject and danger-styles both accepts when the identity changed (#5751)", () => {
    renderPrompt({ changed: true });
    expect(variantOf("tp-reject")).toBe("ui-btn--primary");
    expect(variantOf("tp-accept-once")).toBe("ui-btn--danger");
    expect(variantOf("tp-accept-remember")).toBe("ui-btn--danger");
    // The MITM warning stays the first thing in the body.
    const warning = document.querySelector('[data-testid="tp-mitm-warning"]');
    expect(warning?.parentElement?.firstElementChild).toBe(warning);
  });

  /** The footer's verdict buttons, in document (= visual) order. */
  const verdictOrder = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-testid="tp-reject"], [data-testid="tp-accept-once"], [data-testid="tp-accept-remember"]'
      )
    ).map((b) => b.dataset.testid);

  it("puts Reject at the right end, after both accepts, on a changed identity (#5826)", () => {
    renderPrompt({ changed: true });
    expect(verdictOrder()).toEqual(["tp-accept-once", "tp-accept-remember", "tp-reject"]);
    const once = byTestId("tp-accept-once")!;
    const replace = byTestId("tp-accept-remember")!;
    const reject = byTestId("tp-reject")!;
    // Both accepts share one group at the left; Reject stands on its own.
    expect(once.parentElement).toBe(replace.parentElement);
    expect(once.parentElement?.classList.contains("ui-trust-prompt__accepts")).toBe(true);
    expect(reject.parentElement).not.toBe(once.parentElement);
    expect(reject.parentElement?.lastElementChild).toBe(reject);
  });

  it("renders Accept once as a link-style action on a changed identity (#5826)", () => {
    renderPrompt({ changed: true });
    expect(byTestId("tp-accept-once")?.classList.contains("ui-trust-prompt__link")).toBe(true);
    expect(byTestId("tp-accept-remember")?.classList.contains("ui-trust-prompt__link")).toBe(false);
  });

  it("describes the remembering accept by the hint that says its consequence (#5826)", () => {
    renderPrompt({
      changed: true,
      changedAcceptForHostLabel: "Replace trusted key",
      changedHint: "Replace trusted key replaces the old key for server.example:2222.",
    });
    const id = byTestId("tp-accept-remember")?.getAttribute("aria-describedby");
    expect(id).toBeTruthy();
    expect(document.getElementById(id!)?.textContent).toContain("replaces the old key");
  });

  it("derives the replace label and hint from the identity noun and host (#10125)", () => {
    renderPrompt({ changed: true, identityNoun: "certificate", identityHost: "desk.example" });
    expect(byTestId("tp-accept-remember")?.textContent).toBe("Replace trusted certificate");
    const id = byTestId("tp-accept-remember")?.getAttribute("aria-describedby");
    expect(document.getElementById(id!)?.textContent).toBe(
      "Verify the new fingerprint matches the one your server administrator reports. " +
        "\u201cReplace trusted certificate\u201d replaces the old certificate for desk.example, " +
        "so you are not asked again."
    );
  });

  it("keeps the first-contact verdict and hint with an identity noun (#10125)", () => {
    renderPrompt({ identityNoun: "certificate", identityHost: "desk.example" });
    expect(byTestId("tp-accept-remember")?.textContent).toBe("Accept for host");
    expect(document.querySelector(".ui-trust-prompt__hint")?.textContent).toContain(
      "remembers it so you are not asked again"
    );
  });

  it("lets an explicit changed label and hint override the noun defaults (#10125)", () => {
    renderPrompt({
      changed: true,
      identityNoun: "key",
      identityHost: "h:22",
      changedAcceptForHostLabel: "Replace trusted key\u2026",
      changedHint: "custom hint",
    });
    expect(byTestId("tp-accept-remember")?.textContent).toBe("Replace trusted key\u2026");
    expect(document.querySelector(".ui-trust-prompt__hint")?.textContent).toBe("custom hint");
  });

  it("pins a decision note above the verdicts, outside the scrolling body (#7860)", () => {
    renderPrompt({
      changed: true,
      changedHint: "The long explanation.",
      changedDecisionNote: "termiHub will ask again.",
      decisionNoteTestId: "tp-note",
    });
    const note = byTestId("tp-note");
    expect(note?.textContent).toBe("termiHub will ask again.");
    expect(note?.closest(".ui-modal__foot")).not.toBeNull();
    expect(note?.closest(".ui-modal__body")).toBeNull();
    const remember = byTestId("tp-accept-remember")!;
    expect(note!.compareDocumentPosition(remember) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The remembering accept is described by the note, then the hint.
    const ids = remember.getAttribute("aria-describedby")!.split(" ");
    expect(ids).toHaveLength(2);
    expect(document.getElementById(ids[0])).toBe(note);
    expect(document.getElementById(ids[1])?.textContent).toBe("The long explanation.");
  });

  it("shows no decision note on a first contact or when none is given (#7860)", () => {
    renderPrompt({ changed: false, changedDecisionNote: "x", decisionNoteTestId: "tp-note" });
    expect(byTestId("tp-note")).toBeNull();
    expect(document.querySelector(".ui-trust-prompt__decision-note")).toBeNull();
  });

  it("keeps Reject at the left of a first-contact footer", () => {
    renderPrompt({ changed: false });
    expect(verdictOrder()).toEqual(["tp-reject", "tp-accept-once", "tp-accept-remember"]);
  });

  /** Dispatch a real `keydown` for `key` on `target`, as a keyboard would. */
  const press = (target: Element | null, key: string) => {
    act(() => {
      target?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
  };

  it("focuses Reject when a changed identity opens (#5751)", () => {
    renderPrompt({ changed: true });
    expect(document.activeElement).toBe(byTestId("tp-reject"));
  });

  it("focuses Reject, not the copy button, when a first-contact identity opens (#5826)", () => {
    renderPrompt({ changed: false });
    expect(document.activeElement).toBe(byTestId("tp-reject"));
    expect(document.activeElement).not.toBe(byTestId("tp-fingerprint-copy"));
  });

  it("rejects on Enter on a changed identity, once (#5751)", () => {
    const { onReject, onAcceptOnce, onAcceptForHost } = renderPrompt({ changed: true });
    press(document.activeElement, "Enter");
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onAcceptOnce).not.toHaveBeenCalled();
    expect(onAcceptForHost).not.toHaveBeenCalled();
  });

  it("rejects on Enter from a non-control spot in a changed dialog", () => {
    const { onReject } = renderPrompt({ changed: true });
    press(byTestId("tp-mitm-warning"), "Enter");
    expect(onReject).toHaveBeenCalledTimes(1);
  });

  it("leaves Enter on an accept verdict or a copy button to that control", () => {
    const { onReject } = renderPrompt({ changed: true });
    press(byTestId("tp-accept-once"), "Enter");
    press(byTestId("tp-accept-remember"), "Enter");
    press(byTestId("tp-fingerprint-copy"), "Enter");
    expect(onReject).not.toHaveBeenCalled();
  });

  it("rejects on Enter for a first-contact identity, never accepts (#5826)", () => {
    const { onReject, onAcceptOnce, onAcceptForHost } = renderPrompt({ changed: false });
    press(document.activeElement, "Enter");
    press(byTestId("tp-host"), "Enter");
    expect(onReject).toHaveBeenCalledTimes(2);
    expect(onAcceptOnce).not.toHaveBeenCalled();
    expect(onAcceptForHost).not.toHaveBeenCalled();
  });

  it.each([true, false])("rejects on Escape (changed=%s)", (changed) => {
    const { onReject, onAcceptOnce, onAcceptForHost } = renderPrompt({ changed });
    press(document.activeElement, "Escape");
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onAcceptOnce).not.toHaveBeenCalled();
    expect(onAcceptForHost).not.toHaveBeenCalled();
  });

  it("still routes every verdict on the changed layout", () => {
    const { onReject, onAcceptOnce, onAcceptForHost } = renderPrompt({ changed: true });
    click("tp-reject");
    click("tp-accept-once");
    click("tp-accept-remember");
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onAcceptOnce).toHaveBeenCalledTimes(1);
    expect(onAcceptForHost).toHaveBeenCalledTimes(1);
  });

  it("shows a neutral notice when given, on a new identity (#7769)", () => {
    renderPrompt({
      notice: "A certificate authority is trusted for this host.",
      noticeDetail: "Compare the fingerprint.",
      noticeTestId: "tp-notice",
    });
    const notice = document.querySelector('[data-testid="tp-notice"]');
    expect(notice?.textContent).toContain("A certificate authority is trusted for this host.");
    expect(notice?.textContent).toContain("Compare the fingerprint.");
    expect(notice?.getAttribute("data-kind")).toBe("info");
    expect(document.querySelector('[data-testid="tp-mitm-warning"]')).toBeNull();
  });

  it("renders no notice when none is given (#7769)", () => {
    renderPrompt({ noticeTestId: "tp-notice" });
    expect(document.querySelector('[data-testid="tp-notice"]')).toBeNull();
  });

  it("renders a fact's detail line above its value (#5627)", () => {
    renderPrompt({
      facts: [
        {
          label: "Previously trusted",
          value: "SHA256:OLD",
          detail: "ssh-ed25519",
          detailTestId: "tp-prev-type",
          mono: true,
          testId: "tp-prev",
        },
      ],
    });
    const detail = document.querySelector('[data-testid="tp-prev-type"]');
    expect(detail?.textContent).toBe("ssh-ed25519");
    expect(document.querySelector('[data-testid="tp-prev"]')?.contains(detail ?? null)).toBe(true);
    expect(document.querySelector('[data-testid="tp-prev"]')?.textContent).toContain("SHA256:OLD");
  });

  it("uses the changed-identity accept label and hint when given (#5627)", () => {
    renderPrompt({
      changed: true,
      changedAcceptForHostLabel: "Replace trusted key",
      changedHint: "Replace trusted key replaces the old key for server.example:2222.",
    });
    expect(document.querySelector('[data-testid="tp-accept-remember"]')?.textContent).toBe(
      "Replace trusted key"
    );
    expect(document.body.textContent).toContain(
      "Replace trusted key replaces the old key for server.example:2222."
    );
    expect(document.body.textContent).not.toContain("remembers it so you are not asked again");
    // Button emphasis is unchanged by the label (#5185).
    expect(variantOf("tp-accept-remember")).toBe("ui-btn--danger");
  });

  it("keeps the shared label and hint for a new identity even when changed copy is given", () => {
    renderPrompt({
      changed: false,
      changedAcceptForHostLabel: "Replace trusted key",
      changedHint: "replaces the old key",
    });
    expect(document.querySelector('[data-testid="tp-accept-remember"]')?.textContent).toBe(
      "Accept for host"
    );
    expect(document.body.textContent).not.toContain("replaces the old key");
  });

  it("gives a monospaced fact a full-width row of its own (#5662)", () => {
    renderPrompt();
    const fp = document.querySelector('[data-testid="tp-fingerprint"]')!;
    expect(fp.classList.contains("ui-fingerprint-fact__value")).toBe(true);
    expect(fp.previousElementSibling?.classList.contains("ui-fingerprint-fact__label")).toBe(true);
    // Drawn by the shared FingerprintFact (#9320), glyph included.
    expect(fp.closest(".ui-fingerprint-fact")).not.toBeNull();
    expect(fp.querySelector(".ui-trust-prompt__glyph")).not.toBeNull();
    // A plain fact keeps the label-beside-value layout.
    const host = document.querySelector('[data-testid="tp-host"]')!;
    expect(host.previousElementSibling?.className ?? "").toBe("");
  });

  it("prefers to break a fingerprint between whole chunks, keeping its text (#5662)", () => {
    renderPrompt();
    const fp = document.querySelector('[data-testid="tp-fingerprint"]')!;
    const chunks = [...fp.querySelectorAll(".ui-trust-prompt__fact-chunk")].map(
      (c) => c.textContent
    );
    expect(chunks).toEqual(["SHA256:", "AABBCCDD"]);
    // One preferred break, between the chunks; the text itself is unchanged.
    expect(fp.querySelectorAll("wbr")).toHaveLength(1);
    expect(fp.querySelector(".ui-fingerprint-fact__text")?.textContent).toBe("SHA256:AABBCCDD");
  });
});

describe("fingerprintChunks (#5662)", () => {
  it("splits an OpenSSH fingerprint after its algorithm prefix", () => {
    const fp = "SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8";
    expect(fingerprintChunks(fp)).toEqual([
      "SHA256:",
      "nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8",
    ]);
  });

  it("splits a colon-separated hex digest per byte", () => {
    expect(fingerprintChunks("AB:CD:EF:01")).toEqual(["AB:", "CD:", "EF:", "01"]);
  });

  it("splits at whitespace and always joins back to the original value", () => {
    for (const v of ["aa bb  cc", "SHA256:x y", "plain", ":lead", "trail:"]) {
      expect(fingerprintChunks(v).join("")).toBe(v);
    }
    expect(fingerprintChunks("aa bb")).toEqual(["aa ", "bb"]);
  });
});

describe("fingerprintGroups (#5862)", () => {
  it("splits a long base64 chunk into groups of four", () => {
    const body = "nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8";
    const groups = fingerprintGroups(body);
    expect(groups[0]).toBe("nThb");
    expect(groups[groups.length - 1]).toBe("SY8");
    expect(groups.join("")).toBe(body);
  });

  it("keeps short chunks and prefixes whole", () => {
    expect(fingerprintGroups("SHA256:")).toEqual(["SHA256:"]);
    expect(fingerprintGroups("AB:")).toEqual(["AB:"]);
    expect(fingerprintGroups("AABBCCDD")).toEqual(["AABBCCDD"]);
  });
});

describe("TrustPrompt comparison aid (#5862)", () => {
  const OLD = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";
  const NEW = "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU";
  const compareFacts: TrustFact[] = [
    { label: "Connection", value: "prod web", testId: "tp-connection" },
    {
      label: "Previously trusted",
      value: OLD,
      mono: true,
      copyNoun: "previously trusted fingerprint",
      glyphTestId: "tp-prev-glyph",
      testId: "tp-prev",
      copyTestId: "tp-prev-copy",
    },
    {
      label: "Now presented",
      value: NEW,
      mono: true,
      copyNoun: "new fingerprint",
      glyphTestId: "tp-new-glyph",
      testId: "tp-new",
      copyTestId: "tp-new-copy",
    },
  ];
  const changes = ["The fingerprint is different from the key trusted before."];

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

  const q = (testid: string) => document.querySelector(`[data-testid="${testid}"]`);

  const renderCompare = (changed = true) =>
    renderPrompt({ changed, facts: compareFacts, changes, changesTestId: "tp-changes" });

  it("groups each fingerprint in fours without changing its text", () => {
    renderCompare();
    const groups = [...q("tp-new")!.querySelectorAll(".ui-trust-prompt__fact-group")].map(
      (g) => g.textContent
    );
    expect(groups.slice(0, 3)).toEqual(["SHA256:", "47DE", "Qpj8"]);
    expect(q("tp-new")?.querySelector(".ui-fingerprint-fact__text")?.textContent).toBe(NEW);
  });

  it("draws a different glyph beside the old and the new fingerprint", () => {
    renderCompare();
    const prev = q("tp-prev-glyph");
    const next = q("tp-new-glyph");
    expect(prev && q("tp-prev")?.contains(prev)).toBe(true);
    expect(next && q("tp-new")?.contains(next)).toBe(true);
    expect(prev?.getAttribute("data-glyph")).not.toBe(next?.getAttribute("data-glyph"));
  });

  it("names the copy action after the value it copies", async () => {
    const success = vi.spyOn(toast, "success").mockReturnValue("id");
    renderCompare();
    expect(q("tp-new-copy")?.getAttribute("aria-label")).toBe("Copy new fingerprint");
    expect(q("tp-prev-copy")?.getAttribute("aria-label")).toBe(
      "Copy previously trusted fingerprint"
    );
    click("tp-new-copy");
    await flushAsync();
    expect(writeClipboard).toHaveBeenCalledWith(NEW);
    expect(success).toHaveBeenCalledWith("Copied new fingerprint to clipboard");
    success.mockRestore();
  });

  it("says what changed on a changed identity only", () => {
    renderCompare(true);
    expect(q("tp-changes")?.textContent).toBe(changes[0]);
    act(() => root.unmount());
    root = createRoot(container);
    renderCompare(false);
    expect(q("tp-changes")).toBeNull();
  });

  it("renders the connection as a plain fact", () => {
    renderCompare();
    expect(q("tp-connection")?.textContent).toBe("prod web");
    expect(q("tp-connection")?.previousElementSibling?.textContent).toBe("Connection");
  });
});
