/**
 * A network tool tab keeps its form, its results and a running tool's stream
 * while another tab is shown (#6871): the panel is hidden, not unmounted.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import type { PingResult } from "@/types/network";
import type { NetworkDiagnosticMeta } from "@/types/terminal";
import { NetworkDiagnosticPanel } from "./NetworkDiagnosticPanel";

const handlers = vi.hoisted(() => ({
  result: null as null | ((payload: unknown) => void),
}));

vi.mock("@/services/networkApi", () => {
  const unlisten = () => {};
  return {
    networkPingStart: vi.fn(() => Promise.resolve("task-1")),
    networkPingStop: vi.fn(() => Promise.resolve()),
    onPingResult: vi.fn((cb: (payload: unknown) => void) => {
      handlers.result = cb;
      return Promise.resolve(unlisten);
    }),
    onPingComplete: vi.fn(() => Promise.resolve(unlisten)),
    onPingError: vi.fn(() => Promise.resolve(unlisten)),
  };
});

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));
vi.mock("./NetworkToolRunLocation", () => ({ NetworkToolRunLocation: () => <div /> }));
vi.mock("./NetworkToolHistory", () => ({ NetworkToolHistory: () => null }));

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function render(isVisible: boolean) {
  await act(async () => {
    root.render(
      withTooltip(
        <NetworkDiagnosticPanel
          tabId="tab-1"
          meta={{ tool: "ping" } as NetworkDiagnosticMeta}
          isVisible={isVisible}
        />
      )
    );
  });
  await flush();
}

const panel = () => container.querySelector<HTMLElement>(".network-diagnostic")!;
const host = () => container.querySelector<HTMLInputElement>('[data-testid="ping-host"]')!;

function setValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function reply(seq: number): { taskId: string; result: PingResult } {
  const result = { seq, latencyMs: 12, ttl: 56, timedOut: false, tcpFallback: false };
  return { taskId: "task-1", result: result as PingResult };
}

describe("a hidden network tool tab keeps its state (#6871)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    handlers.result = null;
    useAppStore.setState({ markNetworkToolRun: vi.fn(), setNetworkToolEdited: vi.fn() });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("hides the panel instead of unmounting it, and keeps the typed host", async () => {
    await render(true);
    const input = host();
    await act(async () => setValue(input, "db1.example.com"));

    await render(false);
    expect(panel().classList.contains("network-diagnostic--hidden")).toBe(true);
    expect(host()).toBe(input);

    await render(true);
    expect(panel().classList.contains("network-diagnostic--hidden")).toBe(false);
    expect(host().value).toBe("db1.example.com");
  });

  it("a running ping keeps streaming while hidden; its replies show on return", async () => {
    await render(true);
    await act(async () => setValue(host(), "db1.example.com"));
    const form = container.querySelector<HTMLFormElement>('[data-testid="ping-panel"]')!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(handlers.result).not.toBeNull();
    await act(async () => handlers.result!(reply(1)));

    await render(false);
    await act(async () => {
      handlers.result!(reply(2));
      handlers.result!(reply(3));
    });

    await render(true);
    expect(container.querySelector('[data-testid="ping-chart"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ping-stop"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ping-stats"]')?.textContent).toContain(
      "Received: 3"
    );
  });
});
