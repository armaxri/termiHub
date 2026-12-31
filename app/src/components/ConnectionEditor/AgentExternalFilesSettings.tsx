import { useState, useCallback } from "react";
import { Plus } from "lucide-react";
import { ExternalAgentFile } from "@/types/terminal";
import { Button, Input } from "@/components/ui";
import { ExternalFileList } from "@/components/Settings/ExternalFileList";
import { isImeComposing } from "@/utils/imeComposition";

import { ICON_SIZE } from "@/components/ui/iconSize";

/** Props for {@link AgentExternalFilesSettings}. */
interface AgentExternalFilesSettingsProps {
  files: ExternalAgentFile[];
  onChange: (files: ExternalAgentFile[]) => void;
}

/**
 * UI for managing external connection file paths on a remote agent.
 *
 * Draws the same {@link ExternalFileList} as Settings ▸ External files (#9679).
 * Unlike the local ExternalFilesSettings, paths are entered manually (no file
 * picker) because the paths refer to locations on the remote host machine.
 * Changes take effect on the next reconnect.
 */
export function AgentExternalFilesSettings({ files, onChange }: AgentExternalFilesSettingsProps) {
  const [newPath, setNewPath] = useState("");
  const [duplicate, setDuplicate] = useState(false);

  const handleAdd = useCallback(() => {
    const trimmed = newPath.trim();
    if (!trimmed) return;
    if (files.some((f) => f.path === trimmed)) {
      setDuplicate(true);
      return;
    }
    onChange([...files, { path: trimmed, enabled: true }]);
    setNewPath("");
  }, [newPath, files, onChange]);

  const handleRemove = useCallback(
    (path: string) => {
      onChange(files.filter((f) => f.path !== path));
    },
    [files, onChange]
  );

  const handleToggle = useCallback(
    (path: string) => {
      onChange(files.map((f) => (f.path === path ? { ...f, enabled: !f.enabled } : f)));
    },
    [files, onChange]
  );

  const addControl = (
    <div className="settings-form__list-row" style={{ marginTop: "var(--spacing-sm)" }}>
      <Input
        type="text"
        className="settings-form__list-input"
        value={newPath}
        onChange={(e) => {
          setNewPath(e.target.value);
          setDuplicate(false);
        }}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return;
          if (e.key === "Enter") handleAdd();
        }}
        placeholder="/home/user/team-connections.json"
        aria-label="Remote file path"
        aria-invalid={duplicate || undefined}
        data-testid="agent-external-file-input"
      />
      <Button
        variant="secondary"
        size="sm"
        icon={<Plus size={ICON_SIZE.sm} />}
        onClick={handleAdd}
        disabled={!newPath.trim()}
        data-testid="agent-external-file-add"
      >
        Add path
      </Button>
    </div>
  );

  return (
    <div className="settings-panel__category" data-testid="agent-external-files">
      <ExternalFileList
        files={files}
        emptyHint="Use Add path to load connections from a JSON file on the remote host."
        heading="External connection files"
        intro="Load shared connection configs from files on the remote host (e.g. from a git repo). Paths are absolute paths on the remote machine. Changes take effect on next reconnect."
        addControl={addControl}
        duplicate={duplicate}
        onToggle={handleToggle}
        onRemove={handleRemove}
      />
    </div>
  );
}
