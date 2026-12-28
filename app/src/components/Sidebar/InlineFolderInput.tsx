import { useId, useRef, useState } from "react";
import { Folder, Check, X } from "lucide-react";
import { Button, Input, Tooltip } from "@/components/ui";
import { isImeComposing } from "@/utils/imeComposition";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * How the inline input was dismissed without committing: Escape, the Cancel
 * button, or focus leaving it with an empty or unchanged name (#6843). A caller
 * returns focus to the tree row on the first two only — a blur means the user
 * already put focus somewhere else.
 */
export type InlineFolderCancelReason = "escape" | "button" | "blur";

interface InlineFolderInputProps {
  depth: number;
  onConfirm: (name: string) => void;
  onCancel: (reason: InlineFolderCancelReason) => void;
  /** Pre-filled (and pre-selected) name — set when renaming an existing folder (#5233). */
  initialName?: string;
  /**
   * Check a trimmed candidate name before it is confirmed. Return a message to
   * reject it (shown under the input, announced, and Enter is ignored), or
   * `null` to accept it.
   */
  validate?: (name: string) => string | null;
  /** Accessible name of the text field. */
  ariaLabel?: string;
}

export function InlineFolderInput({
  depth,
  onConfirm,
  onCancel,
  initialName = "",
  validate,
  ariaLabel = "Folder name",
}: InlineFolderInputProps) {
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  // Set once the input has confirmed or cancelled, so a blur that follows
  // (focus leaving the input as it unmounts) never confirms a second time.
  const doneRef = useRef(false);

  const confirm = (trimmed: string) => {
    doneRef.current = true;
    onConfirm(trimmed);
  };

  const cancel = (reason: InlineFolderCancelReason) => {
    doneRef.current = true;
    onCancel(reason);
  };

  const submit = () => {
    const trimmed = name.trim();
    const problem = trimmed ? (validate?.(trimmed) ?? null) : validate ? "Enter a name." : null;
    if (problem) {
      setError(problem);
      return;
    }
    if (trimmed) confirm(trimmed);
  };

  // Leaving the field keeps what was typed, as file trees do (#6843): a valid
  // name commits, an empty or unchanged one cancels, and an invalid one keeps
  // the input open with its message.
  const handleBlur = () => {
    if (doneRef.current) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === initialName) {
      cancel("blur");
      return;
    }
    const problem = validate?.(trimmed) ?? null;
    if (problem) setError(problem);
    else confirm(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Every key typed here is the field's, never the list's navigation
    // (type-ahead, Ctrl/Cmd+A, arrows, Home/End), as in InlineRenameInput (#9720).
    e.stopPropagation();
    if (isImeComposing(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
      submit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel("escape");
    }
  };

  return (
    <>
      <div
        className="connection-tree__folder connection-tree__folder--editing"
        style={{ paddingLeft: `${depth * 16 + 8}px` }}
      >
        <span className="connection-tree__chevron-spacer" aria-hidden />
        <Folder size={ICON_SIZE.md} />
        <Input
          className="connection-tree__inline-input"
          type="text"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          onFocus={(e) => {
            if (initialName) e.currentTarget.select();
          }}
          placeholder="Folder name"
          aria-label={ariaLabel}
          error={error !== null}
          aria-describedby={error ? errorId : undefined}
          autoFocus
          data-testid="inline-folder-name-input"
        />
        <Tooltip content="Confirm" side="top">
          <Button
            variant="ghost"
            size="xs"
            iconOnly
            icon={<Check size={ICON_SIZE.sm} />}
            onMouseDown={(e) => {
              e.preventDefault();
              submit();
            }}
            aria-label="Confirm"
            data-testid="inline-folder-confirm"
          />
        </Tooltip>
        <Tooltip content="Cancel" side="top">
          <Button
            variant="ghost"
            size="xs"
            iconOnly
            icon={<X size={ICON_SIZE.sm} />}
            onMouseDown={(e) => {
              e.preventDefault();
              cancel("button");
            }}
            aria-label="Cancel"
            data-testid="inline-folder-cancel"
          />
        </Tooltip>
      </div>
      {error && (
        <div
          id={errorId}
          role="alert"
          className="connection-tree__inline-error"
          style={{ paddingLeft: `${depth * 16 + 8 + 40}px` }}
          data-testid="inline-folder-error"
        >
          {error}
        </div>
      )}
    </>
  );
}
