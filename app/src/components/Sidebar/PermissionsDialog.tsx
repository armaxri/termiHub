import { useEffect, useMemo, useState } from "react";
import { Modal, Button, Input, Checkbox } from "@/components/ui";
import type { FileEntry } from "@/types/connection";
import {
  parsePermissionString,
  modeToOctalString,
  parseOctalString,
  modeToTriple,
  tripleToMode,
  formatPermissionString,
  SETUID,
  SETGID,
  STICKY,
  SPECIAL_BITS,
  type PermissionClass,
  type PermissionTriple,
} from "@/utils/filePermissions";

interface PermissionsDialogProps {
  /** The file/directory whose permissions are being edited, or `null` when closed. */
  entry: FileEntry | null;
  /** Apply the chosen numeric mode (low 12 bits). Rejects surface as a toast in the caller. */
  onApply: (entry: FileEntry, mode: number) => Promise<void>;
  /** Close the dialog without applying. */
  onClose: () => void;
}

const CLASSES: Array<{ key: keyof PermissionTriple; label: string }> = [
  { key: "owner", label: "Owner" },
  { key: "group", label: "Group" },
  { key: "other", label: "Other" },
];

const PERMS: Array<{ key: keyof PermissionClass; label: string }> = [
  { key: "read", label: "Read" },
  { key: "write", label: "Write" },
  { key: "execute", label: "Execute" },
];

const SPECIALS: Array<{ bit: number; key: string; label: string }> = [
  { bit: SETUID, key: "setuid", label: "Setuid" },
  { bit: SETGID, key: "setgid", label: "Setgid" },
  { bit: STICKY, key: "sticky", label: "Sticky" },
];

/**
 * A small chmod editor: an owner/group/other × read/write/execute checkbox grid
 * plus a setuid/setgid/sticky row, kept in sync with an octal input. Pre-fills
 * the full 12-bit mode from the row's `ls`-style permission string, so special
 * bits are kept unless the user changes them (#6649). Apply without a change
 * sends nothing; otherwise it applies the numeric mode via {@link onApply}.
 *
 * When the row's permission string is missing or cannot be parsed (an
 * unexpected format, or letters from a newer backend), there is no known mode
 * to edit. The dialog then shows the raw string with a short explanation,
 * disables the checkboxes, and enables Apply only once the user types a valid
 * octal mode — it never derives a chmod from an assumed `000` (#6652).
 */
export function PermissionsDialog({ entry, onApply, onClose }: PermissionsDialogProps) {
  // `null` = the current mode is unknown (missing or unparsable string).
  const initialMode = useMemo(
    () => (entry?.permissions ? parsePermissionString(entry.permissions) : null),
    [entry]
  );
  const unknownMode = initialMode === null;

  // `null` until the user types a valid octal mode for an unknown-mode entry.
  const [mode, setMode] = useState<number | null>(initialMode);
  const [octalText, setOctalText] = useState(
    initialMode === null ? "" : modeToOctalString(initialMode)
  );
  const [octalError, setOctalError] = useState(false);

  // Re-seed whenever the target entry changes (a new dialog open).
  useEffect(() => {
    setMode(initialMode);
    setOctalText(initialMode === null ? "" : modeToOctalString(initialMode));
    setOctalError(false);
  }, [initialMode, entry]);

  const triple = modeToTriple(mode ?? 0);

  const setBit = (cls: keyof PermissionTriple, perm: keyof PermissionClass, value: boolean) => {
    // The grid is disabled while the mode is unknown; never build on a default.
    if (mode === null) return;
    const next = { ...triple, [cls]: { ...triple[cls], [perm]: value } };
    // The grid holds only the nine rwx bits; keep the special bits as they are.
    const nextMode = tripleToMode(next) | (mode & SPECIAL_BITS);
    setMode(nextMode);
    setOctalText(modeToOctalString(nextMode));
    setOctalError(false);
  };

  const setSpecial = (bit: number, value: boolean) => {
    if (mode === null) return;
    const nextMode = value ? mode | bit : mode & ~bit;
    setMode(nextMode);
    setOctalText(modeToOctalString(nextMode));
    setOctalError(false);
  };

  const onOctalChange = (text: string) => {
    setOctalText(text);
    const parsed = parseOctalString(text);
    if (parsed === null) {
      // An empty field on an unknown-mode entry is "not chosen yet", not an error.
      setOctalError(!(unknownMode && text.trim() === ""));
      if (unknownMode) setMode(null);
    } else {
      setOctalError(false);
      setMode(parsed);
    }
  };

  // Returned promise drives the Apply button's async pending lifecycle. Errors
  // propagate so the caller's `onApply` surfaces the toast and the dialog stays
  // open; on success the dialog closes.
  const handleApply = async () => {
    if (!entry || octalError || mode === null) return;
    // Nothing changed: send no chmod at all, so Apply can never alter the file.
    // For an unknown mode, `mode` is only ever the user's explicit octal entry.
    if (mode !== initialMode) await onApply(entry, mode);
    onClose();
  };

  return (
    <Modal
      open={entry !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Change permissions"
      description={entry ? `Change permissions for ${entry.name}` : undefined}
      data-testid="permissions-dialog"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} data-testid="permissions-cancel">
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleApply}
            disabled={octalError || mode === null}
            errorToast={false}
            data-testid="permissions-apply"
          >
            Apply
          </Button>
        </>
      }
    >
      <div className="permissions-dialog">
        <p className="permissions-dialog__target" title={entry?.path}>
          {entry?.name}
        </p>

        {unknownMode && (
          <div
            className="permissions-dialog__unknown"
            role="note"
            data-testid="permissions-unknown"
          >
            <p>
              <UnknownModeReason permissions={entry?.permissions ?? null} /> To change them, type
              the full octal mode, for example 644 or 755.
            </p>
          </div>
        )}

        <table
          className="permissions-dialog__grid"
          data-testid="permissions-grid"
          data-disabled={unknownMode || undefined}
        >
          <thead>
            <tr>
              <th />
              {PERMS.map((p) => (
                <th key={p.key} scope="col">
                  {p.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {CLASSES.map((c) => (
              <tr key={c.key}>
                <th scope="row">{c.label}</th>
                {PERMS.map((p) => {
                  const id = `perm-${c.key}-${p.key}`;
                  return (
                    <td key={p.key}>
                      <Checkbox
                        id={id}
                        checked={triple[c.key][p.key]}
                        onCheckedChange={(value) => setBit(c.key, p.key, value)}
                        disabled={unknownMode}
                        aria-label={`${c.label} ${p.label}`}
                        data-testid={id}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>

        <div
          className="permissions-dialog__special"
          role="group"
          aria-labelledby="permissions-special-label"
          data-testid="permissions-special"
          data-disabled={unknownMode || undefined}
        >
          <span id="permissions-special-label" className="permissions-dialog__special-label">
            Special
          </span>
          {SPECIALS.map((sp) => {
            const id = `perm-special-${sp.key}`;
            return (
              <label
                key={sp.key}
                htmlFor={id}
                className="permissions-dialog__special-item"
                data-disabled={unknownMode || undefined}
              >
                <Checkbox
                  id={id}
                  checked={mode !== null && (mode & sp.bit) !== 0}
                  onCheckedChange={(value) => setSpecial(sp.bit, value)}
                  disabled={unknownMode}
                  data-testid={id}
                />
                {sp.label}
              </label>
            );
          })}
        </div>

        <div className="permissions-dialog__octal">
          <label htmlFor="permissions-octal">Octal</label>
          <Input
            id="permissions-octal"
            size="sm"
            value={octalText}
            error={octalError}
            spellCheck={false}
            inputMode="numeric"
            maxLength={4}
            onChange={(e) => onOctalChange(e.target.value)}
            data-testid="permissions-octal"
            aria-label="Octal permissions"
          />
          <span className="permissions-dialog__preview" data-testid="permissions-preview">
            {mode === null ? "unknown" : formatPermissionString(mode)}
          </span>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Why the dialog has no mode to edit (#8318). A trailing `+` is an ACL: the
 * file has extra access rules beyond the nine bits, which the grid can't show,
 * so the note names it rather than claiming the permissions could not be read.
 */
function UnknownModeReason({ permissions }: { permissions: string | null }) {
  if (!permissions) return <>The current permissions are unknown.</>;
  const raw = <code data-testid="permissions-raw">{permissions}</code>;
  if (permissions.endsWith("+")) {
    return (
      <>
        This file has extra access rules (an ACL, the + in {raw}) that this dialog can&apos;t show.
      </>
    );
  }
  return <>This dialog doesn&apos;t recognise the permissions {raw}.</>;
}
