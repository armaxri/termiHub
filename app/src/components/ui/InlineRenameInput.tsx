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
  /**
   * Save a trimmed, changed, valid name. A promise keeps the field open while
   * it runs; resolving to a message refuses the name (shown under the field,
   * which keeps what was typed), so a create that failed can be fixed and
   * tried again (#8803).
   */
  onConfirm: (name: string) => void | Promise<string | null | void>;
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
  /**
   * What the field starts with when it is not the current name (a file whose
   * name is not valid UTF-8 starts on a suggested valid name, #7868). Leaving
   * the field on it without typing saves nothing.
   */
  initialValue?: string;
  /**
   * The part of the starting text selected on focus, `[start, end)`; the whole
   * text when left out. A file name selects its base name, so typing keeps the
   * extension.
   */
  selectRange?: readonly [number, number];
  /**
   * A line under the field that says something about the name (why a file
   * name starts on a suggestion, #7868). It describes the field, and a
   * rejected name's message takes its place.
   */
  hint?: React.ReactNode;
  /** Test hook for the hint line. */
  hintTestId?: string;
  /**
   * Refuse saving the unchanged name with this message instead of leaving
   * quietly: the shown name of a file whose name is not valid UTF-8 is not its
   * real name (#7868).
   */
  unchangedError?: string;
}

/**
 * The inline rename field of a saved-item row (#7908): F2 or the menu's
 * "Rename" turn the row's name into it. Enter saves, Escape cancels, and
 * leaving the field saves a changed valid name, as file trees do. Switching
 * to another window or app is not leaving the field: the rename goes on. It keeps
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
  initialValue,
  selectRange,
  hint,
  hintTestId,
  unchangedError,
}: InlineRenameInputProps) {
  const startValue = initialValue ?? initialName;
  const [name, setName] = useState(startValue);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  // Set once the field has saved or cancelled, so the blur that follows as it
  // unmounts never saves a second time.
  const doneRef = useRef(false);
  // Set once the starting text was selected: focus that comes back when the
  // window is activated again keeps what the user typed and where they were.
  const selectedRef = useRef(false);

  const problemWith = (trimmed: string): string | null =>
    trimmed ? (validate?.(trimmed) ?? null) : "Enter a name.";

  const finish = (trimmed: string | null, reason: InlineRenameCancelReason) => {
    doneRef.current = true;
    if (trimmed === null || trimmed === initialName) {
      onCancel(reason);
      return;
    }
    const result = onConfirm(trimmed);
    if (!result) return;
    // An answer that comes later: the field waits for it, and a refusal opens
    // it again on what was typed.
    void result.then(
      (problem) => {
        if (!problem) return;
        doneRef.current = false;
        setError(problem);
      },
      () => {
        doneRef.current = false;
      }
    );
  };

  // The name the field stands for: what was typed, or the automatic name.
  const typed = () => name.trim() || (emptyName?.trim() ?? "");

  const submit = () => {
    // Saved or cancelled already, or waiting for a save's answer.
    if (doneRef.current) return;
    const trimmed = typed();
    if (trimmed === initialName && unchangedError) {
      setError(unchangedError);
      return;
    }
    const problem = trimmed === initialName ? null : problemWith(trimmed);
    if (problem) {
      setError(problem);
      return;
    }
    finish(trimmed, "escape");
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    if (doneRef.current) return;
    // The window lost focus (another window or app was activated), not the
    // field: the field stays the page's focused element and gets focus back
    // when the window is activated again, so the rename goes on (#6353).
    if (e.currentTarget.ownerDocument.activeElement === e.currentTarget) return;
    const trimmed = typed();
    if (!trimmed || trimmed === initialName || trimmed === startValue) {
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
      if (!doneRef.current) finish(null, "escape");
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
          onFocus={(e) => {
            if (selectedRef.current) return;
            selectedRef.current = true;
            if (selectRange) e.currentTarget.setSelectionRange(selectRange[0], selectRange[1]);
            else e.currentTarget.select();
          }}
          // Clicks in the field are not clicks on the row.
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          aria-label={ariaLabel}
          // Says what clearing the field restores.
          placeholder={emptyName}
          error={error !== null}
          aria-describedby={error !== null || hint ? errorId : undefined}
          spellCheck={false}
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
              if (!doneRef.current) finish(null, "button");
            }}
            aria-label="Cancel"
            data-testid="inline-rename-cancel"
          />
        </Tooltip>
      </span>
      {error !== null || hint ? (
        <span
          id={errorId}
          role={error !== null ? "alert" : undefined}
          aria-live={error === null ? "polite" : undefined}
          className={error !== null ? "ui-inline-rename__error" : "ui-inline-rename__hint"}
          data-testid={hint ? hintTestId : "inline-rename-error"}
        >
          {error ?? hint}
        </span>
      ) : null}
    </span>
  );
}
