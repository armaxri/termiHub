import React, { useId, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { Button } from "./Button";
import { ICON_SIZE } from "./iconSize";
import { Input } from "./Input";
import { Tooltip } from "./Tooltip";
import { isImeComposing } from "@/utils/imeComposition";
import "./ui.css";

/**
 * How an inline rename ended without saving: Escape, the Cancel button, or
 * focus leaving the field with an empty or unchanged name. A list puts focus
 * back on the row on the first two only; after a blur the user already put
 * focus somewhere else.
 */
export type InlineRenameCancelReason = "escape" | "button" | "blur";

/** Props of {@link InlineRenameInput}. */
export interface InlineRenameInputProps {
  /** The current name, pre-filled and selected. */
  initialName: string;
  /** Accessible name of the field, e.g. "Rename web-01". */
  ariaLabel: string;
  /** Save a trimmed, changed, valid name. */
  onConfirm: (name: string) => void;
  /** Leave without saving. */
  onCancel: (reason: InlineRenameCancelReason) => void;
  /**
   * Check a trimmed name before it is saved: a message rejects it (shown under
   * the field and announced), `null` accepts it. An empty name is always
   * rejected.
   */
  validate?: (name: string) => string | null;
  /**
   * What an empty name saves: the item's automatic name, which clearing the
   * field restores (a tab's connection name, #7929). Without it an empty name
   * is rejected.
   */
  emptyName?: string;
  /** Test hook for the field. */
  testId?: string;
}

/**
 * The inline rename field of a saved-item row (#7908): F2 or the menu's
 * "Rename" turn the row's name into it. Enter saves, Escape cancels, and
 * leaving the field saves a changed valid name, as file trees do. It keeps
 * its keys away from the list's own Enter, Escape, arrow and type-ahead keys.
 */
export function InlineRenameInput({
  initialName,
  ariaLabel,
  onConfirm,
  onCancel,
  validate,
  emptyName,
  testId = "inline-rename-input",
}: InlineRenameInputProps) {
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  // Set once the field has saved or cancelled, so the blur that follows as it
  // unmounts never saves a second time.
  const doneRef = useRef(false);

  const problemWith = (trimmed: string): string | null =>
    trimmed ? (validate?.(trimmed) ?? null) : "Enter a name.";

  const finish = (trimmed: string | null, reason: InlineRenameCancelReason) => {
    doneRef.current = true;
    if (trimmed === null || trimmed === initialName) onCancel(reason);
    else onConfirm(trimmed);
  };

  // The name the field stands for: what was typed, or the automatic name.
  const typed = () => name.trim() || (emptyName?.trim() ?? "");

  const submit = () => {
    const trimmed = typed();
    const problem = trimmed === initialName ? null : problemWith(trimmed);
    if (problem) {
      setError(problem);
      return;
    }
    finish(trimmed, "escape");
  };

  const handleBlur = () => {
    if (doneRef.current) return;
    const trimmed = typed();
    if (!trimmed || trimmed === initialName) {
      finish(null, "blur");
      return;
    }
    const problem = problemWith(trimmed);
    if (problem) setError(problem);
    else finish(trimmed, "blur");
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Every key typed here is the field's: never the list's navigation.
    e.stopPropagation();
    if (isImeComposing(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
      submit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      finish(null, "escape");
    }
  };

  return (
    <span className="ui-inline-rename" data-inline-rename="">
      <span className="ui-inline-rename__line">
        <Input
          className="ui-inline-rename__input"
          type="text"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          onFocus={(e) => e.currentTarget.select()}
          // Clicks in the field are not clicks on the row.
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          aria-label={ariaLabel}
          // Says what clearing the field restores.
          placeholder={emptyName}
          error={error !== null}
          aria-describedby={error ? errorId : undefined}
          autoFocus
          data-testid={testId}
        />
        <Tooltip content="Save" side="top">
          <Button
            variant="ghost"
            size="xs"
            iconOnly
            icon={<Check size={ICON_SIZE.sm} />}
            onMouseDown={(e) => {
              e.preventDefault();
              submit();
            }}
            aria-label="Save"
            data-testid="inline-rename-confirm"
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
              finish(null, "button");
            }}
            aria-label="Cancel"
            data-testid="inline-rename-cancel"
          />
        </Tooltip>
      </span>
      {error && (
        <span
          id={errorId}
          role="alert"
          className="ui-inline-rename__error"
          data-testid="inline-rename-error"
        >
          {error}
        </span>
      )}
    </span>
  );
}
