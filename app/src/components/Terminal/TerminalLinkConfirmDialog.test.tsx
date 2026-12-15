import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TerminalLinkConfirmDialog } from "./TerminalLinkConfirmDialog";
import { answerTerminalLinkConfirm, requestTerminalLinkConfirm } from "./terminalLinks";

let container: HTMLDivElement;
let root: Root;

function byTestId(id: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${id}"]`);
}

describe("TerminalLinkConfirmDialog (#7759)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<TerminalLinkConfirmDialog />));
  });

  afterEach(() => {
    act(() => answerTerminalLinkConfirm(false));
    act(() => root.unmount());
    container.remove();
  });

  it("stays closed while nothing is asked", () => {
    expect(byTestId("terminal-link-confirm-target")).toBeNull();
  });

  it("shows the link text and the real target, and Open resolves true", async () => {
    let answer: Promise<boolean> = Promise.resolve(false);
    act(() => {
      answer = requestTerminalLinkConfirm("https://evil.example/x", "https://github.com/");
    });

    expect(byTestId("terminal-link-confirm-text")?.textContent).toBe("https://github.com/");
    expect(byTestId("terminal-link-confirm-target")?.textContent).toBe("https://evil.example/x");

    await act(async () => {
      byTestId("terminal-link-confirm-confirm")?.click();
    });
    await expect(answer).resolves.toBe(true);
    expect(byTestId("terminal-link-confirm-target")).toBeNull();
  });

  it("Cancel resolves false", async () => {
    let answer: Promise<boolean> = Promise.resolve(true);
    act(() => {
      answer = requestTerminalLinkConfirm("https://evil.example/x", "docs");
    });
    await act(async () => {
      byTestId("terminal-link-confirm-cancel")?.click();
    });
    await expect(answer).resolves.toBe(false);
  });
});
