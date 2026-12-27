import { afterEach, describe, expect, it } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { ATTENTION_MEANING, AttentionMark } from "./AttentionMark";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(element: ReactElement): { container: HTMLDivElement } {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(element));
  return { container: host };
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

/**
 * The one attention mark of the status bar and the activity bar (#9495): a
 * failure and a waiting item differ by shape as well as colour (WCAG 1.4.1).
 */
describe("AttentionMark", () => {
  it("draws the failure octagon for error and the warning triangle for notice", () => {
    expect(ATTENTION_MEANING).toEqual({ error: "failure", notice: "warning" });
    expect(MEANING_ICONS[ATTENTION_MEANING.error]).not.toBe(
      MEANING_ICONS[ATTENTION_MEANING.notice]
    );

    const { container } = render(
      <>
        <AttentionMark tone="error" testId="e" />
        <AttentionMark tone="notice" testId="n" />
      </>
    );
    const error = container.querySelector('[data-testid="e"]')!;
    const notice = container.querySelector('[data-testid="n"]')!;
    expect(error.tagName.toLowerCase()).toBe("svg");
    expect(error.getAttribute("data-icon")).toBe("failure");
    expect(notice.getAttribute("data-icon")).toBe("warning");
    expect(error.classList.contains("attention-mark--error")).toBe(true);
    expect(notice.classList.contains("attention-mark--notice")).toBe(true);
    // Different outlines, not only different colours.
    expect(error.innerHTML).not.toBe(notice.innerHTML);
  });

  it("is decorative without a label and a named image with one", () => {
    const { container } = render(
      <>
        <AttentionMark tone="notice" testId="quiet" />
        <AttentionMark tone="notice" label="Update available" testId="named" />
      </>
    );
    const quiet = container.querySelector('[data-testid="quiet"]')!;
    expect(quiet.getAttribute("aria-hidden")).toBe("true");
    expect(quiet.getAttribute("role")).toBeNull();
    const named = container.querySelector('[data-testid="named"]')!;
    expect(named.getAttribute("role")).toBe("img");
    expect(named.getAttribute("aria-label")).toBe("Update available");
    expect(named.getAttribute("aria-hidden")).toBeNull();
  });

  it("takes the fill's text colour on a badge but keeps its shape", () => {
    const { container } = render(<AttentionMark tone="error" onFill className="extra" />);
    const mark = container.querySelector("svg")!;
    expect(mark.classList.contains("attention-mark--on-fill")).toBe(true);
    expect(mark.classList.contains("extra")).toBe(true);
    expect(mark.getAttribute("data-icon")).toBe("failure");
  });
});
