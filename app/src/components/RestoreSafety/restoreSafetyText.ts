import type { RestoreSafetyNotice as Notice } from "@/types/backup";

/** "Macros and Settings", "Macros, Settings and Plugins". */
export function partsText(labels: string[]): string {
  const lower = labels.map((l) => l.toLowerCase());
  if (lower.length <= 1) return lower[0] ?? "data";
  return `${lower.slice(0, -1).join(", ")} and ${lower[lower.length - 1]}`;
}

/** What Undo restore does, shown before it runs. */
export function undoConfirmText(notice: Notice): string {
  const parts = partsText(notice.record.sections);
  const credentials = notice.record.credentials ? ", credentials included," : "";
  return `Undo restore puts your previous ${parts}${credentials} back and restarts termiHub, asking first if open work would end.`;
}
