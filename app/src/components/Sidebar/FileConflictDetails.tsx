import type { FileConflictDetails as Details } from "@/hooks/useFileMoveTransfer";
import { Chip } from "@/components/ui";
import { formatAbsoluteTime, formatBytes } from "@/utils/formatters";

interface FileConflictDetailsProps {
  /** The entry already in the destination folder. */
  existing: Details | null | undefined;
  /** The entry being written (the upload's local file). */
  incoming: Details | null | undefined;
}

/**
 * "1.8 KB · 01/10/2026, 12:00:00", or "" when neither is known (an incoming
 * folder has no size or date): that copy's row is then left out (#10185).
 */
function describe(details: Details | null | undefined): string {
  return [formatBytes(details?.size), formatAbsoluteTime(details?.modified)]
    .filter((p) => p !== "")
    .join(" · ");
}

/** Epoch milliseconds of `modified`, or `null` when missing or unparseable. */
function timeOf(details: Details | null | undefined): number | null {
  if (!details?.modified) return null;
  const ms = new Date(details.modified).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * "Same size and date" when both copies have the same size and the same
 * modified date, "Same size" when the sizes match and neither date is known
 * (#10185), or `null`: the copies likely hold the same content.
 */
function identicalLabel(
  existing: Details | null | undefined,
  incoming: Details | null | undefined,
  existingTime: number | null,
  incomingTime: number | null
): string | null {
  const size = existing?.size;
  if (size == null || incoming?.size == null || size !== incoming.size) return null;
  if (existingTime === null && incomingTime === null) return "Same size";
  return existingTime === incomingTime ? "Same size and date" : null;
}

/**
 * The size and modified date of the existing and the new copy of a file, so
 * the user can tell which is newer before choosing Replace / Keep both / Skip
 * (#6621). The newer copy is marked; nothing is marked when the dates are equal
 * or one is unknown. Identical copies (same size and date) are marked as such
 * (#10185). A copy with no known detail (an incoming folder) has no row, and
 * nothing renders when neither copy has any.
 */
export function FileConflictDetails({ existing, incoming }: FileConflictDetailsProps) {
  const rows = [
    { key: "existing", label: "Existing", details: existing },
    { key: "incoming", label: "New", details: incoming },
  ]
    .map((row) => ({ ...row, text: describe(row.details) }))
    .filter((row) => row.text !== "");
  if (rows.length === 0) return null;
  const existingTime = timeOf(existing);
  const incomingTime = timeOf(incoming);
  const identical = identicalLabel(existing, incoming, existingTime, incomingTime);
  const newer =
    existingTime === null || incomingTime === null || existingTime === incomingTime
      ? null
      : existingTime > incomingTime
        ? "existing"
        : "incoming";
  return (
    <dl className="file-conflict-details" data-testid="file-conflict-details">
      {rows.map((row) => (
        <div key={row.key} className="file-conflict-details__row">
          <dt className="file-conflict-details__label">{row.label}</dt>
          <dd className="file-conflict-details__value" data-testid={`file-conflict-${row.key}`}>
            {row.text}
            {newer === row.key && (
              <Chip label="Newer" data-testid={`file-conflict-${row.key}-newer`} />
            )}
            {identical && row.key === "incoming" && (
              <Chip label={identical} data-testid="file-conflict-identical" />
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
