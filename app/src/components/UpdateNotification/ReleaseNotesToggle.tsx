import { ScrollText } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

/** Props for {@link ReleaseNotesToggle}. */
export interface ReleaseNotesToggleProps {
  /** Whether the notes show. */
  expanded: boolean;
  onToggle: () => void;
  /** The words while the notes are hidden, e.g. "What's new in v0.2.0". */
  label: string;
  /** Id of the {@link ReleaseNotes} box it shows and hides. */
  controls: string;
  "data-testid"?: string;
}

/**
 * The button that shows and hides a release's notes in place (#8575). The
 * update popup and Settings ▸ Updates both use it, next to their actions.
 */
export function ReleaseNotesToggle({
  expanded,
  onToggle,
  label,
  controls,
  "data-testid": testId,
}: ReleaseNotesToggleProps) {
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={<ScrollText size={ICON_SIZE.xs} />}
      onClick={onToggle}
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      data-testid={testId}
    >
      {expanded ? "Hide what's new" : label}
    </Button>
  );
}
