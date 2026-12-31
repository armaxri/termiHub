import { EmptyState } from "@/components/ui";
import { MissingStep } from "@/components/Sidebar/MissingStep";
import { ConnectionMultiPicker } from "@/components/Automations/ConnectionMultiPicker";
import { t } from "@/i18n/catalog";
import type { SavedConnection } from "@/types/connection";

/** Props of {@link ScheduleConnectionPicker}. */
export interface ScheduleConnectionPickerProps {
  connections: readonly SavedConnection[];
  /** The chosen ids, deleted connections included. */
  selected: readonly string[];
  onChange: (connectionIds: string[]) => void;
  /** Save the first connection, offered while there is none (#9987). */
  onNewConnection?: () => void;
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
  onNewConnection,
  ...aria
}: ScheduleConnectionPickerProps) {
  const known = new Set(connections.map((c) => c.id));
  const deleted = selected.filter((id) => !known.has(id));
  if (connections.length === 0 && deleted.length === 0) {
    // What a schedule runs on, and the step that makes one (#9987).
    return (
      <EmptyState
        title={t("workflow.trigger.connections.empty")}
        description={
          onNewConnection ? (
            <MissingStep
              needs={t("schedule.needs.connection")}
              step={t("schedule.newConnection")}
              onStep={onNewConnection}
              testId="schedule-editor-new-connection"
            />
          ) : undefined
        }
        data-testid="schedule-editor-connections-empty"
      />
    );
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
