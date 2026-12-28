/**
 * DNS lookup's PTR on an IP address (#9343): the backend asks the reverse
 * name, the panel says which name it asked, the field invites an IP, and an
 * IP asked for an address (A / AAAA) offers "Try PTR" instead.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkDnsLookup } from "@/services/networkApi";
import type { DnsResult } from "@/types/network";
import { DnsLookupPanel } from "./DnsLookupPanel";

vi.mock("@/services/networkApi", () => ({
  networkDnsLookup: vi.fn(),
}));

vi.mock("./runHistory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./runHistory")>()),
  recordToolRun: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const lookup = vi.mocked(networkDnsLookup);

const PTR_ANSWER: DnsResult = {
  records: [
    {
      recordType: "PTR",
      name: "8.8.8.8.in-addr.arpa.",
      value: "dns.google.",
      ttl: 300,
    },
  ],
  queryMs: 5,
  queryName: "8.8.8.8.in-addr.arpa.",
};

let container: HTMLDivElement;
let root: Root;

const q = <T extends Element = HTMLElement>(testId: string) =>
  container.querySelector<T>(`[data-testid="${testId}"]`);

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

async function run(): Promise<void> {
  await act(async () => {
    q<HTMLButtonElement>("dns-run")!.click();
  });
  await flush();
}

async function chooseType(type: string): Promise<void> {
  await act(async () => {
    q<HTMLElement>("dns-record-type")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
  });
  await flush();
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (o) => o.textContent === type
  );
  if (!option) throw new Error(`no ${type} option`);
  await act(async () => {
    option.focus();
    option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await flush();
}

describe("DnsLookupPanel — PTR on an IP address (#9343)", () => {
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

  it("labels the field for a hostname or an IP address", async () => {
    await act(async () => {
      root.render(<DnsLookupPanel />);
    });
    expect(container.textContent).toContain("Hostname or IP");
  });

  it("hints that PTR takes an IP address", async () => {
    await act(async () => {
      root.render(<DnsLookupPanel />);
    });
    expect(container.textContent).not.toContain("Enter an IP address to find its name.");
    await chooseType("PTR");
    expect(container.textContent).toContain("Enter an IP address to find its name.");
  });

  it("shows the name of 8.8.8.8 and the reverse name it asked", async () => {
    lookup.mockResolvedValue(PTR_ANSWER);
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="8.8.8.8" />);
    });
    await chooseType("PTR");
    await run();

    expect(lookup).toHaveBeenCalledWith("8.8.8.8", "PTR", undefined, undefined);
    expect(q("dns-result-0")?.textContent).toContain("dns.google.");
    expect(q("dns-asked")?.textContent).toBe("PTR for 8.8.8.8 (8.8.8.8.in-addr.arpa)");
    // A caption above the table, not a notice (#9813).
    expect(q("dns-asked")!.classList).not.toContain("ui-callout");
    expect(q("dns-asked")!.classList).not.toContain("network-panel__info");
  });

  it("draws the IP-address hint as an info Callout with Try PTR as its action (#9813)", async () => {
    lookup.mockRejectedValue("no records found");
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="8.8.8.8" />);
    });
    await run();
    const hint = q("dns-ip-hint")!;
    expect(hint).not.toBeNull();
    expect(hint.classList).toContain("ui-callout--info");
    expect(hint.querySelector(".ui-callout__actions [data-testid='dns-try-ptr']")).not.toBeNull();
  });

  it("names the reverse name in an empty PTR answer", async () => {
    lookup.mockResolvedValue({ records: [], queryMs: 3, queryName: "1.0.0.10.in-addr.arpa." });
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="10.0.0.1" />);
    });
    await chooseType("PTR");
    await run();

    expect(q("dns-no-records")?.textContent).toContain(
      "No PTR records for 10.0.0.1 (1.0.0.10.in-addr.arpa)."
    );
  });

  it("does not show an asked line when the name was asked as typed", async () => {
    lookup.mockResolvedValue({
      records: [{ recordType: "A", name: "example.com.", value: "192.0.2.1", ttl: 60 }],
      queryMs: 4,
    });
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="example.com" />);
    });
    await run();
    expect(q("dns-result-0")).not.toBeNull();
    expect(q("dns-asked")).toBeNull();
    expect(q("dns-try-ptr")).toBeNull();
  });

  it("offers Try PTR when an IP address has no A record", async () => {
    lookup.mockResolvedValue({ records: [], queryMs: 3 });
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="8.8.8.8" />);
    });
    await run();

    expect(q("dns-try-ptr")?.textContent).toBe("Try PTR");
    expect(q("dns-try-aaaa")).toBeNull();
    expect(q("dns-try-any")).toBeNull();

    lookup.mockResolvedValue(PTR_ANSWER);
    await act(async () => {
      q<HTMLButtonElement>("dns-try-ptr")!.click();
    });
    await flush();
    await flush();
    expect(lookup).toHaveBeenLastCalledWith("8.8.8.8", "PTR", undefined, undefined);
  });

  it("offers Try PTR when an IPv6 address asked for AAAA is not found", async () => {
    lookup.mockRejectedValue(new Error("DNS resolution failed for 2001:db8::7: no records"));
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="2001:db8::7" />);
    });
    await chooseType("AAAA");
    await act(async () => {
      q<HTMLButtonElement>("dns-run")!.click();
    });
    await flush();

    expect(q("dns-try-ptr")?.textContent).toBe("Try PTR");
  });
});
