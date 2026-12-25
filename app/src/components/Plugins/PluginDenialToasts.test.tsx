import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { PluginSandboxView } from "@/store/pluginSandboxBridge";
import { EMPTY_SANDBOX_VIEW } from "@/store/pluginSandboxBridge";

const warning = vi.fn();
const info = vi.fn();
vi.mock("@/components/ui", () => ({
  toast: {
    warning: (...args: unknown[]) => warning(...args),
    info: (...args: unknown[]) => info(...args),
  },
}));

let mockView: PluginSandboxView = EMPTY_SANDBOX_VIEW;
vi.mock("@/store/usePluginSandbox", () => ({ usePluginSandbox: () => mockView }));

const selectPlugin = vi.fn();
vi.mock("@/store/appStore", () => {
  const state = {
    plugins: [{ manifest: { id: "sniffer", name: "Serial Sniffer" } }],
    selectPlugin: (id: string) => selectPlugin(id),
  };
  const useAppStore = <T,>(selector: (s: typeof state) => T): T => selector(state);
  useAppStore.getState = () => state;
  return { useAppStore };
});

import { PluginDenialToasts, denialToastId } from "./PluginDenialToasts";
import { BLOCKED_TONE } from "@/components/Sidebar/wordMark";

function withDenials(atMs: number[]): PluginSandboxView {
  return {
    plugins: {
      sniffer: {
        isolation: "full",
        enforced: [],
        missing: [],
        denials: atMs.map((at) => ({
          operation: "open_connection",
          target: "10.0.0.12:502",
          reason: "permission",
          atMs: at,
          count: 1,
        })),
      },
    },
  };
}

describe("PluginDenialToasts (#4188)", () => {
  let container: HTMLDivElement;
  let root: Root;

  function render(): void {
    act(() => root.render(<PluginDenialToasts />));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    warning.mockReset();
    warning.mockReset();
    selectPlugin.mockReset();
    mockView = EMPTY_SANDBOX_VIEW;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("toasts a new denial once, rate-limited, and summarises the rest later", () => {
    render();
    mockView = withDenials([]);
    render();
    expect(warning).not.toHaveBeenCalled();

    mockView = withDenials([1]);
    render();
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls[0][0]).toBe("Blocked a plugin request");
    expect(warning.mock.calls[0][1].description).toContain("“Serial Sniffer” tried to connect");
    expect(warning.mock.calls[0][1].testId).toBe("plugin-denial-toast-sniffer");
    expect(info).not.toHaveBeenCalled();

    mockView = withDenials([1, 2, 3]);
    render();
    expect(warning).toHaveBeenCalledTimes(1);

    act(() => vi.advanceTimersByTime(30_000));
    expect(warning).toHaveBeenCalledTimes(2);
    expect(warning.mock.calls[1][1].description).toContain("blocked 2 more requests");
  });

  it("does not replay denials that existed before it subscribed", () => {
    mockView = withDenials([1, 2]);
    render();
    expect(warning).not.toHaveBeenCalled();
  });

  it("does not toast a kernel-level syscall denial (#4247)", () => {
    render();
    mockView = withDenials([]);
    render();
    mockView = {
      plugins: {
        sniffer: {
          isolation: "full",
          enforced: [],
          missing: [],
          denials: [{ operation: "connect", target: "", reason: "syscall", atMs: 5, count: 3 }],
        },
      },
    };
    render();
    act(() => vi.advanceTimersByTime(60_000));
    expect(warning).not.toHaveBeenCalled();
  });

  it("raises a warning in the Blocked tone with a Show plugin action (#8556)", () => {
    // Every "Blocked" mark is amber (BLOCKED_TONE); the toast takes the same tone.
    expect(BLOCKED_TONE).toBe("warning");
    render();
    mockView = withDenials([]);
    render();
    mockView = withDenials([1]);
    render();

    expect(warning).toHaveBeenCalledTimes(1);
    const [, opts] = warning.mock.calls[0];
    // No set duration: a warning stays until dismissed and is kept in the history.
    expect(opts.duration).toBeUndefined();
    expect(opts.history).toBeUndefined();
    expect(opts.id).toBe(denialToastId("sniffer"));
    // The Blocked "no" sign, not the warning triangle (#8561).
    expect(opts.glyph).toBe("blocked");
    expect(opts.description).not.toContain("Log Viewer");
    expect(opts.action.label).toBe("Show plugin");
    expect(opts.action.testId).toBe("plugin-denial-toast-show-sniffer");

    opts.action.onClick();
    expect(selectPlugin).toHaveBeenCalledWith("sniffer");
  });

  it("replaces a plugin's earlier denial toast instead of stacking another", () => {
    render();
    mockView = withDenials([]);
    render();
    mockView = withDenials([1]);
    render();
    mockView = withDenials([1, 2]);
    render();
    act(() => vi.advanceTimersByTime(30_000));

    expect(warning).toHaveBeenCalledTimes(2);
    expect(warning.mock.calls[1][1].id).toBe(warning.mock.calls[0][1].id);
    expect(warning.mock.calls[1][1].action.label).toBe("Show plugin");
  });
});
