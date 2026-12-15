import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { checkA11y } from "@/test/axe";
import { flushAsync } from "@/test/flushAsync";
import { HELP_TIP_HOVER_DELAY_MS, HELP_TIP_LEAVE_DELAY_MS, HelpTip, helpTipLabel } from "./HelpTip";
import { Modal } from "./Modal";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => root.render(ui));
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const trigger = () => byTestId("tip")!;
const content = () => byTestId("tip-content");
const announced = () => byTestId("tip-announce")?.textContent ?? "";

/** A mouse entering or leaving `el`, as React's pointer enter/leave sees it. */
function mouse(el: Element, type: "pointerover" | "pointerout", related: Element | null = null) {
  const event = new MouseEvent(type, { bubbles: true, relatedTarget: related });
  Object.defineProperty(event, "pointerType", { value: "mouse" });
  act(() => {
    el.dispatchEvent(event);
  });
}

function press(key: string, target: Element = document.activeElement ?? document.body) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

function tip(name = "Font size") {
  return (
    <HelpTip name={name} data-testid="tip">
      Between 8 and 32 points.
    </HelpTip>
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("HelpTip (#6902)", () => {
  it('is a "?" button named "More about <field>", closed at first', () => {
    render(tip());
    expect(trigger().tagName).toBe("BUTTON");
    expect(trigger().getAttribute("aria-label")).toBe("More about font size");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    // A note, not a dialog: focus never moves into it.
    expect(trigger().getAttribute("aria-haspopup")).toBeNull();
    expect(content()).toBeNull();
  });

  it("lower-cases a sentence-case name, but not an acronym or Title Case", () => {
    expect(helpTipLabel("SSH agent forwarding")).toBe("More about SSH agent forwarding");
    expect(helpTipLabel("Connect Timeout (s)")).toBe("More about Connect Timeout (s)");
    expect(helpTipLabel("Scrollback lines")).toBe("More about scrollback lines");
  });

  it("a click opens the help and keeps it open", async () => {
    render(tip());
    act(() => trigger().click());
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(content()?.textContent).toContain("Between 8 and 32 points.");
    expect(trigger().getAttribute("aria-controls")).toBe(content()!.id);
    // The Settings "?" used to vanish under its own click (#6902).
    await flushAsync();
    expect(content()).not.toBeNull();
  });

  it("a second click closes it", () => {
    render(tip());
    act(() => trigger().click());
    act(() => trigger().click());
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(content()).toBeNull();
  });

  it("keeps focus on the button when it opens", () => {
    render(tip());
    trigger().focus();
    act(() => trigger().click());
    expect(document.activeElement).toBe(trigger());
  });

  it("Escape closes it and focus stays on the button", () => {
    render(tip());
    trigger().focus();
    act(() => trigger().click());
    press("Escape");
    expect(content()).toBeNull();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger());
  });

  it("Escape inside a dialog closes the help, not the dialog", () => {
    const onOpenChange = vi.fn();
    render(
      <Modal open onOpenChange={onOpenChange} title="Edit connection">
        {tip()}
      </Modal>
    );
    trigger().focus();
    act(() => trigger().click());
    press("Escape");
    expect(content()).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("keyboard focus alone does not open it", () => {
    render(tip());
    act(() => trigger().focus());
    expect(content()).toBeNull();
  });

  it("announces the help through a polite live region outside the button", async () => {
    render(tip());
    const region = byTestId("tip-announce")!;
    expect(region.getAttribute("role")).toBe("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("");
    // Outside the render container: a "?" inside a <label> never adds the
    // help to the field's name.
    expect(container.contains(region)).toBe(false);
    act(() => trigger().click());
    await flushAsync();
    expect(announced()).toBe("Between 8 and 32 points.");
    act(() => trigger().click());
    await flushAsync();
    expect(announced()).toBe("");
  });

  it("a click on a '?' inside a label does not toggle the labelled control", () => {
    render(
      <label>
        Remember me
        <input type="checkbox" data-testid="box" />
        {tip("Remember me")}
      </label>
    );
    act(() => trigger().click());
    expect((byTestId("box") as HTMLInputElement).checked).toBe(false);
    expect(content()).not.toBeNull();
  });

  describe("with a mouse", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it("peeks open after resting on the '?' and closes when the mouse leaves", () => {
      render(tip());
      mouse(trigger(), "pointerover");
      expect(content()).toBeNull();
      act(() => vi.advanceTimersByTime(HELP_TIP_HOVER_DELAY_MS));
      expect(content()).not.toBeNull();
      mouse(trigger(), "pointerout", document.body);
      act(() => vi.advanceTimersByTime(HELP_TIP_LEAVE_DELAY_MS));
      expect(content()).toBeNull();
    });

    it("a click on a peeking help pins it instead of closing it", () => {
      render(tip());
      mouse(trigger(), "pointerover");
      act(() => vi.advanceTimersByTime(HELP_TIP_HOVER_DELAY_MS));
      expect(content()).not.toBeNull();
      act(() => trigger().click());
      expect(trigger().getAttribute("aria-expanded")).toBe("true");
      mouse(trigger(), "pointerout", document.body);
      act(() => vi.advanceTimersByTime(HELP_TIP_LEAVE_DELAY_MS * 4));
      expect(content()).not.toBeNull();
    });

    it("a mouse passing over without resting opens nothing", () => {
      render(tip());
      mouse(trigger(), "pointerover");
      act(() => vi.advanceTimersByTime(HELP_TIP_HOVER_DELAY_MS / 2));
      mouse(trigger(), "pointerout", document.body);
      act(() => vi.advanceTimersByTime(HELP_TIP_HOVER_DELAY_MS * 2));
      expect(content()).toBeNull();
    });
  });

  describe("accessibility", () => {
    it("has no axe violations when closed", async () => {
      render(tip());
      expect(await checkA11y()).toHaveNoViolations();
    });

    it("has no axe violations when open", async () => {
      render(tip());
      act(() => trigger().click());
      await flushAsync();
      expect(await checkA11y()).toHaveNoViolations();
    });
  });
});
