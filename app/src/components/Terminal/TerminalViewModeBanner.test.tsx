import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TerminalViewModeBanner } from "./TerminalViewModeBanner";
import { tooltipOf, withTooltip } from "@/test/tooltip";

const reconnectTerminal = vi.fn();

const agentDisconnected: Record<string, boolean> = vi.hoisted(() => ({}));

vi.mock("@/store/appStore", () => {
  const state = {
    reconnectTerminal: (...args: unknown[]) => reconnectTerminal(...args),
    terminalAgentDisconnected: agentDisconnected,
  };
  const useAppStore = (selector: (s: typeof state) => unknown) => selector(state);
  return { useAppStore };
});

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function render(tabId: string) {
  act(() => {
    root.render(withTooltip(<TerminalViewModeBanner tabId={tabId} />));
  });
}

describe("TerminalViewModeBanner", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    for (const key of Object.keys(agentDisconnected)) delete agentDisconnected[key];
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders the session-ended message and a reconnect button", () => {
    render("tab-1");
    expect(query("terminal-view-mode-banner")).not.toBeNull();
    expect(container.textContent).toContain("Session ended");
    expect(query("terminal-view-mode-reconnect-btn")).not.toBeNull();
  });

  it("says the agent was disconnected when the user ended the agent (#4309)", () => {
    agentDisconnected["tab-7"] = true;
    render("tab-7");
    expect(container.textContent).toContain("Agent disconnected");
    expect(container.textContent).not.toContain("Session ended");
    expect(query("terminal-view-mode-reconnect-btn")).not.toBeNull();
  });

  it("names the end as the strip did (#5955)", () => {
    act(() => {
      root.render(
        withTooltip(
          <TerminalViewModeBanner
            tabId="tab-9"
            notice={{
              kind: "link",
              heading: "Session disconnected",
              causeLine: "The network connection was lost.",
              action: "reconnect",
            }}
          />
        )
      );
    });
    expect(container.textContent).toContain("Session disconnected.");
    expect(container.textContent).toContain("Press Enter to reconnect.");
    expect(container.textContent).not.toContain("Session ended");
  });

  it("reconnects the owning tab when the reconnect button is clicked", () => {
    render("tab-42");
    act(() => query("terminal-view-mode-reconnect-btn")?.click());
    expect(reconnectTerminal).toHaveBeenCalledTimes(1);
    expect(reconnectTerminal).toHaveBeenCalledWith("tab-42");
  });

  it("announces the agent disconnect politely in a live region (#4331)", () => {
    agentDisconnected["tab-8"] = true;
    render("tab-8");
    const region = container.querySelector("[role='status']");
    expect(region?.getAttribute("aria-live")).toBe("polite");
    expect(region?.textContent).toContain("Agent disconnected");
  });

  describe("one string for the eye and the screen reader (#5980)", () => {
    it("promises neither a resume nor a new session after an agent disconnect (#5989)", () => {
      agentDisconnected["tab-9"] = true;
      render("tab-9");
      const region = container.querySelector("[role='status']");
      expect(region?.textContent).toBe("Agent disconnected. Press Enter to reconnect.");
      expect(region?.textContent).not.toMatch(/resume|new session/);
      const label = container.querySelector("[data-testid='terminal-view-mode-label']");
      expect(region?.textContent).toBe(label?.textContent);
      // The shared tooltip (#9861), never a native title.
      const button = query("terminal-view-mode-reconnect-btn");
      expect(button?.hasAttribute("title")).toBe(false);
      expect(tooltipOf(button)).toBe("Reconnect the agent (Enter)");
    });

    it("announces exactly the visible heading and hint of a plain session end", () => {
      render("tab-10");
      const region = container.querySelector("[role='status']");
      expect(region?.textContent).toBe("Session ended. Press Enter to reconnect.");
    });
  });
});
