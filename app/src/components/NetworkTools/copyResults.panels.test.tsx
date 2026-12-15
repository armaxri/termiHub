/**
 * Copying network tool results (#7087): Copy beside Export copies the summary
 * and the results tab-separated, and a result row's menu offers Copy address
 * (Copy value for DNS) and Copy row.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";

import { toast } from "@/components/ui";
import {
  networkDnsLookup,
  onPingResult,
  onTracerouteComplete,
  onTracerouteHop,
} from "@/services/networkApi";
import type { TracerouteHop } from "@/types/network";
import { withTooltip } from "@/test/tooltip";
import { DnsLookupPanel } from "./DnsLookupPanel";
import { PingPanel } from "./PingPanel";
import { TraceroutePanel } from "./TraceroutePanel";

vi.mock("@/services/networkApi", () => ({
  networkDnsLookup: vi.fn(() => Promise.resolve({ records: [], queryMs: 0 })),
  networkTraceroute: vi.fn(() => Promise.resolve("task-1")),
  networkTracerouteCancel: vi.fn(() => Promise.resolve()),
  onTracerouteHop: vi.fn(() => Promise.resolve(() => {})),
  onTracerouteComplete: vi.fn(() => Promise.resolve(() => {})),
  onTracerouteError: vi.fn(() => Promise.resolve(() => {})),
  networkPingStart: vi.fn(() => Promise.resolve("task-1")),
  networkPingStop: vi.fn(() => Promise.resolve()),
  onPingResult: vi.fn(() => Promise.resolve(() => {})),
  onPingComplete: vi.fn(() => Promise.resolve(() => {})),
  onPingError: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function click(testId: string) {
  await act(async () => {
    q(testId)!.click();
  });
  await flush();
}

function rightClick(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
    );
  });
}

async function selectItem(testId: string) {
  const item = q(testId)!;
  await act(async () => {
    item.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    item.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    item.click();
  });
  await flush();
}

async function traceroute(hops: TracerouteHop[]) {
  await act(async () => {
    root.render(withTooltip(<TraceroutePanel prefillHost="example.com" />));
  });
  await click("traceroute-run");
  const onHop = vi.mocked(onTracerouteHop).mock.calls[0][0];
  for (const hop of hops) {
    await act(async () => onHop({ taskId: "task-1", hop }));
  }
  const onComplete = vi.mocked(onTracerouteComplete).mock.calls[0][0];
  await act(async () => onComplete({ taskId: "task-1" }));
  await flush();
}

describe("copying network tool results (#7087)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(writeText).mockResolvedValue(undefined);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("keeps Copy disabled until a traceroute has hops", async () => {
    await act(async () => {
      root.render(withTooltip(<TraceroutePanel prefillHost="example.com" />));
    });
    expect((q("traceroute-copy") as HTMLButtonElement).disabled).toBe(true);
  });

  it("copies a traceroute as its outcome then the hops tab-separated", async () => {
    const success = vi.spyOn(toast, "success").mockImplementation(() => "id");
    await traceroute([
      { hop: 1, ip: "192.168.1.1", rttMs: [1, 2, 3] },
      { hop: 2, ip: "93.184.215.14", rttMs: [20, 21, 22] },
    ]);

    await click("traceroute-copy");

    expect(writeText).toHaveBeenCalledWith(
      [
        "Traceroute example.com",
        "Reached example.com in 2 hops · 21 ms round trip",
        "",
        "hop\thost\tname\trtt1 (ms)\trtt2 (ms)\trtt3 (ms)",
        "1\t192.168.1.1\t\t1\t2\t3",
        "2\t93.184.215.14\t\t20\t21\t22",
      ].join("\n")
    );
    expect(success).toHaveBeenCalledWith("Copied the results");
  });

  it("offers Copy address and Copy row in a hop's menu, above its tools", async () => {
    const success = vi.spyOn(toast, "success").mockImplementation(() => "id");
    await traceroute([{ hop: 1, ip: "192.168.1.1", rttMs: [1, 2, 3] }]);

    rightClick(q("traceroute-hop-0")!);
    const menu = q("row-menu-traceroute-hop")!;
    const items = [...menu.querySelectorAll("[role='menuitem']")].map((i) => i.textContent);
    expect(items.slice(0, 2)).toEqual(["Copy address", "Copy row"]);
    expect(items.length).toBeGreaterThan(2);

    await selectItem("row-copy-traceroute-hop-address");
    expect(writeText).toHaveBeenCalledWith("192.168.1.1");
    expect(success).toHaveBeenCalledWith("Copied the address");
  });

  it("copies a DNS lookup with its server, and a record's value from its menu", async () => {
    vi.spyOn(toast, "success").mockImplementation(() => "id");
    vi.mocked(networkDnsLookup).mockResolvedValueOnce({
      records: [{ recordType: "TXT", name: "example.com", value: "v=spf1 -all", ttl: 300 }],
      queryMs: 12,
    });
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="example.com" />);
    });
    await click("dns-run");

    await click("dns-copy");
    expect(writeText).toHaveBeenLastCalledWith(
      [
        "DNS lookup example.com (A) · DNS server: system default",
        "Query time: 12ms · 1 record(s) found",
        "",
        "type\tname\tvalue\tttl",
        "TXT\texample.com\tv=spf1 -all\t300",
      ].join("\n")
    );

    rightClick(q("dns-result-0")!);
    await selectItem("row-copy-dns-result-value");
    expect(writeText).toHaveBeenLastCalledWith("v=spf1 -all");
  });

  it("copies a ping's stats lines with its replies", async () => {
    vi.spyOn(toast, "success").mockImplementation(() => "id");
    await act(async () => {
      root.render(<PingPanel prefillHost="example.com" />);
    });
    expect((q("ping-copy") as HTMLButtonElement).disabled).toBe(true);
    await click("ping-start");
    const onResult = vi.mocked(onPingResult).mock.calls[0][0];
    await act(async () =>
      onResult({
        taskId: "task-1",
        result: { seq: 1, latencyMs: 10, ttl: 64, timedOut: false, tcpFallback: false },
      })
    );
    await flush();

    await click("ping-copy");
    const text = vi.mocked(writeText).mock.calls[0][0];
    const lines = text.split("\n");
    expect(lines[0]).toBe("Ping example.com");
    expect(lines[1]).toBe("Sent: 1 · Received: 1 · Loss: 0.0%");
    expect(lines[2]).toMatch(/^RTT: min=/);
    expect(lines.slice(4)).toEqual([
      "seq\tlatency (ms)\tttl\ttimed out\ttcp fallback",
      "1\t10\t64\tfalse\tfalse",
    ]);
  });

  it("shows a failure toast and no success when the clipboard refuses", async () => {
    vi.mocked(writeText).mockRejectedValueOnce(new Error("denied"));
    const success = vi.spyOn(toast, "success").mockImplementation(() => "id");
    const failure = vi.spyOn(toast, "failure").mockImplementation(() => "id");
    await traceroute([{ hop: 1, ip: "192.168.1.1", rttMs: [1, 2, 3] }]);

    await click("traceroute-copy");

    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't copy the results" })
    );
    expect(success).not.toHaveBeenCalled();
  });
});
