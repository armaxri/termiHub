import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { AgentSetupPath } from "./AgentSetupPath";
import { AgentSetupUrl } from "./AgentSetupUrl";
import { pathTailStart } from "./agentSetupPathCut";

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("agent setup paths are cut in their middle (#6721)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("keeps the last segment of a POSIX path, a Windows path and a URL", () => {
    const posix = "/opt/termihub/agent/termihub-agent";
    expect(posix.slice(pathTailStart(posix))).toBe("/termihub-agent");
    const win = "%LOCALAPPDATA%\\termiHub\\agent\\termihub-agent.exe";
    expect(win.slice(pathTailStart(win))).toBe("\\termihub-agent.exe");
    const url = "https://github.com/armaxri/termiHub/releases/download/v1/termihub-agent-linux-x64";
    expect(url.slice(pathTailStart(url))).toBe("/termihub-agent-linux-x64");
    expect(pathTailStart("termihub-agent")).toBeUndefined();
    expect(pathTailStart("/dir/")).toBeUndefined();
  });

  it("shows a download URL on one line, cut before its file name", () => {
    const url = "https://github.com/armaxri/termiHub/releases/download/v1/termihub-agent-linux-x64";
    act(() => root.render(withTooltip(<AgentSetupUrl url={url} />)));
    const box = q("agent-setup-url")!;
    expect(box.textContent).toBe(url);
    expect(box.querySelector(".ui-truncate__head")?.textContent).toBe(
      "https://github.com/armaxri/termiHub/releases/download/v1"
    );
    expect(box.querySelector(".ui-truncate__tail")?.textContent).toBe("/termihub-agent-linux-x64");
  });

  it("shows the install path cut at rest and the whole input while editing", () => {
    const onChange = vi.fn();
    const path = "/opt/a/very/long/install/directory/termihub-agent";
    act(() =>
      root.render(
        withTooltip(
          <AgentSetupPath
            id="p"
            value={path}
            onChange={onChange}
            readOnly={false}
            data-testid="path"
          />
        )
      )
    );
    const input = q("path") as HTMLInputElement;
    expect(input.value).toBe(path);
    const display = q("path-display")!;
    expect(display.getAttribute("aria-hidden")).toBe("true");
    expect(display.querySelector(".ui-truncate__tail")?.textContent).toBe("/termihub-agent");
    expect(container.querySelector(".agent-setup-path--at-rest")).not.toBeNull();

    act(() => input.focus());
    // The same input keeps the caret: nothing remounts it on focus.
    expect(q("path")).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(q("path-display")).toBeNull();
    expect(container.querySelector(".agent-setup-path--at-rest")).toBeNull();

    act(() => input.blur());
    expect(q("path-display")).not.toBeNull();
  });

  it("names the full path in a tooltip on hover", () => {
    // Radix opens a hover tooltip through the provider's delay timer, even at a
    // zero delay, so drive it with fake timers: a setImmediate flush can run
    // before that timer is due, which made this test flaky.
    vi.useFakeTimers();
    try {
      const path = "%LOCALAPPDATA%\\termiHub\\agent\\termihub-agent.exe";
      act(() =>
        root.render(
          withTooltip(
            <AgentSetupPath id="p" value={path} onChange={vi.fn()} readOnly data-testid="path" />
          )
        )
      );
      const trigger = container.querySelector<HTMLElement>(".agent-setup-path")!;
      act(() => {
        trigger.dispatchEvent(
          new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" })
        );
      });
      act(() => {
        vi.runOnlyPendingTimers();
      });
      const tip = document.querySelector('[role="tooltip"]');
      expect(tip?.textContent).toBe(path);
    } finally {
      vi.useRealTimers();
    }
  });
});
