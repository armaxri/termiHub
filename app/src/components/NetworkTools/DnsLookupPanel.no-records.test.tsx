/**
 * DNS lookup's empty answer (#8815): a name that exists but has no record of
 * the asked type (NODATA) is a calm empty state with one-click "Try A / ANY",
 * recorded as a completed run, never "Name not found". Counts read "1 record",
 * "2 records", never "record(s)".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkDnsLookup } from "@/services/networkApi";
import { recordToolRun } from "./runHistory";
import { DnsLookupPanel } from "./DnsLookupPanel";

vi.mock("@/services/networkApi", () => ({
  networkDnsLookup: vi.fn(() => Promise.resolve({ records: [], queryMs: 7 })),
}));

vi.mock("./runHistory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./runHistory")>()),
  recordToolRun: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

const q = <T extends Element = HTMLElement>(testId: string) =>
  container.querySelector<T>(`[data-testid="${testId}"]`);

async function run(): Promise<void> {
  await act(async () => {
    q<HTMLButtonElement>("dns-run")!.click();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("DnsLookupPanel — empty answer (#8815)", () => {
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

  it("shows an empty answer, not a failure, and records the run as completed", async () => {
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="github.com" />);
    });
    await run();

    const empty = q("dns-no-records");
    expect(empty).not.toBeNull();
    expect(empty!.textContent).toContain("No A records for github.com.");
    expect(empty!.textContent).toContain("The name exists");
    expect(container.textContent).not.toContain("Name not found");
    expect(container.querySelector(".network-error")).toBeNull();
    expect(container.textContent).toContain("0 records found");

    expect(recordToolRun).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed", summary: "0 A records in 7ms" })
    );
  });

  it("offers two other record types, without the one just asked for", async () => {
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="github.com" />);
    });
    await run();
    expect(q("dns-try-a")).toBeNull();
    expect(q("dns-try-aaaa")?.textContent).toBe("Try AAAA");
    expect(q("dns-try-any")?.textContent).toBe("Try ANY");
  });

  it("re-runs the same name with the chosen type in one click", async () => {
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="github.com" />);
    });
    await run();
    vi.mocked(networkDnsLookup).mockResolvedValueOnce({
      records: [{ recordType: "AAAA", name: "github.com.", value: "2001:db8::1", ttl: 60 }],
      queryMs: 4,
    });

    await act(async () => {
      q<HTMLButtonElement>("dns-try-aaaa")!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(networkDnsLookup).toHaveBeenLastCalledWith("github.com", "AAAA", undefined, undefined);
    expect(container.textContent).toContain("2001:db8::1");
    expect(q("dns-no-records")).toBeNull();
    expect(container.textContent).toContain("1 record found");
    expect(recordToolRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "completed", summary: "1 AAAA record in 4ms" })
    );
  });

  it("clears the empty answer when a lookup fails", async () => {
    await act(async () => {
      root.render(<DnsLookupPanel prefillHost="github.com" />);
    });
    await run();
    vi.mocked(networkDnsLookup).mockRejectedValueOnce(new Error("NXDOMAIN"));
    await run();
    expect(q("dns-no-records")).toBeNull();
    expect(container.textContent).toContain("Name not found");
  });
});
