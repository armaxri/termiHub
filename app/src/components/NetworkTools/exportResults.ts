import { save } from "@/services/nativeDialog";
import { toast } from "@/components/ui";
import { saveExportFile } from "@/services/api";
import { frontendLog } from "@/utils/frontendLog";
import type {
  DnsRecord,
  OpenPort,
  PingResult,
  PingSweepResult,
  TracerouteHop,
} from "@/types/network";
import { errorMessage } from "@/utils/errorMessage";
import { savedFileName, toastSavedFile } from "@/utils/savedFileToast";
import { serviceForPort } from "./wellKnownPorts";
import { hopRouterName } from "./tracerouteText";

/** A single scanned host/port result, as rendered by the Port Scanner panel. */
export interface PortScanExportRow {
  host: string;
  port: number;
  state: string;
  latencyMs?: number | null;
}

/** A CSV cell value; nullish renders as an empty cell. */
type CsvValue = string | number | boolean | null | undefined;

/**
 * A tool's results as a plain table — the one shape both the CSV export and
 * the run history use, so a recorded run exports exactly like a
 * live one.
 */
export interface ResultTable {
  columns: string[];
  rows: (string | number | boolean | null)[][];
}

/**
 * Leading characters a spreadsheet (Excel, LibreOffice, Sheets) may interpret
 * as the start of a formula or DDE payload.
 */
const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

/**
 * Escape a single CSV cell.
 *
 * String cells that start with a formula trigger (`=`, `+`, `-`, `@`, TAB, CR)
 * get a leading `'` so a spreadsheet shows them as text instead of evaluating
 * them (OWASP CSV injection). Exported tables carry strings that
 * remote parties control — DNS TXT values, PTR hostnames, process names, HTTP
 * error strings. Only strings are touched, so negative numbers stay numeric.
 * RFC 4180 quoting (when the cell holds `,`, `"`, CR or LF) is applied after.
 */
function csvCell(value: CsvValue): string {
  let text = value == null ? "" : String(value);
  if (typeof value === "string" && FORMULA_TRIGGER.test(text)) text = `'${text}`;
  // eslint-disable-next-line copy/copy-style -- RFC 4180 CSV quoting, not copy
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Build a trailing-newline CSV document from a result table. */
export function tableToCsv({ columns, rows }: ResultTable): string {
  return [columns, ...rows].map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}

/** Ping replies as a table (one row per reply). */
export function pingResultsTable(results: PingResult[]): ResultTable {
  return {
    columns: ["seq", "latency_ms", "ttl", "timed_out", "tcp_fallback"],
    rows: results.map((r) => [r.seq, r.latencyMs ?? "", r.ttl ?? "", r.timedOut, r.tcpFallback]),
  };
}

/**
 * Traceroute hops as a table (one row per hop: the router's address, its
 * reverse-DNS name when it has one (#6835), and three RTT columns).
 */
export function tracerouteHopsTable(hops: TracerouteHop[]): ResultTable {
  return {
    columns: ["hop", "host", "name", "rtt1_ms", "rtt2_ms", "rtt3_ms"],
    rows: hops.map((h) => [
      h.hop,
      h.ip ?? "",
      hopRouterName(h) ?? "",
      h.rttMs[0] ?? "",
      h.rttMs[1] ?? "",
      h.rttMs[2] ?? "",
    ]),
  };
}

/** Port-scan results as a table (one row per probed port). */
export function portScanResultsTable(results: PortScanExportRow[]): ResultTable {
  return {
    columns: ["host", "port", "service", "state", "latency_ms"],
    rows: results.map((r) => [
      r.host,
      r.port,
      serviceForPort(r.port) ?? "",
      r.state,
      r.latencyMs ?? "",
    ]),
  };
}

/** DNS records as a table (one row per record). */
export function dnsRecordsTable(records: DnsRecord[]): ResultTable {
  return {
    columns: ["type", "name", "value", "ttl"],
    rows: records.map((r) => [r.recordType, r.name, r.value, r.ttl]),
  };
}

/** Ping-sweep responders as a table (one row per responding host). */
export function pingSweepResultsTable(results: PingSweepResult[]): ResultTable {
  return {
    columns: ["host", "hostname", "latency_ms"],
    rows: results.map((r) => [r.host, r.hostname ?? "", r.latencyMs ?? ""]),
  };
}

/** Listening ports as a table (one row per socket). */
export function openPortsTable(ports: OpenPort[]): ResultTable {
  return {
    columns: ["protocol", "local_addr", "pid", "process"],
    rows: ports.map((p) => [p.protocol, p.localAddr, p.pid ?? "", p.process ?? ""]),
  };
}

/** Serialize ping replies to CSV (one row per reply). */
export function pingResultsToCsv(results: PingResult[]): string {
  return tableToCsv(pingResultsTable(results));
}

/** Serialize traceroute hops to CSV (one row per hop, three RTT columns). */
export function tracerouteHopsToCsv(hops: TracerouteHop[]): string {
  return tableToCsv(tracerouteHopsTable(hops));
}

/** Serialize port-scan results to CSV (one row per probed port). */
export function portScanResultsToCsv(results: PortScanExportRow[]): string {
  return tableToCsv(portScanResultsTable(results));
}

/** Serialize DNS records to CSV (one row per record). */
export function dnsRecordsToCsv(records: DnsRecord[]): string {
  return tableToCsv(dnsRecordsTable(records));
}

/** Serialize listening ports to CSV (one row per socket, #9808). */
export function openPortsToCsv(ports: OpenPort[]): string {
  return tableToCsv(openPortsTable(ports));
}

/**
 * Prompt for a save location and save network-tool results to it, atomically
 * and verified like every other export (#10200): a failed save keeps the file
 * that was there.
 *
 * The shared saved-file toast names the file and leads to it; a failure raises
 * the shared failure toast. A cancelled dialog (no path chosen) is a no-op with
 * no toast.
 *
 * @param defaultBaseName File name stem, without extension (e.g. `ping-example.com`).
 * @param content The full file contents to write.
 * @param extension File extension without the dot (defaults to `csv`).
 */
export async function exportNetworkResults(
  defaultBaseName: string,
  content: string,
  extension = "csv"
): Promise<void> {
  try {
    // Hosts may contain path-hostile characters (a CIDR's `/`, IPv6 `:`); keep
    // the suggested file name filesystem-safe.
    const safeName = defaultBaseName.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "results";
    const filePath = await save({
      title: "Export results",
      defaultPath: `${safeName}.${extension}`,
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (!filePath) return; // user cancelled the dialog
    await saveExportFile(filePath, content, { private: false, plainText: true });
    toastSavedFile({
      title: `Saved the results ${savedFileName(filePath)}`,
      path: filePath,
      testId: "network-export-saved",
    });
  } catch (err) {
    frontendLog("network_export", `Export failed: ${errorMessage(err)}`);
    toast.failure({ title: "Couldn't export results", reason: err });
  }
}
