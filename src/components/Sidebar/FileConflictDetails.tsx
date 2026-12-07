import type { FileConflictDetails as Details } from "@/hooks/useFileMoveTransfer";
import { Chip } from "@/components/ui";
import { formatAbsoluteTime, formatBytes } from "@/utils/formatters";

interface FileConflictDetailsProps {
  /** The entry already in the destination folder. */
  existing: Details | null | undefined;
  /** The entry being written (the upload's local file). */
  incoming: Details | null | undefined;
}

/** "1.8 KB · 01/10/2026, 12:00:00", or "Unknown" when neither is known. */
function describe(details: Details | null | undefined): string {
  const parts = [formatBytes(details?.size), formatAbsoluteTime(details?.modified)].filter(
    (p) => p !== ""
  );
  return parts.length > 0 ? parts.join(" · ") : "Unknown";
}

/** Epoch milliseconds of `modified`, or `null` when missing or unparseable. */
function timeOf(details: Details | null | undefined): number | null {
  if (!details?.modified) return null;
  const ms = new Date(details.modified).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * The size and modified date of the existing and the new copy of a file, so
 * the user can tell which is newer before choosing Replace / Keep both / Skip
 * (#6621). The newer copy is marked; nothing is marked when the dates are equal
 * or one is unknown. Renders nothing when neither copy has any details.
 */
export function FileConflictDetails({ existing, incoming }: FileConflictDetailsProps) {
  if (!existing && !incoming) return null;
  const existingTime = timeOf(existing);
  const incomingTime = timeOf(incoming);
  const newer =
    existingTime === null || incomingTime === null || existingTime === incomingTime
      ? null
      : existingTime > incomingTime
        ? "existing"
        : "incoming";
  const rows = [
    { key: "existing", label: "Existing", details: existing },
    { key: "incoming", label: "New", details: incoming },
  ] as const;
  return (
    <dl className="file-conflict-details" data-testid="file-conflict-details">
      {rows.map((row) => (
        <div key={row.key} className="file-conflict-details__row">
          <dt className="file-conflict-details__label">{row.label}</dt>
          <dd className="file-conflict-details__value" data-testid={`file-conflict-${row.key}`}>
            {describe(row.details)}
            {newer === row.key && (
              <Chip label="Newer" data-testid={`file-conflict-${row.key}-newer`} />
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
