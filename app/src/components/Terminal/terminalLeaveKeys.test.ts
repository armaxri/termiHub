/**
 * The way out of a focused terminal is made known (#8497, WCAG 2.1.2): the
 * input is described with the keys that leave it, following a rebinding, and
 * the first keyboard focus of a session shows a one-time chip.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearOverrides,
  getActionAccelerator,
  setOverride,
  unbindAction,
} from "@/services/keybindings";
import { INPUT_MODALITY_ATTR } from "@/services/inputModality";
import {
  __resetTerminalLeaveHintForTest,
  currentTerminalLeaveHint,
  hideTerminalLeaveHint,
  LEAVE_NEXT_ACTION,
  LEAVE_PREV_ACTION,
  offerTerminalLeaveHint,
  terminalLeaveDescription,
  terminalLeaveDescriptionId,
  terminalLeaveHintText,
  terminalLeaveKeys,
  wireTerminalLeaveHint,
} from "./terminalLeaveKeys";

function fakeTerminal(): { element: HTMLDivElement; textarea: HTMLTextAreaElement } {
  const element = document.createElement("div");
  const textarea = document.createElement("textarea");
  element.appendChild(textarea);
  document.body.appendChild(element);
  return { element, textarea };
}

function focusFrom(modality: "keyboard" | "pointer", input: HTMLTextAreaElement): void {
  document.documentElement.setAttribute(INPUT_MODALITY_ATTR, modality);
  input.dispatchEvent(new FocusEvent("focus"));
}

beforeEach(() => {
  clearOverrides();
  __resetTerminalLeaveHintForTest();
});

afterEach(() => {
  clearOverrides();
  document.documentElement.removeAttribute(INPUT_MODALITY_ATTR);
  document.body.innerHTML = "";
});

describe("terminalLeaveDescription", () => {
  it("names the next and previous keys that also work in a terminal", () => {
    const next = getActionAccelerator(LEAVE_NEXT_ACTION);
    const prev = getActionAccelerator(LEAVE_PREV_ACTION);
    expect(next).toMatch(/^(Cmd|Ctrl)\+F6$/);
    expect(terminalLeaveDescription()).toBe(
      `Press ${next} to move to the next area, ${prev} to go back.`
    );
  });

  it("follows a rebound key", () => {
    setOverride(LEAVE_NEXT_ACTION, { key: "F7", alt: true });
    const next = getActionAccelerator(LEAVE_NEXT_ACTION);
    expect(next).toContain("F7");
    expect(terminalLeaveDescription()).toContain(`Press ${next} to move to the next area`);
    expect(terminalLeaveHintText()).toBe(`${next} leaves the terminal`);
  });

  it("names only the bound key when the other is unbound, and nothing when neither is", () => {
    unbindAction(LEAVE_PREV_ACTION);
    expect(terminalLeaveDescription()).toBe(
      `Press ${getActionAccelerator(LEAVE_NEXT_ACTION)} to move to the next area.`
    );
    unbindAction(LEAVE_NEXT_ACTION);
    expect(terminalLeaveDescription()).toBeNull();
    expect(terminalLeaveHintText()).toBeNull();
  });
});

describe("wireTerminalLeaveHint", () => {
  it("describes the terminal input with the leave keys", () => {
    const term = fakeTerminal();
    const stop = wireTerminalLeaveHint(term, "t1");
    const id = term.textarea.getAttribute("aria-describedby");
    expect(id).toBe(terminalLeaveDescriptionId("t1"));
    expect(document.getElementById(id!)?.textContent).toBe(terminalLeaveDescription());
    stop();
    expect(term.textarea.hasAttribute("aria-describedby")).toBe(false);
    expect(document.getElementById(id!)).toBeNull();
  });

  it("refreshes the description on focus after a rebinding", () => {
    const term = fakeTerminal();
    wireTerminalLeaveHint(term, "t1");
    setOverride(LEAVE_NEXT_ACTION, { key: "F8", alt: true });
    focusFrom("pointer", term.textarea);
    const text = document.getElementById(terminalLeaveDescriptionId("t1"))?.textContent;
    expect(text).toContain(getActionAccelerator(LEAVE_NEXT_ACTION)!);
    expect(text).toContain("F8");
  });

  it("refreshes the description when the overrides are reset", () => {
    setOverride(LEAVE_NEXT_ACTION, { key: "F9", alt: true });
    const term = fakeTerminal();
    wireTerminalLeaveHint(term, "t1");
    const description = () =>
      document.getElementById(terminalLeaveDescriptionId("t1"))?.textContent;
    expect(description()).toContain("F9");
    clearOverrides();
    expect(description()).not.toContain("F9");
    expect(description()).toBe(terminalLeaveDescription());
  });

  it("shows the chip on keyboard focus, never on pointer focus", () => {
    const term = fakeTerminal();
    wireTerminalLeaveHint(term, "t1");
    focusFrom("pointer", term.textarea);
    expect(currentTerminalLeaveHint()).toBeNull();
    focusFrom("keyboard", term.textarea);
    expect(currentTerminalLeaveHint()).toEqual({
      tabId: "t1",
      text: terminalLeaveHintText(),
      key: terminalLeaveKeys().next ?? terminalLeaveKeys().prev,
    });
  });

  it("takes the chip down when the terminal loses focus", () => {
    const term = fakeTerminal();
    wireTerminalLeaveHint(term, "t1");
    focusFrom("keyboard", term.textarea);
    term.textarea.dispatchEvent(new FocusEvent("blur"));
    expect(currentTerminalLeaveHint()).toBeNull();
  });

  it("shows the chip once per session, in any terminal", () => {
    const a = fakeTerminal();
    const b = fakeTerminal();
    wireTerminalLeaveHint(a, "a");
    wireTerminalLeaveHint(b, "b");
    focusFrom("keyboard", a.textarea);
    a.textarea.dispatchEvent(new FocusEvent("blur"));
    focusFrom("keyboard", b.textarea);
    focusFrom("keyboard", a.textarea);
    expect(currentTerminalLeaveHint()).toBeNull();
  });
});

describe("offer / hide", () => {
  it("does not spend the session's chip while both keys are unbound", () => {
    unbindAction(LEAVE_NEXT_ACTION);
    unbindAction(LEAVE_PREV_ACTION);
    offerTerminalLeaveHint("t1");
    expect(currentTerminalLeaveHint()).toBeNull();
    clearOverrides();
    offerTerminalLeaveHint("t1");
    expect(currentTerminalLeaveHint()?.tabId).toBe("t1");
  });

  it("hides only the tab it shows on", () => {
    offerTerminalLeaveHint("t1");
    hideTerminalLeaveHint("t2");
    expect(currentTerminalLeaveHint()?.tabId).toBe("t1");
    hideTerminalLeaveHint();
    expect(currentTerminalLeaveHint()).toBeNull();
  });
});

describe("the leave keys on a Mac keyboard (#9411)", () => {
  const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

  beforeEach(() => {
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      get: () => "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    });
  });

  afterEach(() => {
    if (originalUserAgent) Object.defineProperty(window.navigator, "userAgent", originalUserAgent);
    else delete (window.navigator as { userAgent?: string }).userAgent;
  });

  it("names Cmd+Esc, which needs no fn, in the description and the chip", () => {
    expect(terminalLeaveDescription()).toBe(
      "Press Cmd+Esc to move to the next area, Shift+Cmd+Esc to go back."
    );
    expect(terminalLeaveHintText()).toBe("Cmd+Esc leaves the terminal");
  });

  it("says to hold fn when only an F-key is left after a rebind", () => {
    setOverride(LEAVE_NEXT_ACTION, { key: "F7", meta: true });
    unbindAction(LEAVE_PREV_ACTION);
    expect(terminalLeaveDescription()).toBe(
      "Press Cmd+F7 to move to the next area. On a laptop keyboard, hold fn with the F-key."
    );
    expect(terminalLeaveHintText()).toBe(
      "Cmd+F7 leaves the terminal (hold fn on a laptop keyboard)"
    );
  });

  it("a rebind to a key without an F-key carries no fn note", () => {
    setOverride(LEAVE_NEXT_ACTION, { key: "j", meta: true, alt: true });
    expect(terminalLeaveHintText()).toBe("Option+Cmd+J leaves the terminal");
  });
});
