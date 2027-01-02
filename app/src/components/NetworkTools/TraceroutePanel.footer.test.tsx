/**
 * Regression tests for the Traceroute footer and hop rows:
 *  - the completed footer never renders "NaN" or a misleading "0 ms" when the
 *    last hop had no valid RTT (#1359),
 *  - a "stopped" footer appears after Stop (previously the table just froze),
 *  - the footer says whether the target was reached and gives the target's
 *    round trip, not a route-wide average (#6835), and
 *  - the Router cell shows the name over its ip and an explained "No reply" (#6835,
 *    #10078).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkTraceroute, onTracerouteHop, onTracerouteComplete } from "@/services/networkApi";
import { TraceroutePanel } from "./TraceroutePanel";
import type { TracerouteHop } from "@/types/network";
import { withTooltip } from "@/test/tooltip";

vi.mock("@/services/networkApi", () => ({
  networkTraceroute: vi.fn(() => Promise.resolve("task-1")),
  networkTracerouteCancel: vi.fn(() => Promise.resolve()),
  onTracerouteHop: vi.fn(() => Promise.resolve(() => {})),
  onTracerouteComplete: vi.fn(() => Promise.resolve(() => {})),
  onTracerouteError: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function start() {
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-testid="traceroute-run"]')!.click();
  });
  await flush();
}

async function emitHop(hop: TracerouteHop) {
  const cb = vi.mocked(onTracerouteHop).mock.calls[0][0];
  await act(async () => {
    cb({ taskId: "task-1", hop });
  });
  await flush();
}

async function emitComplete() {
  const cb = vi.mocked(onTracerouteComplete).mock.calls[0][0];
  await act(async () => {
    cb({ taskId: "task-1" });
  });
  await flush();
}

function footerText(): string {
  return container.querySelector('[data-testid="traceroute-footer"]')?.textContent ?? "";
}

describe("TraceroutePanel — footer", () => {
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

  it("omits the round trip (no NaN, no misleading 0 ms) when the last hop has no valid RTT", async () => {
    await act(async () => {
      root.render(withTooltip(<TraceroutePanel prefillHost="example.com" />));
    });
    await start();
    await emitHop({ hop: 1, ip: undefined, rttMs: [null, null, null] });
    await emitComplete();

    const text = footerText();
    expect(text).toBe("Did not reach example.com after 1 hop");
    expect(text).not.toContain("NaN");
    expect(text).not.toContain("ms");
  });

  it("says the target was reached, in how many hops, and its round trip", async () => {
    await act(async () => {
      root.render(withTooltip(<TraceroutePanel prefillHost="example.com" />));
    });
    await start();
    await emitHop({ hop: 1, ip: "192.168.1.1", rttMs: [1, 1, 1] });
    await emitHop({ hop: 2, ip: "1.1.1.1", rttMs: [10, 20, 30] });
    await emitComplete();

    expect(footerText()).toBe("Reached example.com in 2 hops · 20 ms round trip");
    expect(footerText()).not.toContain("avg");
  });

  it("keeps the finished run's target in the footer when the form is edited", async () => {
    await act(async () => {
      root.render(withTooltip(<TraceroutePanel prefillHost="example.com" />));
    });
    await start();
    await emitHop({ hop: 1, ip: "1.1.1.1", rttMs: [5, 5, 5] });
    await emitComplete();
    const input = container.querySelector<HTMLInputElement>('[data-testid="traceroute-host"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "other.example");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(footerText()).toContain("Reached example.com");
  });

  it("never renders NaN when the trace completes with zero hops", async () => {
    await act(async () => {
      root.render(withTooltip(<TraceroutePanel prefillHost="example.com" />));
    });
    await start();
    await emitComplete();

    expect(footerText()).not.toContain("NaN");
  });

  it("says the trace stopped after Stop (#9810)", async () => {
    await act(async () => {
      root.render(withTooltip(<TraceroutePanel prefillHost="example.com" />));
    });
    await start();
    await emitHop({ hop: 1, ip: "1.1.1.1", rttMs: [10, 20, 30] });

    // Stop is the danger-variant button shown while running.
    await act(async () => {
      container.querySelector<HTMLButtonElement>(".ui-btn--danger")!.click();
    });
    await flush();

    expect(footerText()).toBe("Trace stopped after 1 hop");
    expect(networkTraceroute).toHaveBeenCalledTimes(1);
  });

  it("tags each hop row and cell so the live suite can read them (#4964)", async () => {
    await act(async () => {
      root.render(withTooltip(<TraceroutePanel prefillHost="example.com" />));
    });
    await start();
    await emitHop({ hop: 1, ip: "10.0.0.1", rttMs: [1.25, null, 3] });

    const cell = (key: string) =>
      container.querySelector(`[data-testid="traceroute-hop-0-${key}"]`)?.textContent;
    expect(container.querySelector('[data-testid="traceroute-hop-0"]')).not.toBeNull();
    expect(cell("hop")).toBe("1");
    expect(cell("ip")).toBe("10.0.0.1");
    expect(cell("rtt1")).toBe("1.3ms");
    expect(cell("rtt2")).toBe("—");
    expect(cell("rtt3")).toBe("3.0ms");
  });

  it("labels the address column Router and shows a resolved name with its address", async () => {
    await act(async () => {
      root.render(withTooltip(<TraceroutePanel prefillHost="example.com" />));
    });
    await start();
    await emitHop({ hop: 1, ip: "192.168.1.1", host: "fritz.box", rttMs: [1, 1, 1] });
    // An agent from before #6835 echoes the address as `host`: shown once.
    await emitHop({ hop: 2, ip: "10.20.0.1", host: "10.20.0.1", rttMs: [7, 7, 7] });

    const headers = Array.from(container.querySelectorAll("th")).map((th) => th.textContent);
    expect(headers).toContain("Router");
    expect(headers).not.toContain("Host");
    const cell = (row: number) =>
      container.querySelector(`[data-testid="traceroute-hop-${row}-ip"]`)?.textContent;
    // The name, then the address on its own line, no brackets (#10078).
    expect(cell(0)).toBe("fritz.box192.168.1.1");
    expect(cell(1)).toBe("10.20.0.1");
  });

  it("puts the router's address under its name and breaks the name only at dots (#10078)", async () => {
    await act(async () => {
      root.render(withTooltip(<TraceroutePanel prefillHost="example.com" />));
    });
    await start();
    await emitHop({
      hop: 1,
      ip: "72.14.215.85",
      host: "ae-12.core1.fra.isp.example.net",
      rttMs: [1, 1, 1],
    });

    const cell = container.querySelector('[data-testid="traceroute-hop-0-ip"]')!;
    const name = cell.querySelector(".network-panel__router-name")!;
    const ip = cell.querySelector(".network-panel__router-ip")!;
    expect(name.textContent).toBe("ae-12.core1.fra.isp.example.net");
    expect(ip.textContent).toBe("72.14.215.85");
    expect(cell.textContent).not.toContain("(");
    // Break opportunities only after the dots: one <wbr> per dot in the name.
    expect(name.querySelectorAll("wbr")).toHaveLength(5);
    expect(name.querySelector(".network-panel__host")).not.toBeNull();
  });

  it("shows a silent hop as an explained No reply, not * * *", async () => {
    await act(async () => {
      root.render(withTooltip(<TraceroutePanel prefillHost="example.com" />));
    });
    await start();
    await emitHop({ hop: 1, rttMs: [null, null, null] });

    const cell = container.querySelector('[data-testid="traceroute-hop-0-ip"]')!;
    expect(cell.textContent).toBe("No reply");
    expect(cell.textContent).not.toContain("*");
    const label = cell.querySelector<HTMLElement>(".network-panel__no-reply")!;
    // Focusable, so keyboard users reach the explanation too.
    expect(label.tabIndex).toBe(0);
    await act(async () => {
      label.focus();
    });
    await flush();
    expect(document.body.textContent).toContain("does not mean the route breaks here");
  });
});
