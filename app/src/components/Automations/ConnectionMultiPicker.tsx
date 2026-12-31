import { useId, useMemo, useState } from "react";
import { DeletedConnections } from "@/components/Automations/DeletedConnections";
import {
  EmptyState,
  PickFolder,
  PickList,
  PickRow,
  SearchInput,
  pickCountLabel,
} from "@/components/ui";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import type { SavedConnection } from "@/types/connection";
import { connectionConfigHost } from "@/utils/connectionConfigFields";
import { useConnectionTypeName } from "@/utils/connectionTypeDisplayName";
import { groupConnectionsByFolder } from "@/utils/connectionFolderGroups";
import { noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";
import "./ConnectionMultiPicker.css";

const CONNECTION_NOUN = { one: "connection", many: "connections" };

/** Props of {@link ConnectionMultiPicker}. */
export interface ConnectionMultiPickerProps {
  /** Saved connections offered. */
  connections: readonly SavedConnection[];
  /** The chosen ids, deleted connections included. */
  selected: readonly string[];
  /** Called with the new chosen id list. */
  onChange: (connectionIds: string[]) => void;
  /**
   * Prefix of the test ids: `<prefix>-<connection id>` on each box,
   * `<prefix>-folder-<folder id>` on a folder's group, `<prefix>-search`,
   * `<prefix>-chosen`, and the {@link DeletedConnections} rows.
   */
  testIdPrefix: string;
  /** Id of the group (a focus target when the choice is refused). */
  id?: string;
  /** Accessible name of the group, when no visible label names it. */
  "aria-label"?: string;
  /** Id of the visible label naming the group. */
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** Marks every box invalid (a `group` takes no `aria-invalid`). */
  "aria-invalid"?: boolean;
  /** Test hook on the group. */
  "data-testid"?: string;
}

/**
 * The one multi-select picker of saved connections (#9305): the connections an
 * automation trigger binds to and the ones a schedule runs on. A search
 * (name, description, host, or a folder's name), the connections grouped under
 * their folders in the sidebar's order — each a shared {@link PickFolder} row
 * (folder icon, an "all in this folder" box, its rows indented), the same
 * folder row as the export picker (#9664) — a
 * bounded list with its own scroll, the chosen names shown above the list, and
 * the deleted connections still named with Remove. Built from the shared
 * pick-list rows ({@link PickList}) and the folder grouping the workspace
 * editor's connection picker uses ({@link groupConnectionsByFolder}).
 *
 * Connections on remote agents are not saved connections, so they can't be
 * chosen here; when agents exist, one line says so.
 */
export function ConnectionMultiPicker({
  connections,
  selected,
  onChange,
  testIdPrefix,
  id,
  "aria-invalid": invalid,
  "data-testid": testId,
  ...aria
}: ConnectionMultiPickerProps) {
  const { folders } = useProjectedConnections();
  const { remoteAgents } = useProjectedAgents();
  const typeName = useConnectionTypeName();
  const [search, setSearch] = useState("");
  const baseId = useId();

  const { ungrouped, groups } = useMemo(
    () => groupConnectionsByFolder(folders, connections, search),
    [folders, connections, search]
  );
  const known = new Set(connections.map((c) => c.id));
  const deleted = selected.filter((x) => !known.has(x));
  const chosen = connections.filter((c) => selected.includes(c.id));

  const toggle = (ids: readonly string[], checked: boolean) => {
    const drop = new Set(ids);
    onChange(
      checked
        ? [...selected, ...ids.filter((x) => !selected.includes(x))]
        : selected.filter((x) => !drop.has(x))
    );
  };

  const row = (conn: SavedConnection) => (
    <PickRow
      key={conn.id}
      id={`${baseId}-${conn.id}`}
      checked={selected.includes(conn.id)}
      onCheckedChange={(checked) => toggle([conn.id], checked)}
      name={conn.name}
      kind={typeName(conn.config?.type) || undefined}
      details={connectionConfigHost(conn.config) || undefined}
      checkboxInvalid={invalid}
      checkboxTestId={`${testIdPrefix}-${conn.id}`}
    />
  );

  return (
    <div
      id={id}
      className="connection-multi-picker"
      role="group"
      tabIndex={-1}
      data-invalid={invalid}
      data-testid={testId}
      {...aria}
    >
      <DeletedConnections
        ids={deleted}
        onRemove={(gone) => toggle([gone], false)}
        testIdPrefix={testIdPrefix}
      />
      {connections.length > 0 && (
        <>
          <SearchInput
            value={search}
            onValueChange={setSearch}
            placeholder={searchPlaceholder("connections")}
            aria-label={searchPlaceholder("connections")}
            clearLabel="Clear connection search"
            data-testid={`${testIdPrefix}-search`}
          />
          <span className="connection-multi-picker__chosen" data-testid={`${testIdPrefix}-chosen`}>
            {pickCountLabel(chosen.length, connections.length, CONNECTION_NOUN)}
            {chosen.length > 0 && `: ${chosen.map((c) => c.name).join(", ")}`}
          </span>
          <div className="connection-multi-picker__list">
            {ungrouped.length + groups.length === 0 ? (
              <EmptyState
                announce
                title={noResultsLabel("connections", search)}
                data-testid={`${testIdPrefix}-no-match`}
              />
            ) : (
              <PickList>
                {ungrouped.map(row)}
                {groups.map((group) => {
                  const ids = group.connections.map((c) => c.id);
                  return (
                    <PickFolder
                      key={group.folderId}
                      name={group.label}
                      total={ids.length}
                      ticked={ids.filter((x) => selected.includes(x)).length}
                      onCheckedChange={(checked) => toggle(ids, checked)}
                      checkboxLabel={`All in ${group.label}`}
                      testIdPrefix={`${testIdPrefix}-folder-${group.folderId}`}
                    >
                      {group.connections.map(row)}
                    </PickFolder>
                  );
                })}
              </PickList>
            )}
          </div>
        </>
      )}
      {remoteAgents.length > 0 && (
        <span className="connection-multi-picker__note" data-testid={`${testIdPrefix}-agents`}>
          Connections on remote agents can&apos;t be chosen here; only saved connections are listed.
        </span>
      )}
    </div>
  );
}
