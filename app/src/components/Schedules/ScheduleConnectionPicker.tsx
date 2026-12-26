import { EmptyState } from "@/components/ui";
import { ConnectionMultiPicker } from "@/components/Automations/ConnectionMultiPicker";
import { t } from "@/i18n/catalog";
import type { SavedConnection } from "@/types/connection";

/** Props of {@link ScheduleConnectionPicker}. */
export interface ScheduleConnectionPickerProps {
  connections: readonly SavedConnection[];
  /** The chosen ids, deleted connections included. */
  selected: readonly string[];
  onChange: (connectionIds: string[]) => void;
  /**
   * Injected by the field: marks the group invalid. A `group` takes no
   * `aria-invalid`, so it goes on each checkbox; the group names the error.
   */
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}

/**
 * The saved connections a schedule runs on, with the deleted ones named
 * (#6024): the shared {@link ConnectionMultiPicker} (#9305).
 */
export function ScheduleConnectionPicker({
  connections,
  selected,
  onChange,
  ...aria
}: ScheduleConnectionPickerProps) {
  const known = new Set(connections.map((c) => c.id));
  const deleted = selected.filter((id) => !known.has(id));
  if (connections.length === 0 && deleted.length === 0) {
    return <EmptyState title={t("workflow.trigger.connections.empty")} />;
  }
  return (
    <ConnectionMultiPicker
      id="schedule-editor-connections"
      aria-label="Connections"
      aria-describedby={aria["aria-describedby"]}
      aria-invalid={aria["aria-invalid"]}
      connections={connections}
      selected={selected}
      onChange={onChange}
      testIdPrefix="schedule-editor-connection"
      data-testid="schedule-editor-connections"
    />
  );
}
