import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";

import { toast } from "@/components/ui";
import {
  columnHeader,
  copyNetworkText,
  pingStatsLines,
  pingStatsWords,
  resultsToText,
  rowCopies,
  rowToTsv,
  tableToTsv,
} from "./copyResults";
import { formatLatencyMs } from "@/utils/formatters";
import { dnsRecordsTable, tracerouteHopsTable } from "./exportResults";

describe("copyResults (#7087)", () => {
  beforeEach(() => {
    vi.mocked(writeText).mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("turns column names into readable headers", () => {
    expect(columnHeader("latency_ms")).toBe("latency (ms)");
    expect(columnHeader("rtt1_ms")).toBe("rtt1 (ms)");
    expect(columnHeader("local_addr")).toBe("local addr");
    expect(columnHeader("host")).toBe("host");
  });

  it("writes a table tab-separated with a header line", () => {
    const table = tracerouteHopsTable([
      { hop: 1, ip: "192.168.1.1", host: "router.lan", rttMs: [1.2, 1.4, null] },
      { hop: 2, ip: null, host: null, rttMs: [null, null, null] },
    ]);
    expect(tableToTsv(table)).toBe(
      [
        "hop\thost\tname\trtt1 (ms)\trtt2 (ms)\trtt3 (ms)",
        "1\t192.168.1.1\trouter.lan\t1.2\t1.4\t",
        "2\t\t\t\t\t",
      ].join("\n")
    );
  });

  it("keeps a cell's tabs and line breaks from splitting the row", () => {
    expect(rowToTsv(["TXT", "a\tb\nc", null, 60])).toBe("TXT\ta b c\t\t60");
  });

  it("puts the summary lines before the table, a blank line between", () => {
    const table = dnsRecordsTable([
      { recordType: "A", name: "example.com", value: "93.184.215.14", ttl: 3600 },
    ]);
    expect(resultsToText(["DNS lookup example.com (A)", null, "Query time: 23ms"], table)).toBe(
      [
        "DNS lookup example.com (A)",
        "Query time: 23ms",
        "",
        "type\tname\tvalue\tttl",
        "A\texample.com\t93.184.215.14\t3600",
      ].join("\n")
    );
  });

  it("leaves out a table without rows", () => {
    expect(resultsToText(["Ping example.com"], { columns: ["seq"], rows: [] })).toBe(
      "Ping example.com"
    );
  });

  it("keeps the copied stats text as it was (#10074)", () => {
    const [counts, rtt] = pingStatsLines({
      sent: 4,
      received: 3,
      lossPercent: 25,
      minMs: 10,
      avgMs: 12.5,
      maxMs: 15,
      jitterMs: 1.25,
    });
    expect(counts).toBe("Sent: 4 · Received: 3 · Loss: 25.0%");
    expect(rtt).toBe(
      `RTT: min=${formatLatencyMs(10)} avg=${formatLatencyMs(12.5)} max=${formatLatencyMs(15)} jitter=${formatLatencyMs(1.25)}`
    );
  });

  it("says a ping's stats in words for the panel, not key=value (#10074)", () => {
    const [counts, rtt] = pingStatsWords({
      sent: 8,
      received: 7,
      lossPercent: 12.5,
      minMs: 11.8,
      avgMs: 12.9,
      maxMs: 14.6,
      jitterMs: 0.8,
    });
    expect(counts).toBe("8 sent · 7 received · 12.5% lost");
    expect(rtt).toBe("min 11.8ms · avg 12.9ms · max 14.6ms · jitter 0.8ms");
  });

  it("offers Copy address and Copy row for a row with an address", () => {
    const copies = rowCopies(["10.0.0.1", "nas", 2], { id: "address", text: "10.0.0.1" });
    expect(copies.map((c) => [c.id, c.label, c.text])).toEqual([
      ["address", "Copy address", "10.0.0.1"],
      ["row", "Copy row", "10.0.0.1\tnas\t2"],
    ]);
  });

  it("offers Copy value for a DNS row and only Copy row without an address", () => {
    expect(rowCopies(["TXT", "x", "v=spf1", 60], { id: "value", text: "v=spf1" })[0].label).toBe(
      "Copy value"
    );
    expect(rowCopies([3, "", ""], { id: "address", text: null }).map((c) => c.id)).toEqual(["row"]);
    expect(rowCopies(undefined, { id: "address", text: "x" })).toEqual([]);
  });

  it("copies the text and confirms it", async () => {
    const success = vi.spyOn(toast, "success").mockImplementation(() => "id");
    await copyNetworkText("hello", "Copied the results");
    expect(writeText).toHaveBeenCalledWith("hello");
    expect(success).toHaveBeenCalledWith("Copied the results");
  });

  it("reports a failed copy and rejects", async () => {
    vi.mocked(writeText).mockRejectedValueOnce(new Error("denied"));
    const failure = vi.spyOn(toast, "failure").mockImplementation(() => "id");
    const success = vi.spyOn(toast, "success").mockImplementation(() => "id");
    await expect(copyNetworkText("x", "Copied", "results")).rejects.toThrow("denied");
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't copy the results" })
    );
    expect(success).not.toHaveBeenCalled();
  });
});
