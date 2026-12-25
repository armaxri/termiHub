/**
 * The focus rules every floating notice shares (#7172, #8590).
 */
import { describe, it, expect, afterEach } from "vitest";
import { FOCUS_TERMINAL_AREA_EVENT, reachSentence, returnFocusFrom } from "./noticeFocus";

afterEach(() => {
  document.body.innerHTML = "";
});

function renderNotice(): { notice: HTMLElement; inside: HTMLElement; opener: HTMLElement } {
  document.body.innerHTML = `
    <button id="opener">Connections</button>
    <div id="notice"><button id="inside">Retry</button></div>
  `;
  const byId = (id: string) => document.getElementById(id) as HTMLElement;
  return { notice: byId("notice"), inside: byId("inside"), opener: byId("opener") };
}

describe("reachSentence", () => {
  it("says which key reaches a notice, and nothing when the key is unbound", () => {
    expect(reachSentence("F6")).toBe("Press F6 to reach it.");
    expect(reachSentence(null)).toBeNull();
  });
});

describe("returnFocusFrom", () => {
  it("puts focus back on the element it came from", () => {
    const { notice, inside, opener } = renderNotice();
    inside.focus();
    returnFocusFrom(notice, opener);
    expect(document.activeElement).toBe(opener);
  });

  it("asks for the terminal area when that element is gone", () => {
    const { notice, inside, opener } = renderNotice();
    opener.remove();
    inside.focus();
    let asked = 0;
    const onAsk = () => asked++;
    window.addEventListener(FOCUS_TERMINAL_AREA_EVENT, onAsk);
    returnFocusFrom(notice, opener);
    window.removeEventListener(FOCUS_TERMINAL_AREA_EVENT, onAsk);
    expect(asked).toBe(1);
  });
});
