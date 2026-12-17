import { FolderOpen } from "lucide-react";
import { open } from "@/services/nativeDialog";
import { Button, Input, Tooltip } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

/** Props of {@link BrowseButton}. */
interface BrowseButtonProps {
  /** What it picks, as its name and tooltip ("Choose folder…"). */
  label: string;
  onClick: () => void;
  testId: string;
}

/**
 * The button beside a path input that opens the system picker (#6342): a
 * folder icon at the input's height, named by what it picks, not a bare "…".
 */
export function BrowseButton({ label, onClick, testId }: BrowseButtonProps) {
  return (
    <Tooltip content={label}>
      <Button
        variant="secondary"
        iconOnly
        icon={<FolderOpen size={ICON_SIZE.sm} />}
        aria-label={label}
        onClick={onClick}
        data-testid={testId}
      />
    </Tooltip>
  );
}

/** Props of {@link FilePathInput}. */
export interface FilePathInputProps {
  /** `id` of the text input, for a `<label htmlFor>`. */
  id?: string;
  value: string;
  /** The new path, `undefined` when cleared. */
  onChange: (value: string | undefined) => void;
  placeholder?: string;
  /** Whether the picker chooses a directory instead of a file. */
  directory: boolean;
  /** The picker window's title. */
  browseTitle: string;
  /** The input's `data-testid`; the button gets `<testId>-browse`. */
  testId: string;
  required?: boolean;
  "aria-describedby"?: string;
  /** Marks the input invalid. */
  invalid?: boolean;
}

/**
 * A path typed or chosen with the system picker: the schema's `filePath`
 * field (a local shell's Shell executable path, a starting directory), also
 * used by Settings ▸ Default shell ▸ Other shell… (#7896).
 */
export function FilePathInput({
  id,
  value,
  onChange,
  placeholder,
  directory,
  browseTitle,
  testId,
  required,
  "aria-describedby": describedBy,
  invalid,
}: FilePathInputProps) {
  const handleBrowse = async () => {
    const selected = await open({ directory, title: browseTitle });
    if (selected) onChange(selected as string);
  };
  return (
    <div className="settings-form__file-row">
      <Input
        id={id}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value || undefined)}
        placeholder={placeholder}
        aria-required={required || undefined}
        aria-describedby={describedBy}
        error={invalid}
        data-testid={testId}
      />
      <BrowseButton
        label={directory ? "Choose folder…" : "Choose file…"}
        onClick={() => void handleBrowse()}
        testId={`${testId}-browse`}
      />
    </div>
  );
}
