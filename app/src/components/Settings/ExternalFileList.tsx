import type { HTMLAttributes, ReactNode } from "react";
import { Trash2 } from "lucide-react";
import {
  Button,
  Toggle,
  Tooltip,
  TruncatedText,
  ListEmptyState,
  InlineStatus,
  ListRow,
} from "@/components/ui";
import { pathTailStart } from "@/components/Sidebar/agentSetupPathCut";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

/** One entry of an external connection files list: a path and whether it loads. */
export interface ExternalFileEntry {
  path: string;
  enabled: boolean;
}

/** Text of the list's empty state, the same in Settings and the agent editor. */
export const EXTERNAL_FILES_EMPTY_TEXT = "No external connection files yet";

/** Shown in place when an added path is already in the list (#9679). */
export const EXTERNAL_FILES_DUPLICATE_TEXT = "That file is already in the list.";

/** Props for {@link ExternalFileList}. */
export interface ExternalFileListProps {
  /** The configured files, in display order. */
  files: readonly ExternalFileEntry[];
  /** Heading content, in sentence case (a caller may append a save mark). */
  heading: ReactNode;
  /** Header actions beside the heading (e.g. Settings' Reload / Create / Add). */
  actions?: ReactNode;
  /** One-line intro under the heading, in the shared description style. */
  intro: ReactNode;
  /**
   * The empty list's one sentence on the first step, naming the caller's own
   * add action ("Use Add file to …").
   */
  emptyHint: string;
  /** Content between the intro and the list (e.g. Settings' create prompt). */
  children?: ReactNode;
  /** Add control below the list (e.g. the agent editor's remote path input). */
  addControl?: ReactNode;
  /** Whether the last add was a path already in the list; says so in place. */
  duplicate?: boolean;
  /** Flip a file's enabled state. */
  onToggle: (path: string) => void;
  /** Remove a file from the list. */
  onRemove: (path: string) => void;
  /** Extra props for the section element (save scope, search anchor, test id). */
  sectionProps?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string | undefined>;
}

/**
 * The external connection files list (#9679): heading, intro, empty state and
 * one row per file with its enable toggle, path and remove action. Settings ▸
 * External files and an agent's connection editor both draw it, so the feature
 * looks and behaves the same in both places. Each caller supplies only its add
 * control (local file picker vs remote path input) and its persistence.
 */
export function ExternalFileList({
  files,
  heading,
  actions,
  intro,
  emptyHint,
  children,
  addControl,
  duplicate = false,
  onToggle,
  onRemove,
  sectionProps,
}: ExternalFileListProps) {
  const headingEl = <SettingsSectionHeading>{heading}</SettingsSectionHeading>;
  const { className: extraClass, ...restSectionProps } = sectionProps ?? {};
  return (
    <div
      {...restSectionProps}
      className={["settings-panel__section", extraClass].filter(Boolean).join(" ")}
    >
      {actions ? (
        <div className="settings-panel__section-header">
          {headingEl}
          <div className="settings-panel__section-actions">{actions}</div>
        </div>
      ) : (
        headingEl
      )}
      <p className="settings-panel__description">{intro}</p>
      {children}
      {files.length === 0 ? (
        <ListEmptyState
          title={EXTERNAL_FILES_EMPTY_TEXT}
          hint={emptyHint}
          data-testid="external-files-empty"
        />
      ) : (
        <ul className="settings-panel__file-list" data-testid="external-file-list">
          {files.map((file) => (
            <ListRow key={file.path} data-testid="external-file-row">
              <Toggle
                aria-label={`Toggle external file ${file.path}`}
                checked={file.enabled}
                onCheckedChange={() => onToggle(file.path)}
                data-testid="external-file-toggle"
              />
              {/* A long path loses its middle directories and keeps its file
                  name, naming itself in full in the shared tooltip (#9786). */}
              <span
                className={`settings-panel__file-path${!file.enabled ? " settings-panel__file-path--disabled" : ""}`}
              >
                <TruncatedText tailStart={pathTailStart(file.path)}>{file.path}</TruncatedText>
              </span>
              <Tooltip content="Remove file">
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon={<Trash2 size={ICON_SIZE.sm} />}
                  onClick={() => onRemove(file.path)}
                  aria-label="Remove file"
                  data-testid="external-file-remove"
                />
              </Tooltip>
            </ListRow>
          ))}
        </ul>
      )}
      {addControl}
      {duplicate && (
        <InlineStatus
          kind="error"
          message={EXTERNAL_FILES_DUPLICATE_TEXT}
          testId="external-file-duplicate"
        />
      )}
    </div>
  );
}
