import { CheckCircle2, Circle } from "lucide-react";
import type { ConfigFileStatus } from "@/types/connection";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./PortableModeSettings.css";

interface ConfigFileListProps {
  files: ConfigFileStatus[];
  testId?: string;
  /** Test id of the one "Not created yet" line. */
  absentTestId?: string;
}

/**
 * The data files in termiHub's data folder, each led by what it holds
 * ("Connections") with its filename muted (#8405). The list is the backend's
 * one data file list (#9837), so it names every kind of data termiHub keeps;
 * the ones not created yet share one line instead of a row each. Shared by
 * Settings ▸ Portable mode and Settings ▸ Stored data (#7140) so both pages
 * list the same files the same way.
 */
export function ConfigFileList({ files, testId, absentTestId }: ConfigFileListProps) {
  const present = files.filter((f) => f.present);
  const absent = files.filter((f) => !f.present);
  return (
    <ul className="portable-mode__file-list" data-testid={testId}>
      {present.map((f) => (
        <li key={f.name} className="portable-mode__file-item">
          <CheckCircle2 size={ICON_SIZE.xs} className="portable-mode__file-icon--present" />
          <span className="portable-mode__file-label">{f.label}</span>
          <span className="portable-mode__file-name">{f.name}</span>
          <span className="portable-mode__file-status">present</span>
        </li>
      ))}
      {absent.length > 0 && (
        <li
          className="portable-mode__file-item portable-mode__file-item--absent"
          data-testid={absentTestId}
        >
          {/* Not created yet is not a failure: the hollow circle, an unticked
              check, as a password requirement not met yet (#8221). */}
          <Circle size={ICON_SIZE.xs} className="portable-mode__file-icon--absent" />
          <span className="portable-mode__file-absent-list">
            <span className="portable-mode__file-status">Not created yet:</span>{" "}
            {absent.map((f) => f.label).join(", ")}
          </span>
        </li>
      )}
    </ul>
  );
}
