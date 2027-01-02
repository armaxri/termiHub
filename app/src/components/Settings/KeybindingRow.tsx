import { Fragment, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { KeyBinding, KeyCombo } from "@/types/keybindings";
import {
  formatActionBindings,
  formatBindingForDisplay,
  getDefaultCombo,
  getEffectiveCombo,
  isActionCustomized,
  isUnboundCombo,
  plusKeyNote,
  fnKeyNote,
} from "@/services/keybindings";
import { Button, Tooltip } from "@/components/ui";
import { ShortcutRowLabel } from "@/components/KeyboardShortcuts/ShortcutRowLabel";
import { recordModifierOnlyChord, type ModifierOnlyRejection } from "./modifierOnlyRecorder";
import { recordedKeyFromEvent } from "./keybindingRecorder";
import { SettingDefaultMarker } from "./SettingDefaultMarker";
import { UnsetShortcut } from "@/components/KeyboardShortcuts/UnsetShortcut";
import { UNSET_SHORTCUT_TEXT } from "@/components/KeyboardShortcuts/unsetShortcutText";
import { clock } from "@/utils/clock";
import { KeybindingCollisionNote, type RowCollision } from "./KeybindingCollisionNote";
import { KeybindingNoticeRow, type RowNotice } from "./KeybindingNoticeRow";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Why a recording was refused: a modifier-only rule (#4524) or a dead key (#5842). */
export type RecordRejection = ModifierOnlyRejection | "dead-key";

export type { RowNotice };

export interface KeybindingRowProps {
  binding: KeyBinding;
  /** The row's visible name; both keys of a two-key action share one (#6549). */
  name?: string;
  /** Where the key works, in the words every shortcut list uses (#9774). */
  scopeHint?: string | null;
  /** Where this key of a two-key action works, when the scope note does not say. */
  pairNote?: string | null;
  /** The next row is this action's second key: no divider between them. */
  joinsNext?: boolean;
  isRecording: boolean;
  /** What the last recording of this row ran into, if anything. */
  notice: RowNotice | null;
  /**
   * The row's key stays with the shell while a terminal has the focus
   * (#8909): pass-through is on and the action fires in terminals.
   */
  shellKeepsKey?: boolean;
  /** Use the shell-free Shift variant a notice offers (#8909). */
  onUseAlternative?: (combo: KeyCombo | KeyCombo[]) => void;
  /** Other actions on this row's key, while there are any (#8910). */
  collision?: RowCollision | null;
  /** Go to an other action on this row's key. */
  onShowCollision?: (other: KeyBinding) => void;
  onStartRecording: () => void;
  onRecordComplete: (combo: KeyCombo | KeyCombo[] | null) => void;
  onRecordRejected: (reason: RecordRejection) => void;
  onCancel: () => void;
  /** Reset to default; true when the row is back at its default (#9141). */
  onReset: () => boolean;
  onUnbind: () => void;
  /** Take the conflicting shortcut from the other action and give it to this one. */
  onReassign: () => void;
  /** Go to the action that already has the shortcut (#8406). */
  onShowConflict?: () => void;
  /** Close the notice and keep every binding as it was. */
  onDismissNotice: () => void;
}

/**
 * How long the recorder waits after a single combo before finalizing it, giving
 * the user a window to press a second combo and record a chord instead. A chord
 * finalizes immediately on its second combo, so this delay only affects the
 * common single-combo case. Mirrors the engine's chord timeout in spirit.
 */
const RECORD_CHORD_WINDOW_MS = 800;

/** The engine matches chords of exactly two combos, so cap a recorded chord there. */
const MAX_CHORD_LENGTH = 2;

/** Callbacks of the key-combo recorder. */
interface ComboRecorderCallbacks {
  onPreview: (preview: string) => void;
  onComplete: (combo: KeyCombo | KeyCombo[] | null) => void;
  onReject: (reason: RecordRejection) => void;
  /** `refocus` is false when Tab left recording and the browser moves focus. */
  onCancel: (refocus: boolean) => void;
}

/**
 * Record a key combo or a two-combo chord from window keydowns. Escape cancels,
 * Backspace drops the last combo (or clears the binding), a bare Tab leaves
 * recording so it is never a keyboard trap. Returns the cleanup.
 */
function recordComboChord(cb: ComboRecorderCallbacks): () => void {
  const combos: KeyCombo[] = [];
  let finishTimer: ReturnType<typeof setTimeout> | null = null;
  const clearFinishTimer = () => {
    if (finishTimer !== null) clock.clearTimeout(finishTimer);
    finishTimer = null;
  };
  const finish = () => {
    clearFinishTimer();
    if (combos.length === 0) return;
    // A single combo persists as a bare KeyCombo (matching the default shape);
    // a chord persists as the KeyCombo[] the engine's chord matcher consumes.
    cb.onComplete(combos.length === 1 ? combos[0] : [...combos]);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey) {
      clearFinishTimer();
      cb.onCancel(false);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") {
      clearFinishTimer();
      cb.onCancel(true);
      return;
    }
    if (e.key === "Backspace") {
      clearFinishTimer();
      if (combos.length > 0) {
        // Undo the last captured combo instead of unbinding mid-chord.
        combos.pop();
        cb.onPreview(formatBindingForDisplay(combos));
        return;
      }
      cb.onComplete(null);
      return;
    }
    const recorded = recordedKeyFromEvent(e);
    if (recorded.kind === "ignore") return;
    if (recorded.kind === "dead-key") {
      clearFinishTimer();
      cb.onReject("dead-key");
      return;
    }
    combos.push(recorded.combo);
    cb.onPreview(formatBindingForDisplay(combos));
    if (combos.length >= MAX_CHORD_LENGTH) {
      finish();
      return;
    }
    // First combo: wait briefly for a possible second combo (chord).
    clearFinishTimer();
    finishTimer = clock.setTimeout(finish, RECORD_CHORD_WINDOW_MS);
  };

  window.addEventListener("keydown", handleKeyDown, true);
  return () => {
    clearFinishTimer();
    window.removeEventListener("keydown", handleKeyDown, true);
  };
}

/**
 * What the binding button says while recording, kept to one line (#8406), and
 * the keys that steer the recording, in a muted line under the row.
 */
export function recordingText(
  modifierOnly: boolean,
  preview: string
): { label: string; hint: string } {
  if (modifierOnly) {
    return preview
      ? { label: `${preview} …`, hint: "Release the keys to set it · Esc cancels" }
      : { label: "Hold 2+ modifier keys, then release…", hint: "Esc cancels" };
  }
  return preview
    ? {
        label: `${preview} …`,
        hint: "Press another key for a two-step shortcut · Esc cancels · Backspace undoes a step",
      }
    : { label: "Press a key combination…", hint: "Esc cancels · Backspace clears the shortcut" };
}

/**
 * One row of Settings ▸ Keyboard shortcuts (#5842): the action, its binding as
 * a visible "Change" control that records a new chord, a labelled "Clear"
 * (with Undo) and, once changed, a muted "Custom" tag plus the shared "Reset
 * to default" button (#6561: no "Default" tag on unchanged rows; #6698: the
 * page's legend names the default state instead).
 * A refused or conflicting recording explains itself in a line under the row.
 */
export function KeybindingRow({
  binding,
  name = binding.label,
  scopeHint = null,
  pairNote = null,
  joinsNext = false,
  isRecording,
  notice,
  collision = null,
  shellKeepsKey = false,
  onUseAlternative,
  onShowCollision,
  onStartRecording,
  onRecordComplete,
  onRecordRejected,
  onCancel,
  onReset,
  onUnbind,
  onReassign,
  onShowConflict,
  onDismissNotice,
}: KeybindingRowProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Live preview of the combos captured so far while recording.
  const [recordingPreview, setRecordingPreview] = useState("");

  // Keep the latest callbacks in refs so the keydown listener stays stable across
  // re-renders — a re-armed listener mid-chord would drop the captured combos.
  const callbacks = useRef({ onRecordComplete, onRecordRejected, onCancel });
  useEffect(() => {
    callbacks.current = { onRecordComplete, onRecordRejected, onCancel };
  });
  const modifierOnly = binding.modifierOnly === true;

  // Keep focus on the binding button while recording: a mouse click does not
  // focus a button in WebKit, and the result is announced relative to it.
  useEffect(() => {
    if (isRecording) buttonRef.current?.focus();
  }, [isRecording]);

  useEffect(() => {
    if (!isRecording) return;
    const refocus = () => buttonRef.current?.focus();
    setRecordingPreview("");
    const shared = {
      onPreview: setRecordingPreview,
      onCancel: (focus: boolean) => {
        callbacks.current.onCancel();
        if (focus) refocus();
      },
    };
    if (modifierOnly) {
      return recordModifierOnlyChord({
        ...shared,
        onComplete: (combo) => {
          callbacks.current.onRecordComplete(combo);
          refocus();
        },
        onReject: (reason) => {
          callbacks.current.onRecordRejected(reason);
          refocus();
        },
      });
    }
    return recordComboChord({
      ...shared,
      onComplete: (combo) => {
        callbacks.current.onRecordComplete(combo);
        refocus();
      },
      onReject: (reason) => {
        callbacks.current.onRecordRejected(reason);
        refocus();
      },
    });
  }, [isRecording, modifierOnly]);

  const combo = getEffectiveCombo(binding.action);
  const isUnbound = !combo || isUnboundCombo(combo);
  const isCustomized = isActionCustomized(binding.action);
  // Alternate defaults are listed too, e.g. "Cmd+P / Cmd+Shift+P" (#5084).
  const displayStr = formatActionBindings(binding.action) ?? UNSET_SHORTCUT_TEXT;
  const defaultCombo = getDefaultCombo(binding.action);
  const defaultText =
    defaultCombo && !isUnboundCombo(defaultCombo)
      ? formatBindingForDisplay(defaultCombo)
      : undefined;
  // "=" needs Shift on German keyboards; their own "+" key works (#9410).
  const layoutNote = plusKeyNote(binding.action);
  // F-keys need fn on a Mac keyboard's top row (#9411).
  const fnNote = fnKeyNote(binding.action);

  /**
   * Enter / Space enter record mode explicitly. Handled on keydown (and the
   * default prevented) so the activating key is never mistaken for the first
   * key of the new binding, and Space's keyup-click cannot double-trigger.
   */
  const handleButtonKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (isRecording) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onStartRecording();
    }
  };

  /** Clear the binding; its button then unmounts, so hand focus to the binding. */
  const handleUnbind = () => {
    onUnbind();
    buttonRef.current?.focus();
  };

  /**
   * Reset to default; its button then unmounts, so hand focus to the binding
   * as Clear does (#9141). A conflict notice keeps focus where it is.
   */
  const handleReset = () => {
    if (onReset()) buttonRef.current?.focus();
  };

  const handleCancel = () => {
    onCancel();
    buttonRef.current?.focus();
  };

  const recording = isRecording ? recordingText(modifierOnly, recordingPreview) : null;
  const recordingHintId = `keybinding-recording-hint-${binding.action}`;
  // A notice or a recording says more about the key right now (#8910).
  const showCollision = collision !== null && !recording && !notice;

  const accessibleName = isRecording
    ? `Recording shortcut for ${binding.label}`
    : `Change shortcut for ${binding.label}, currently ${isUnbound ? UNSET_SHORTCUT_TEXT.toLowerCase() : displayStr}`;

  return (
    <Fragment>
      <tr
        className={
          // No divider between a row and its own line under it, nor before
          // its action's second key (#6549).
          joinsNext || recording || notice || showCollision
            ? "keyboard-settings__row--pair-lead"
            : undefined
        }
        data-testid={`keybinding-row-${binding.action}`}
      >
        <td
          className="keyboard-settings__action-cell"
          data-testid={`keybinding-action-${binding.action}`}
        >
          {/* The overlay's own name, "Changed" badge and scope hint (#9774). */}
          <ShortcutRowLabel
            name={name}
            changed={isCustomized}
            scopeHint={scopeHint}
            nameTestId={`keybinding-label-${binding.action}`}
            changedTestId={`keybinding-changed-${binding.action}`}
            scopeTestId={`keybinding-scope-hint-${binding.action}`}
          />
          {pairNote && (
            <small
              className="keyboard-settings__scope-note"
              data-testid={`keybinding-pair-note-${binding.action}`}
            >
              {pairNote}
            </small>
          )}
          {layoutNote && (
            <small
              className="keyboard-settings__scope-note"
              data-testid={`keybinding-layout-note-${binding.action}`}
            >
              {layoutNote[0].toUpperCase() + layoutNote.slice(1)}
            </small>
          )}
          {fnNote && (
            <small
              className="keyboard-settings__scope-note"
              data-testid={`keybinding-fn-note-${binding.action}`}
            >
              {fnNote[0].toUpperCase() + fnNote.slice(1)}
            </small>
          )}
          {/* A row that fires in terminals loses its key there to pass-through
              (#8909); a yielding row's scope hint already says it gives way. */}
          {shellKeepsKey && binding.scope !== "yields-to-terminal" && (
            <small
              className="keyboard-settings__scope-note"
              data-testid={`keybinding-scope-note-${binding.action}`}
            >
              Not in a focused terminal: the program there keeps the key
            </small>
          )}
        </td>
        <td className="keyboard-settings__binding-cell">
          <Button
            ref={buttonRef}
            variant="ghost"
            size="sm"
            fullWidth
            className={[
              "keyboard-settings__binding-btn",
              isRecording ? "keyboard-settings__binding-btn--recording" : "",
              !isRecording && isUnbound ? "keyboard-settings__binding-btn--unbound" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={!isRecording ? onStartRecording : undefined}
            onKeyDown={handleButtonKeyDown}
            aria-label={accessibleName}
            aria-describedby={recording ? recordingHintId : undefined}
            data-testid={`keybinding-binding-${binding.action}`}
            data-unbound={!isRecording && isUnbound ? "true" : undefined}
          >
            <span
              className="keyboard-settings__binding-keys"
              data-testid={`keybinding-keys-${binding.action}`}
            >
              {recording ? (
                recording.label
              ) : isUnbound ? (
                // The overlay's own "Not set", not a key in a key cap (#8538).
                <UnsetShortcut />
              ) : (
                displayStr
              )}
            </span>
            {!isRecording && (
              <span
                className="keyboard-settings__binding-change"
                aria-hidden="true"
                data-testid={`keybinding-change-${binding.action}`}
              >
                Change
              </span>
            )}
          </Button>
        </td>
        <td className="keyboard-settings__row-actions">
          {/* The shared row actions group (#8056): on a narrow window Reset
              to default wraps under Clear, so the table never widens past
              the page (#10220). */}
          <div className="settings-form__field-actions" role="group" aria-label={binding.label}>
            {isRecording ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={handleCancel}
                aria-label={`Cancel recording for ${binding.label}`}
                data-testid={`keybinding-cancel-${binding.action}`}
              >
                Cancel
              </Button>
            ) : (
              <>
                {!isUnbound && !modifierOnly && (
                  <Tooltip content="Remove this shortcut (you can undo it)">
                    {/* Labelled, not a bare "x" (#6698): it removes the shortcut,
                      while "Reset to default" restores the built-in one. */}
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<X size={ICON_SIZE.xs} aria-hidden="true" />}
                      onClick={handleUnbind}
                      aria-label={`Clear shortcut for ${binding.label}`}
                      data-testid={`keybinding-unbind-${binding.action}`}
                    >
                      Clear
                    </Button>
                  </Tooltip>
                )}
                {/* An unchanged row shows nothing here: a "Default" on every row
                  adds no information (#6561). Only a customised row offers
                  "Reset to default". */}
                {isCustomized && (
                  <SettingDefaultMarker
                    isDefault={false}
                    onReset={handleReset}
                    name={binding.label}
                    defaultText={defaultText}
                    resetTestId={`keybinding-reset-${binding.action}`}
                  />
                )}
              </>
            )}
          </div>
        </td>
      </tr>
      {recording && (
        <tr className="keyboard-settings__notice-row">
          <td colSpan={3}>
            <small
              id={recordingHintId}
              className="keyboard-settings__recording-hint"
              data-testid={`keybinding-recording-hint-${binding.action}`}
            >
              {recording.hint}
            </small>
          </td>
        </tr>
      )}
      {showCollision && (
        <KeybindingCollisionNote
          binding={binding}
          collision={collision}
          onShow={() => onShowCollision?.(collision.others[0])}
          onChange={onStartRecording}
        />
      )}
      {notice && (
        <KeybindingNoticeRow
          notice={notice}
          onShowConflict={onShowConflict}
          onReassign={onReassign}
          onDismiss={onDismissNotice}
          onUseAlternative={onUseAlternative}
        />
      )}
    </Fragment>
  );
}
