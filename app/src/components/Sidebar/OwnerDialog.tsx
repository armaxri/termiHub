import { useEffect, useState } from "react";
import { Modal, Button, InlineStatus, Input } from "@/components/ui";
import type { FileEntry } from "@/types/connection";
import { FileDialogPath } from "./FileDialogPath";
import {
  describeOwner,
  parseOwnerField,
  type OwnerFieldKind,
  type OwnerValue,
} from "@/utils/fileOwner";

interface OwnerDialogProps {
  /** The file/directory whose owner is being changed, or `null` when closed. */
  entry: FileEntry | null;
  /**
   * Whether the backend can resolve a typed user or group name to its id
   * (#8318): a local Unix host can, SFTP and the other session backends can't,
   * so there the fields take numeric ids only and say so.
   */
  acceptsNames: boolean;
  /**
   * Apply the chosen owner: an id, a name (only when {@link acceptsNames}) or
   * `null` to leave that side unchanged. Rejects surface as a toast in the
   * caller (which re-throws so the dialog stays open).
   */
  onApply: (entry: FileEntry, user: OwnerValue, group: OwnerValue) => Promise<void>;
  /** Close the dialog without applying. */
  onClose: () => void;
}

/**
 * A small chown editor: a user and a group field, each blank-to-keep-unchanged.
 * It says who owns the entry now (#8318) and takes a name where the backend
 * can resolve one, else a numeric id. Applies the result via {@link onApply}.
 * Only offered by backends that support ownership changes (SFTP-backed sessions
 * or a local Unix host).
 */
export function OwnerDialog({ entry, acceptsNames, onApply, onClose }: OwnerDialogProps) {
  const [userText, setUserText] = useState("");
  const [groupText, setGroupText] = useState("");

  // Re-seed (clear) whenever the target entry changes (a new dialog open).
  useEffect(() => {
    setUserText("");
    setGroupText("");
  }, [entry]);

  const user = parseOwnerField(userText, "user", acceptsNames);
  const group = parseOwnerField(groupText, "group", acceptsNames);
  const hasError = user.error !== null || group.error !== null;
  // With both fields blank there is nothing to change, so disable Apply.
  const nothingToChange = user.value === null && group.value === null;

  // Returned promise drives the Apply button's async pending lifecycle. Errors
  // propagate so the caller's `onApply` surfaces the toast and the dialog stays
  // open; on success the dialog closes.
  const handleApply = async () => {
    if (!entry || hasError || nothingToChange) return;
    await onApply(entry, user.value, group.value);
    onClose();
  };

  return (
    <Modal
      open={entry !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Change owner"
      description={entry ? `Change owner of ${entry.name}` : undefined}
      data-testid="owner-dialog"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} data-testid="owner-cancel">
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleApply}
            disabled={hasError || nothingToChange}
            errorToast={false}
            data-testid="owner-apply"
          >
            Apply
          </Button>
        </>
      }
    >
      <div className="owner-dialog ui-dialog-sections">
        <FileDialogPath path={entry?.path ?? ""} className="owner-dialog__target" />
        <p className="owner-dialog__current" data-testid="owner-current">
          {describeOwner(entry?.owner)}
        </p>
        <p className="owner-dialog__hint" data-testid="owner-hint">
          {acceptsNames
            ? "Type a name or a numeric ID. Leave a field blank to keep it unchanged."
            : "Type a numeric ID: this connection can't look up user or group names. " +
              "Leave a field blank to keep it unchanged."}
        </p>

        <OwnerField
          kind="user"
          acceptsNames={acceptsNames}
          value={userText}
          error={user.error}
          onChange={setUserText}
        />
        <OwnerField
          kind="group"
          acceptsNames={acceptsNames}
          value={groupText}
          error={group.error}
          onChange={setGroupText}
        />
      </div>
    </Modal>
  );
}

/** The words of a user or group field, by whether names are accepted. */
const FIELD_LABELS: Record<OwnerFieldKind, { name: string; id: string; testId: string }> = {
  user: { name: "User", id: "User ID (uid)", testId: "owner-uid" },
  group: { name: "Group", id: "Group ID (gid)", testId: "owner-gid" },
};

/** One labelled user or group input with its inline error. */
function OwnerField({
  kind,
  acceptsNames,
  value,
  error,
  onChange,
}: {
  kind: OwnerFieldKind;
  acceptsNames: boolean;
  value: string;
  error: string | null;
  onChange: (text: string) => void;
}) {
  const words = FIELD_LABELS[kind];
  const label = acceptsNames ? words.name : words.id;
  const inputId = `owner-${kind}`;
  const errorId = `${inputId}-error`;
  return (
    <div className="owner-dialog__row">
      <div className="owner-dialog__field">
        <label htmlFor={inputId}>{label}</label>
        <Input
          id={inputId}
          size="sm"
          value={value}
          error={error !== null}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          inputMode={acceptsNames ? "text" : "numeric"}
          placeholder="unchanged"
          onChange={(e) => onChange(e.target.value)}
          data-testid={words.testId}
          aria-label={label}
          aria-describedby={error ? errorId : undefined}
        />
      </div>
      {error && (
        <InlineStatus
          kind="error"
          role="alert"
          id={errorId}
          message={error}
          testId={`${words.testId}-error`}
        />
      )}
    </div>
  );
}
