import { CheckCircle2, Circle } from "lucide-react";
import type { ConfigFileStatus } from "@/types/connection";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { configFileLabel } from "./configFileLabels";
import "./PortableModeSettings.css";

interface ConfigFileListProps {
  files: ConfigFileStatus[];
  testId?: string;
}

/**
 * The config files in termiHub's data folder, each led by what it holds
 * ("Connections") with its filename muted, and "present" or "not created
 * yet" (#8405). Shared by Settings ▸ Portable mode and Settings ▸ Stored data (#7140)
 * so both pages list the same files the same way.
 */
export function ConfigFileList({ files, testId }: ConfigFileListProps) {
  return (
    <ul className="portable-mode__file-list" data-testid={testId}>
      {files.map((f) => (
        <li key={f.name} className="portable-mode__file-item">
          {f.present ? (
            <CheckCircle2 size={ICON_SIZE.xs} className="portable-mode__file-icon--present" />
          ) : (
            // Not created yet is not a failure: the hollow circle, an unticked
            // check, as a password requirement not met yet (#8221).
            <Circle size={ICON_SIZE.xs} className="portable-mode__file-icon--absent" />
          )}
          <span className="portable-mode__file-label">{configFileLabel(f.name)}</span>
          <span className="portable-mode__file-name">{f.name}</span>
          <span className="portable-mode__file-status">
            {f.present ? "present" : "not created yet"}
          </span>
        </li>
      ))}
    </ul>
  );
}
