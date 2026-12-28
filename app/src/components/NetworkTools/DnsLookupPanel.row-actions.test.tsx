/**
 * DNS result rows lead somewhere (#9812): an address or a name a lookup
 * resolved offers Ping, Traceroute and Port check under the copy entries, a
 * name also Look up; a TXT value offers only the copies.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkDnsLookup } from "@/services/networkApi";

const openNetworkDiagnosticTab = vi.fn();
vi.mock("@/store/appStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/store/appStore")>();
  const useAppStore = Object.assign(
    (select: (s: object) => unknown) =>
      select({ ...actual.useAppStore.getState(), openNetworkDiagnosticTab }),
    actual.useAppStore
  );
  return { ...actual, useAppStore };
});

vi.mock("@/services/networkApi", () => ({
  networkDnsLookup: vi.fn(),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

import { DnsLookupPanel } from "./DnsLookupPanel";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

async function lookUp() {
  await act(async () => {
    root.render(<DnsLookupPanel prefillHost="example.com" />);
  });
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-testid="dns-run"]')!.click();
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function rightClick(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
    );
  });
}

/** The menu's item test ids, in order. */
function menuItems(): string[] {
  const menu = q("row-menu-dns-result");
  return Array.from(menu?.querySelectorAll<HTMLElement>("[data-testid]") ?? []).map(
    (el) => el.dataset.testid ?? ""
  );
}

describe("DnsLookupPanel — row actions (#9812)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.mocked(networkDnsLookup).mockResolvedValue({
      queryMs: 12,
      records: [
        { recordType: "A", name: "example.com", value: "93.184.215.14", ttl: 60 },
        { recordType: "CNAME", name: "www.example.com", value: "edge.example.net.", ttl: 60 },
        { recordType: "TXT", name: "example.com", value: "v=spf1 -all", ttl: 60 },
      ],
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("offers Ping, Traceroute and Port check on an address, after the copies", async () => {
    await lookUp();
    rightClick(q("dns-result-0")!);

    const items = menuItems();
    expect(items.indexOf("row-copy-dns-result-value")).toBeLessThan(
      items.indexOf("row-action-dns-result-ping")
    );
    expect(items).toEqual(
      expect.arrayContaining([
        "row-action-dns-result-ping",
        "row-action-dns-result-traceroute",
        "row-action-dns-result-scan-ports",
      ])
    );

    act(() => q("row-action-dns-result-ping")!.click());
    expect(openNetworkDiagnosticTab).toHaveBeenCalledWith(
      "ping",
      "93.184.215.14",
      undefined,
      undefined
    );
  });

  it("offers Look up on a name, for the name without its trailing dot", async () => {
    await lookUp();
    rightClick(q("dns-result-1")!);

    act(() => q("row-action-dns-result-look-up")!.click());
    expect(openNetworkDiagnosticTab).toHaveBeenCalledWith(
      "dns-lookup",
      "edge.example.net",
      undefined,
      undefined
    );
  });

  it("offers only the copies on a TXT value", async () => {
    await lookUp();
    rightClick(q("dns-result-2")!);

    const items = menuItems();
    expect(items).toContain("row-copy-dns-result-value");
    expect(items.some((id) => id.startsWith("row-action-"))).toBe(false);
  });
});
