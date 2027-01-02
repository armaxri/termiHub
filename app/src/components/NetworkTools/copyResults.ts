/**
 * Copying network tool results as plain text (#7087): the panel's summary
 * lines first, then its result table tab-separated, which pastes as a table
 * into a spreadsheet and stays readable in a ticket or chat.
 */

import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";

import { toast } from "@/components/ui";
import { t } from "@/i18n/catalog";
import type { PingStats } from "@/types/network";
import { formatLatencyMs } from "@/utils/formatters";
import type { ResultTable } from "./exportResults";

/** One cell of a {@link ResultTable}. */
type Cell = ResultTable["rows"][number][number];

/** One copy entry of a result row's menu: what it says and what it copies. */
export interface RowCopy {
  /** The `data-testid` suffix: `row-copy-${prefix}-${id}`. */
  id: "address" | "value" | "row";
  label: string;
  /** The toast that confirms the copy. */
  done: string;
  text: string;
}

/** The menu label and confirmation of a row's key copy. */
const KEY_COPY = {
  address: { label: "network.copy.address", done: "network.copy.address.done" },
  value: { label: "network.copy.value", done: "network.copy.value.done" },
} as const;

/** A cell as text: tabs and line breaks would split the TSV, so they become spaces. */
function tsvCell(value: Cell): string {
  return value == null ? "" : String(value).replace(/[\t\r\n]+/g, " ");
}

/**
 * A column name of a {@link ResultTable} as a header a person reads:
 * `latency_ms` → `latency (ms)`, `local_addr` → `local addr`.
 */
export function columnHeader(column: string): string {
  return column.replace(/_ms$/, " (ms)").replace(/_/g, " ");
}

/** One table row as a tab-separated line. */
export function rowToTsv(row: readonly Cell[]): string {
  return row.map(tsvCell).join("\t");
}

/** A result table as tab-separated text, a header line first. */
export function tableToTsv({ columns, rows }: ResultTable): string {
  return [columns.map(columnHeader), ...rows].map(rowToTsv).join("\n");
}

/**
 * A tool's results as clipboard text: the non-empty `summary` lines, a blank
 * line, then the table. A table without rows is left out.
 */
export function resultsToText(summary: (string | null | undefined)[], table?: ResultTable): string {
  const head = summary.filter((line): line is string => !!line && line.trim() !== "");
  const parts = [head.join("\n")];
  if (table && table.rows.length > 0) parts.push(tableToTsv(table));
  return parts.filter((part) => part !== "").join("\n\n");
}

/** A ping's closing (or live) stats as the two lines the panel shows. */
export function pingStatsLines(stats: PingStats): [string, string] {
  return [
    `Sent: ${stats.sent} · Received: ${stats.received} · Loss: ${stats.lossPercent.toFixed(1)}%`,
    `RTT: min=${formatLatencyMs(stats.minMs)} avg=${formatLatencyMs(stats.avgMs)} max=${formatLatencyMs(
      stats.maxMs
    )} jitter=${formatLatencyMs(stats.jitterMs)}`,
  ];
}

/**
 * A ping's stats as the panel says them, in words rather than key=value
 * (#10074): "8 sent · 7 received · 12.5% lost" and "min 11.8ms · avg 12.9ms ·
 * max 14.6ms · jitter 0.8ms". Copy keeps {@link pingStatsLines}.
 */
export function pingStatsWords(stats: PingStats): [string, string] {
  const loss = Number(stats.lossPercent.toFixed(1));
  return [
    `${stats.sent} sent · ${stats.received} received · ${loss}% lost`,
    `min ${formatLatencyMs(stats.minMs)} · avg ${formatLatencyMs(stats.avgMs)} · max ${formatLatencyMs(
      stats.maxMs
    )} · jitter ${formatLatencyMs(stats.jitterMs)}`,
  ];
}

/**
 * The copy entries of one result row: its address (or, for DNS, its value)
 * when it has one, and the whole row tab-separated.
 */
export function rowCopies(
  row: readonly Cell[] | undefined,
  key: { id: "address" | "value"; text: string | null | undefined }
): RowCopy[] {
  if (!row) return [];
  const copies: RowCopy[] = [];
  if (key.text) {
    copies.push({
      id: key.id,
      label: t(KEY_COPY[key.id].label),
      done: t(KEY_COPY[key.id].done),
      text: key.text,
    });
  }
  copies.push({
    id: "row",
    label: t("network.copy.row"),
    done: t("network.copy.row.done"),
    text: rowToTsv(row),
  });
  return copies;
}

/** What a copy holds, which names its failure toast. */
export type CopyWhat = "results" | "item";

/**
 * Put `text` on the clipboard and confirm with `done`. A failure shows a
 * failure toast titled for `what` and rejects, so an async Button skips its
 * success flash.
 */
export async function copyNetworkText(
  text: string,
  done: string,
  what: CopyWhat = "item"
): Promise<void> {
  try {
    await writeClipboard(text);
  } catch (err) {
    toast.failure({
      title: what === "results" ? t("network.copy.results.failed") : t("network.copy.failed"),
      reason: err,
    });
    throw err;
  }
  // toast-policy: no-in-place-surface — the text is on the clipboard
  toast.success(done);
}
