/**
 * Tests for DnsLookupPanel after the Button-primitive migration: the Run action
 * is the shared Button, is disabled without a hostname, runs the lookup, and
 * surfaces the error inline on failure.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkDnsLookup } from "@/services/networkApi";
import { DnsLookupPanel } from "./DnsLookupPanel";

vi.mock("@/services/networkApi", () => ({
  networkDnsLookup: vi.fn(() => Promise.resolve({ records: [], queryMs: 0 })),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("DnsLookupPanel — Button migration", () => {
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

  it("renders Run as a shared primary Button, disabled without a hostname", async () => {
    await act(async () => {
      root.render(<DnsLookupPanel />);
    });
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="dns-run"]')!;
    expect(btn).not.toBeNull();
    expect(btn.classList.contains("ui-btn")).toBe(true);
    expect(btn.classList.contains("ui-btn--primary")).toBe(true);
    expect(btn.disabled).toBe(true);
  });

  it("runs the lookup and renders records", async () => {
    vi.mocked(networkDnsLookup).mockResolvedValueOnce({
      records: [{ recordType: "A", name: "example.com", value: "93.184.216.34", ttl: 300 }],
      queryMs: 12,
    });
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="example.com" />);
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="dns-run"]')!.click();
    });
    await flush();

    expect(networkDnsLookup).toHaveBeenCalledWith("example.com", "A", undefined, undefined);
    expect(container.textContent).toContain("93.184.216.34");
  });

  it("wraps the name and value and keeps the type and TTL on one line (#9811)", async () => {
    vi.mocked(networkDnsLookup).mockResolvedValueOnce({
      records: [
        {
          recordType: "AAAA",
          name: "example.com",
          value: "2606:2800:21f:cb07:6820:80da:af6b:8b2c",
          ttl: 3600,
        },
      ],
      queryMs: 12,
    });
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="example.com" />);
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="dns-run"]')!.click();
    });
    await flush();

    const cells = Array.from(
      container.querySelectorAll<HTMLTableCellElement>('[data-testid="dns-result-0"] td')
    );
    const fit = cells.map((td) =>
      td.classList.contains("network-panel__cell--wrap")
        ? "wrap"
        : td.classList.contains("network-panel__cell--nowrap")
          ? "nowrap"
          : "-"
    );
    // Type, Name, Value, TTL; the actions cell has its own rule.
    expect(fit.slice(0, 4)).toEqual(["nowrap", "wrap", "wrap", "nowrap"]);
  });

  it("breaks a long name and value only at dots (#10078)", async () => {
    vi.mocked(networkDnsLookup).mockResolvedValueOnce({
      records: [
        {
          recordType: "CNAME",
          name: "www.example.com",
          value: "ae-12.edge.cdn.example.net",
          ttl: 300,
        },
      ],
      queryMs: 12,
    });
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="www.example.com" />);
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="dns-run"]')!.click();
    });
    await flush();

    const cells = Array.from(
      container.querySelectorAll<HTMLTableCellElement>('[data-testid="dns-result-0"] td')
    );
    const [name, value] = [cells[1], cells[2]];
    expect(name.querySelector(".network-panel__host")).not.toBeNull();
    expect(value.querySelector(".network-panel__host")).not.toBeNull();
    expect(value.querySelectorAll("wbr")).toHaveLength(4);
    // The cell still reads, and copies, as the plain value.
    expect(value.textContent).toBe("ae-12.edge.cdn.example.net");
  });

  it("swaps Start for Stop while in flight, like every other tool (#9810)", async () => {
    // #1344 moved pending off the gray "Querying…" footer; #9810 swaps Start
    // for Stop while the lookup runs, as the streaming tools do.
    let resolve!: (v: { records: []; queryMs: number }) => void;
    vi.mocked(networkDnsLookup).mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        })
    );
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="example.com" />);
    });

    const btn = container.querySelector<HTMLButtonElement>('[data-testid="dns-run"]')!;
    await act(async () => {
      btn.click();
    });

    expect(container.querySelector('[data-testid="dns-run"]')).toBeNull();
    expect(container.querySelector('[data-testid="dns-cancel"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="dns-footer"]')?.textContent).toBe("Looking up…");
    // The old gray-footer pending indicator is gone.
    expect(container.textContent).not.toContain("Querying…");

    await act(async () => {
      resolve({ records: [], queryMs: 5 });
      await Promise.resolve();
    });

    const after = container.querySelector<HTMLButtonElement>('[data-testid="dns-run"]')!;
    expect(after.getAttribute("aria-busy")).toBeNull();
  });

  it("shows the error inline when the lookup fails", async () => {
    vi.mocked(networkDnsLookup).mockRejectedValueOnce(new Error("NXDOMAIN"));
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="does-not-exist.invalid" />);
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="dns-run"]')!.click();
    });
    await flush();

    expect(container.textContent).toContain("NXDOMAIN");
  });
});
