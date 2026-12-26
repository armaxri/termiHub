/**
 * The line a collapsed settings group's header shows beside its label (#9105),
 * so what it holds reads without opening it: serial's "Line settings" says
 * "8-N-1, no flow control (the usual setting)".
 *
 * Keyed by the schema group's key, so desktop and agent-hosted forms of the
 * same backend schema show the same line. A group with no entry shows none.
 */
import { t, tf } from "@/i18n/catalog";

/** Key of serial's collapsed framing group (`LINE_SETTINGS_GROUP_KEY` in core). */
export const SERIAL_LINE_SETTINGS_GROUP = "lineSettings";

/** A stored framing value (numeric string or number) as text, or `fallback`. */
function text(value: unknown, fallback: string): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  return fallback;
}

/** How the flow control reads in the summary. */
function flowText(flow: string): string {
  switch (flow) {
    case "none":
      return t("serialFraming.flow.none");
    case "hardware":
      return t("serialFraming.flow.hardware");
    case "software":
      return t("serialFraming.flow.software");
    default:
      return tf("serialFraming.flow.other", { flow });
  }
}

/**
 * The serial framing as "<data bits>-<parity letter>-<stop bits>" plus the flow
 * control, from the form's values (schema defaults already applied; a missing
 * value falls back to the backend default, 8-N-1 with no flow control).
 */
export function serialFramingSummary(values: Record<string, unknown>): string {
  const dataBits = text(values.dataBits, "8");
  const parity = text(values.parity, "none");
  const stopBits = text(values.stopBits, "1");
  const flow = text(values.flowControl, "none");
  const frame = `${dataBits}-${parity.charAt(0).toUpperCase()}-${stopBits}`;
  if (frame === "8-N-1" && flow === "none") return tf("serialFraming.usual", { frame });
  return tf("serialFraming.summary", { frame, flow: flowText(flow) });
}

/** The summary line for the group `groupKey`, or `undefined` when it has none. */
export function settingsGroupSummary(
  groupKey: string,
  values: Record<string, unknown>
): string | undefined {
  return groupKey === SERIAL_LINE_SETTINGS_GROUP ? serialFramingSummary(values) : undefined;
}
