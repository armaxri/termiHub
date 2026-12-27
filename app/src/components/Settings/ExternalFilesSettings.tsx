import { useState, useCallback } from "react";
import { open, save } from "@/services/nativeDialog";
import { FilePlus2, Plus, Trash2, RefreshCw } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { Button, Input, Toggle, Tooltip, EmptyState, InlineStatus } from "@/components/ui";
import { saveExportFile } from "@/services/api";
import { frontendLog } from "@/utils/frontendLog";
import { isImeComposing } from "@/utils/imeComposition";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import { errorMessage } from "@/utils/errorMessage";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
import { useSettingsSave } from "./settingsSave";
import { useSettingsSaveScope } from "./settingsSavedAck";

/** The setting this page saves, named in a failed save's toast (#9431). */
const FILES_SETTING = "External connection files";
/**
 * External connection file management, extracted from SettingsPanel. Only the
 * shared connection files live here: the host-monitoring toggles moved to
 * Monitoring (#5775) and the File browser default to General ▸ New connection
 * defaults (#5786).
 */
export function ExternalFilesSettings() {
  const settings = useProjectedSettings();
  const saveSettings = useSettingsSave();
  const saveScope = useSettingsSaveScope();
  const reloadExternalConnections = useAppStore((s) => s.reloadExternalConnections);
  const [reloading, setReloading] = useState(false);
  // The reload spinner is static under reduced motion (#4039); the button text
  // then says "Reloading…" so the in-progress state is still readable.
  const reducedMotion = usePrefersReducedMotion();
  const [showCreatePrompt, setShowCreatePrompt] = useState(false);
  const [createName, setCreateName] = useState("Shared Connections");
  // Why the last "Create file" save failed, shown beside the prompt (#7687).
  const [createError, setCreateError] = useState<string | null>(null);

  const handleCreateFile = useCallback(async () => {
    const name = createName.trim();
    if (!name) return;
    setCreateError(null);

    try {
      const emptyStore = { name, version: "1", folders: [], connections: [] };
      const output = JSON.stringify(emptyStore, null, 2);

      const filePath = await save({
        defaultPath: "shared-connections.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!filePath) return;

      // Atomic and verified (#7687): a failed save keeps the file that was
      // there. The file is meant to be shared, so it is not made private.
      await saveExportFile(filePath, output, { private: false });
      setShowCreatePrompt(false);

      // Auto-add the newly created file to the list
      if (!settings.externalConnectionFiles.some((f) => f.path === filePath)) {
        await saveSettings(
          (s) => ({
            ...s,
            externalConnectionFiles: [
              ...s.externalConnectionFiles,
              { path: filePath, enabled: true },
            ],
          }),
          { setting: FILES_SETTING }
        );
        await reloadExternalConnections();
      }
    } catch (err) {
      frontendLog(
        "external-files",
        `Failed to create external connection file: ${errorMessage(err)}`
      );
      setCreateError(errorMessage(err));
    }
  }, [createName, settings, saveSettings, reloadExternalConnections]);

  const handleAddFile = useCallback(async () => {
    const path = await open({
      multiple: false,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!path) return;

    // Don't add duplicates
    if (settings.externalConnectionFiles.some((f) => f.path === path)) return;

    await saveSettings(
      (s) => ({
        ...s,
        externalConnectionFiles: [...s.externalConnectionFiles, { path, enabled: true }],
      }),
      { setting: FILES_SETTING }
    );
    await reloadExternalConnections();
  }, [settings, saveSettings, reloadExternalConnections]);

  const handleRemoveFile = useCallback(
    async (path: string) => {
      await saveSettings(
        (s) => ({
          ...s,
          externalConnectionFiles: s.externalConnectionFiles.filter((f) => f.path !== path),
        }),
        { setting: FILES_SETTING }
      );
      await reloadExternalConnections();
    },
    [saveSettings, reloadExternalConnections]
  );

  const handleToggleFile = useCallback(
    async (path: string) => {
      await saveSettings(
        (s) => ({
          ...s,
          externalConnectionFiles: s.externalConnectionFiles.map((f) =>
            f.path === path ? { ...f, enabled: !f.enabled } : f
          ),
        }),
        { setting: FILES_SETTING }
      );
      await reloadExternalConnections();
    },
    [saveSettings, reloadExternalConnections]
  );

  // Why Reload is unavailable, or null when there is a file to reload (#5860, #8407).
  const reloadUnavailable =
    (settings.externalConnectionFiles ?? []).length === 0 ? "No files to reload yet." : null;

  const handleReload = useCallback(async () => {
    setReloading(true);
    await reloadExternalConnections();
    setReloading(false);
  }, [reloadExternalConnections]);

  return (
    <div className="settings-panel__category" data-testid="settings-external-files">
      <div
        {...saveScope.scopeProps}
        {...settingAnchorProps(settingAnchor("externalConnectionFiles"))}
        className="settings-panel__section"
      >
        <div className="settings-panel__section-header">
          <SettingsSectionHeading>
            External connection files
            {saveScope.mark}
          </SettingsSectionHeading>
          <div className="settings-panel__section-actions">
            <Tooltip content={reloadUnavailable ?? "Reload all external files"} side="bottom">
              <Button
                variant="secondary"
                size="sm"
                icon={
                  <RefreshCw
                    size={ICON_SIZE.sm}
                    className={reloading ? "settings-panel__spin motion-essential-spinner" : ""}
                  />
                }
                // Nothing to reload without a file (#5860). Unavailable but still
                // focusable and hoverable, so its tooltip can say why (#8407, as #7852).
                aria-disabled={reloadUnavailable ? true : undefined}
                onClick={reloadUnavailable ? undefined : handleReload}
                disabled={reloading}
                data-testid="external-files-reload"
              >
                {reloading && reducedMotion ? "Reloading…" : "Reload"}
              </Button>
            </Tooltip>
            <Button
              variant="secondary"
              size="sm"
              icon={<FilePlus2 size={ICON_SIZE.sm} />}
              onClick={() => {
                setCreateError(null);
                setShowCreatePrompt((v) => !v);
              }}
              title="Create a new external connection file from your current connections"
            >
              Create file
            </Button>
            {/* The list's add action: secondary with a plus, like every settings
                section's add action (#8407). */}
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus size={ICON_SIZE.sm} />}
              onClick={handleAddFile}
              title="Add external connection file"
              data-testid="external-files-add"
            >
              Add file
            </Button>
          </div>
        </div>
        <p className="settings-panel__description">
          Load shared connection configs from external JSON files (e.g. from a git repo). External
          connections appear in the unified connection list alongside local connections.
        </p>
        {showCreatePrompt && (
          <div className="settings-panel__create-prompt">
            <label className="settings-panel__create-label" htmlFor="external-file-create-name">
              Display name:
            </label>
            <Input
              id="external-file-create-name"
              className="settings-panel__create-input"
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === "Enter") handleCreateFile();
                if (e.key === "Escape") setShowCreatePrompt(false);
              }}
              placeholder="e.g. Test Farm Connections"
              autoFocus
            />
            <Button variant="secondary" size="sm" onClick={() => setShowCreatePrompt(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleCreateFile}
              disabled={!createName.trim()}
            >
              Save
            </Button>
          </div>
        )}
        {showCreatePrompt && createError && (
          <InlineStatus kind="error" message={createError} testId="external-files-create-error" />
        )}
        {settings.externalConnectionFiles.length === 0 ? (
          <EmptyState variant="panel" title="No external connection files configured." />
        ) : (
          <ul className="settings-panel__file-list">
            {settings.externalConnectionFiles.map((file) => (
              <li key={file.path} className="settings-panel__file-item">
                <Toggle
                  aria-label={`Toggle external file ${file.path}`}
                  checked={file.enabled}
                  onCheckedChange={() => handleToggleFile(file.path)}
                />
                <span
                  className={`settings-panel__file-path settings-panel__file-path--rtl${!file.enabled ? " settings-panel__file-path--disabled" : ""}`}
                  title={file.path}
                >
                  {file.path}
                </span>
                <Tooltip content="Remove file">
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    icon={<Trash2 size={ICON_SIZE.sm} />}
                    onClick={() => handleRemoveFile(file.path)}
                    aria-label="Remove file"
                  />
                </Tooltip>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
