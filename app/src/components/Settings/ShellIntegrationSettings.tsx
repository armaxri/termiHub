import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { DndContext, DragEndEvent } from "@dnd-kit/core";
import { useDndSetup } from "@/components/ui/dndSetup";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { sortableTransform } from "@/components/ui/sortableTransform";
import { useAppStore } from "@/store/appStore";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { frontendLog } from "@/utils/frontendLog";
import { fileManagerPlace, getPlatform } from "@/utils/platform";
import type {
  DetectedFileManager,
  ShellEntry,
  ShellIntegrationSettings as ShellIntegrationSettingsType,
  ShellIntegrationStatus,
} from "@/types/connection";
import {
  Badge,
  Button,
  DragHandle,
  ListEmptyState,
  Select,
  StatusDot,
  Toggle,
  Tooltip,
  toast,
} from "@/components/ui";
import type { ToastPromiseMessages } from "@/components/ui";
import {
  getShellIntegrationStatus,
  installShellIntegration,
  uninstallShellIntegration,
} from "@/services/api";
import {
  addEntry,
  createEntry,
  defaultShellIntegrationSettings,
  removeEntry,
  reorderEntries,
  updateEntry,
} from "./shellIntegrationEntries";
import { installToast, syncRegistrationFacts, uninstallToast } from "./shellIntegrationStore";
import { ShellIntegrationEntryEditor } from "./ShellIntegrationEntryEditor";
import { errorMessage } from "@/utils/errorMessage";
import { t, tf } from "@/i18n/catalog";
import "./ShellIntegrationSettings.css";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { SettingsField } from "./SettingsField";
import { registeredDefaultState } from "./settingDefaultRules";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
/** The Linux file managers rendered as install toggles, with their detection id. */
const LINUX_MANAGERS: {
  key: keyof ShellIntegrationSettingsType["linuxFileManagers"];
  id: string;
  label: string;
}[] = [
  { key: "nautilus", id: "nautilus", label: "Install Nautilus scripts" },
  { key: "kde", id: "kde", label: "Install KDE service menu" },
  { key: "thunar", id: "thunar", label: "Install Thunar custom action" },
];

/** The sensors' options, one object each for every render: dnd-kit memoises a sensor on its
 * options' identity, so inline options re-render every draggable (#6623). */
/** The built-in defaults the fields' resets restore (#7897). */
const SI_DEFAULTS = defaultShellIntegrationSettings();

const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 5 } };
const KEYBOARD_SENSOR_OPTIONS = { coordinateGetter: sortableKeyboardCoordinates };

/**
 * Settings section for "Open in termiHub", the entry in the file manager's
 * right-click menu (not the OSC 133 terminal shell integration): its status
 * with actions that follow it ("Add to Finder" when it is not added, "Update" +
 * "Remove from Finder" once it is, #5616), a draggable quick-access entry
 * list, what opens when no entry matches, the new-window behaviour, and Linux
 * per-file-manager install toggles. The status, buttons and the one-time offer
 * name the same place (`fileManagerPlace`, #5845).
 */
export function ShellIntegrationSettings() {
  const settings = useProjectedSettings();
  const storedSi = settings.shellIntegration;
  const { connections } = useProjectedConnections();
  const updateShellIntegration = useAppStore((s) => s.updateShellIntegration);

  const si = useMemo<ShellIntegrationSettingsType>(
    () => storedSi ?? defaultShellIntegrationSettings(),
    [storedSi]
  );

  const [status, setStatus] = useState<ShellIntegrationStatus | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<ShellEntry | null>(null);

  // The grip (the shared DragHandle, #9961) also takes the keyboard sensor
  // (Space to lift, arrows to move, Space to drop) and the shared reorder keys;
  // the Move up/down buttons are the simpler keyboard path (#4329).
  const dnd = useDndSetup({
    pointer: POINTER_SENSOR_OPTIONS,
    keyboard: KEYBOARD_SENSOR_OPTIONS,
    nameOf: (item) => si.entries.find((e) => e.id === item.id)?.name,
  });
  const platform = getPlatform();
  const place = fileManagerPlace(platform);

  useEffect(() => {
    getShellIntegrationStatus()
      .then(setStatus)
      .catch((e) => frontendLog("shell_integration", `status load failed: ${errorMessage(e)}`));
  }, []);

  /** Persist an edited shell-integration settings value + refresh status. */
  const persist = useCallback(
    async (nextSi: ShellIntegrationSettingsType) => {
      try {
        // The store action owns the optimistic settings/savedSettings write and
        // its rollback; it re-throws on failure so we can surface the toast.
        setStatus(await updateShellIntegration(nextSi));
      } catch (e) {
        frontendLog("shell_integration", `save failed: ${errorMessage(e)}`);
        toast.failure({ title: "Couldn't save the “Open in termiHub” settings", reason: e });
      }
    },
    [updateShellIntegration]
  );

  /** Run a register/unregister action with toast feedback + store status sync. */
  const runRegistration = useCallback(
    (action: () => Promise<ShellIntegrationStatus>, messages: ToastPromiseMessages<unknown>) =>
      // toast-policy: no-in-place-surface — the file-manager entry lives outside termiHub
      toast.promise(
        action().then((st) => {
          setStatus(st);
          syncRegistrationFacts(st);
        }),
        messages
      ),
    []
  );

  const registered = status?.registered === true;

  const handleReinstall = useCallback(
    () => runRegistration(installShellIntegration, installToast(place)),
    [runRegistration, place]
  );

  const handleUninstall = useCallback(
    () => runRegistration(uninstallShellIntegration, uninstallToast(place)),
    [runRegistration, place]
  );

  const openAddEntry = useCallback(() => {
    setEditingEntry(createEntry());
    setEditorOpen(true);
  }, []);

  const openEditEntry = useCallback((entry: ShellEntry) => {
    setEditingEntry(entry);
    setEditorOpen(true);
  }, []);

  const handleSaveEntry = useCallback(
    (entry: ShellEntry) => {
      const exists = si.entries.some((e) => e.id === entry.id);
      const entries = exists ? updateEntry(si.entries, entry) : addEntry(si.entries, entry);
      setEditorOpen(false);
      void persist({ ...si, entries });
    },
    [si, persist]
  );

  const handleDeleteEntry = useCallback(
    (id: string) => {
      void persist({ ...si, entries: removeEntry(si.entries, id) });
    },
    [si, persist]
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const from = si.entries.findIndex((e) => e.id === active.id);
      const to = si.entries.findIndex((e) => e.id === over.id);
      if (from === -1 || to === -1) return;
      void persist({ ...si, entries: reorderEntries(si.entries, from, to) });
    },
    [si, persist]
  );

  const handleMoveEntry = useCallback(
    (from: number, to: number) => {
      if (to < 0 || to >= si.entries.length) return;
      void persist({ ...si, entries: reorderEntries(si.entries, from, to) });
    },
    [si, persist]
  );

  const detectedById = useMemo(() => {
    const map = new Map<string, DetectedFileManager>();
    for (const m of status?.detectedFileManagers ?? []) map.set(m.id, m);
    return map;
  }, [status]);

  const fallbackOptions = [
    { value: "picker", label: t("fileManagerIntegration.fallback.picker") },
    {
      value: "systemDefaultShell",
      label: t("fileManagerIntegration.fallback.systemDefaultShell"),
    },
  ];

  const connectionName = (id?: string) =>
    id ? (connections.find((c) => c.id === id)?.name ?? "(missing)") : "(picker)";

  return (
    <div className="settings-panel__section" data-testid="settings-shell-integration">
      <div className="settings-panel__section-header">
        <SettingsSectionHeading>{t("fileManagerIntegration.title")}</SettingsSectionHeading>
      </div>
      <p className="settings-panel__description" data-testid="shell-integration-description">
        {tf("fileManagerIntegration.description", { place })}
      </p>

      {/* Registration status + actions */}
      <div
        {...settingAnchorProps(settingAnchor("shellIntegrationRegistration"))}
        className="shell-integration__card"
        data-testid="shell-integration-status-card"
      >
        <div className="shell-integration__status-line">
          <StatusDot tone={registered ? "success" : "disabled"} size="lg" ariaHidden />
          <span
            data-testid="shell-integration-status-text"
            data-registered={registered ? "true" : "false"}
          >
            {registered
              ? tf("fileManagerIntegration.status.registered", { place })
              : tf("fileManagerIntegration.status.notRegistered", { place })}
          </span>
          {status?.stale && !status.portable && (
            <span className="shell-integration__stale" data-testid="shell-integration-stale-badge">
              termiHub moved — update the menu entry
            </span>
          )}
        </div>
        {status?.stale && !status.portable && (
          <p className="settings-panel__description" data-testid="shell-integration-stale-banner">
            “Open in termiHub” points to <code>{status.registeredExePath}</code>, but termiHub now
            runs from <code>{status.currentExePath}</code>. Press “Update” to point it at the new
            location.
          </p>
        )}
        <div className="shell-integration__actions">
          {/* The actions follow the state (#5616): nothing to update or remove
              until it is added. The testid stays stable across both labels. */}
          <Button
            variant="primary"
            onClick={handleReinstall}
            data-testid="shell-integration-reinstall"
            data-registered={registered ? "true" : "false"}
          >
            {registered
              ? t("fileManagerIntegration.action.reinstall")
              : tf("fileManagerIntegration.action.install", { place })}
          </Button>
          {registered && (
            <Button
              variant="secondary"
              onClick={handleUninstall}
              data-testid="shell-integration-uninstall"
            >
              {tf("fileManagerIntegration.action.uninstall", { place })}
            </Button>
          )}
        </div>
      </div>

      {/* Quick-access entries */}
      <div
        {...settingAnchorProps(settingAnchor("shellIntegrationEntries"))}
        className="settings-panel__section-header"
      >
        <h4 className="settings-panel__subsection-title">Quick-access entries</h4>
        <Button
          variant="secondary"
          size="sm"
          icon={<Plus size={ICON_SIZE.sm} />}
          onClick={openAddEntry}
          data-testid="shell-integration-add-entry"
        >
          Add entry
        </Button>
      </div>

      {si.entries.length === 0 ? (
        <ListEmptyState
          title="No quick-access entries yet"
          hint={`Use Add entry to show one in the right-click menu in ${place}.`}
          data-testid="shell-integration-entries-empty"
        />
      ) : (
        <DndContext {...dnd} onDragEnd={handleDragEnd}>
          <SortableContext
            items={si.entries.map((e) => e.id)}
            strategy={verticalListSortingStrategy}
          >
            <ul
              className="shell-integration__entry-list"
              data-testid="shell-integration-entry-list"
            >
              {si.entries.map((entry, index) => (
                <SortableEntryRow
                  key={entry.id}
                  entry={entry}
                  index={index}
                  isFirst={index === 0}
                  isLast={index === si.entries.length - 1}
                  onMoveUp={() => handleMoveEntry(index, index - 1)}
                  onMoveDown={() => handleMoveEntry(index, index + 1)}
                  connectionLabel={connectionName(entry.connectionId)}
                  onEdit={() => openEditEntry(entry)}
                  onDelete={() => handleDeleteEntry(entry.id)}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}
      {/* How to reorder only once there is something to reorder (#5845). */}
      {si.entries.length > 0 && (
        <p className="settings-panel__description" data-testid="shell-integration-entries-hint">
          {si.entries.length > 1 && "Drag the handle or use the arrow buttons to reorder. "}
          The first “Always” entry is the default.
        </p>
      )}

      {/* What opens when no entry matches + window behaviour */}
      <SettingsField
        anchor={settingAnchor("shellIntegrationFallback")}
        label={t("fileManagerIntegration.fallback.label")}
        htmlFor="shell-integration-fallback"
        help={t("fileManagerIntegration.fallback.hint")}
        helpTestId="shell-integration-fallback-help"
        defaultState={registeredDefaultState(
          "shellIntegrationFallback",
          settings,
          () => void persist({ ...si, fallback: SI_DEFAULTS.fallback }),
          { options: fallbackOptions }
        )}
      >
        <Select
          id="shell-integration-fallback"
          value={si.fallback}
          onChange={(value) =>
            void persist({ ...si, fallback: value as ShellIntegrationSettingsType["fallback"] })
          }
          options={fallbackOptions}
          aria-label={t("fileManagerIntegration.fallback.label")}
          data-testid="shell-integration-fallback"
        />
      </SettingsField>

      {/* Label left, switch right, like every other setting (#5860). */}
      <SettingsField
        anchor={settingAnchor("shellIntegrationNewWindow")}
        label="Always open a new window"
        hint="Instead of a tab in the running instance."
        defaultState={registeredDefaultState(
          "shellIntegrationNewWindow",
          settings,
          () => void persist({ ...si, openInNewWindow: SI_DEFAULTS.openInNewWindow })
        )}
      >
        <Toggle
          checked={si.openInNewWindow}
          onCheckedChange={(v) => void persist({ ...si, openInNewWindow: v })}
          aria-label="Always open spawned sessions in a new window"
          data-testid="shell-integration-new-window"
        />
      </SettingsField>

      {/* Linux per-file-manager toggles */}
      {platform === "linux" && (
        <div
          {...settingAnchorProps(settingAnchor("shellIntegrationLinux"))}
          className="shell-integration__linux"
          data-testid="shell-integration-linux"
        >
          <h4 className="settings-panel__subsection-title">Linux — file manager integrations</h4>
          {LINUX_MANAGERS.map(({ key, id, label }) => {
            const detected = detectedById.get(id);
            return (
              <label key={key} className="shell-integration__toggle-row">
                <Toggle
                  checked={si.linuxFileManagers[key]}
                  onCheckedChange={(v) =>
                    void persist({
                      ...si,
                      linuxFileManagers: { ...si.linuxFileManagers, [key]: v },
                    })
                  }
                  aria-label={label}
                  data-testid={`shell-integration-linux-${id}`}
                />
                <span>
                  {label}{" "}
                  <span
                    className="shell-integration__meta"
                    data-testid={`shell-integration-linux-${id}-detection`}
                  >
                    {detected?.detected
                      ? `— detected: ${detected.name}${detected.version ? ` ${detected.version}` : ""}`
                      : "— not detected"}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      )}

      {editingEntry && (
        <ShellIntegrationEntryEditor
          open={editorOpen}
          onOpenChange={setEditorOpen}
          entry={editingEntry}
          isNew={!si.entries.some((e) => e.id === editingEntry.id)}
          connections={connections}
          onSave={handleSaveEntry}
        />
      )}
    </div>
  );
}

interface SortableEntryRowProps {
  entry: ShellEntry;
  index: number;
  isFirst: boolean;
  isLast: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  connectionLabel: string;
  onEdit: () => void;
  onDelete: () => void;
}

/** A single reorderable quick-access entry row. */
function SortableEntryRow({
  entry,
  index,
  isFirst,
  isLast,
  onMoveUp,
  onMoveDown,
  connectionLabel,
  onEdit,
  onDelete,
}: SortableEntryRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: entry.id,
  });

  const style: React.CSSProperties = {
    transform: sortableTransform(transform),
    transition,
    opacity: isDragging ? 0.5 : undefined,
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      className="shell-integration__entry-row"
      data-testid={`shell-integration-entry-${entry.id}`}
    >
      <DragHandle
        label={`Move ${entry.name}`}
        drag={{ attributes, listeners }}
        onMove={(delta) => (delta < 0 ? onMoveUp() : onMoveDown())}
        testId={`shell-integration-entry-${entry.id}-grip`}
      />
      <span className="shell-integration__entry-idx">{index + 1}</span>
      <span className="shell-integration__entry-name">{entry.name}</span>
      <span className="shell-integration__entry-conn">{connectionLabel}</span>
      <Badge
        tone={entry.visibility === "always" ? "accent" : "neutral"}
        className="shell-integration__visibility"
      >
        {entry.visibility === "always" ? "Always" : "Extended"}
      </Badge>
      <div className="shell-integration__entry-actions">
        <Tooltip content="Move up">
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<ArrowUp size={ICON_SIZE.sm} />}
            onClick={onMoveUp}
            disabled={isFirst}
            aria-label={`Move ${entry.name} up`}
            data-testid={`shell-integration-entry-move-up-${entry.id}`}
          />
        </Tooltip>
        <Tooltip content="Move down">
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<ArrowDown size={ICON_SIZE.sm} />}
            onClick={onMoveDown}
            disabled={isLast}
            aria-label={`Move ${entry.name} down`}
            data-testid={`shell-integration-entry-move-down-${entry.id}`}
          />
        </Tooltip>
        <Tooltip content="Edit entry">
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<Pencil size={ICON_SIZE.sm} />}
            onClick={onEdit}
            aria-label="Edit entry"
            data-testid={`shell-integration-entry-edit-${entry.id}`}
          />
        </Tooltip>
        <Tooltip content="Delete entry">
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<Trash2 size={ICON_SIZE.sm} />}
            onClick={onDelete}
            aria-label="Delete entry"
            data-testid={`shell-integration-entry-delete-${entry.id}`}
          />
        </Tooltip>
      </div>
    </li>
  );
}
