import { useRef, useState } from "react";
import { escapeMacroStepData, parseMacroStepText } from "./keysFormat";
import type React from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, Keyboard, Plus, Trash2 } from "lucide-react";
import { Button, Field, Input, NumberInput, Select } from "@/components/ui";
import { DEFAULT_FIXED_DELAY_MS, MAX_STEP_DELAY_MS } from "@/services/macroPlayback";
import type { TypingSpeed } from "@/types/generated/TypingSpeed";
import { isImeComposing } from "@/utils/imeComposition";
import { newKeyDraft, type KeyDraft, type StepDraft, type TypeKeysStep } from "./automationDraft";
import { KeyChips } from "./KeyChips";
import { MoreKeys } from "./MoreKeys";
import { useStepEditor } from "./stepEditorContext";
import { TYPING_SPEEDS, typingSpeedLabel } from "./stepMeta";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Key rows rendered before "Show all": a long recording has hundreds. */
export const SHOWN_KEY_ROWS = 50;

/** Props of {@link TypeKeysFields}. */
export interface TypeKeysFieldsProps {
  draft: StepDraft;
  step: TypeKeysStep;
  path: string;
  stepNumber: number;
  onChange: (draft: StepDraft) => void;
}

/**
 * The keys a Type keys step types (PROD-039, #5818): one row per chunk in a
 * lossless escape notation (see `keysFormat`), so control keys are visible and
 * editable, and the typing speed saved with the step (#5820). An untouched row
 * saves back byte for byte.
 */
export function TypeKeysFields({ draft, step, path, stepNumber, onChange }: TypeKeysFieldsProps) {
  const { errors } = useStepEditor();
  const [showAll, setShowAll] = useState(false);
  const [moreKeys, setMoreKeys] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const keys = draft.keys ?? [];
  const errorBase = `steps.${draft.uid}.keys`;
  const speed: TypingSpeed = step.timing ?? "recorded";
  // A delay only counts at the recorded speed, and not before the first keys:
  // those are always typed at once.
  const showDelays = speed === "recorded";
  // A row with an error to show is never hidden.
  const lastError = keys.reduce(
    (last, key, i) =>
      errors[`${errorBase}.${key.uid}.text`] || errors[`${errorBase}.${key.uid}.delayMs`]
        ? i
        : last,
    -1
  );
  const shown = showAll ? keys.length : Math.max(SHOWN_KEY_ROWS, lastError + 1);

  const setKeys = (next: KeyDraft[]) => onChange({ ...draft, keys: next });
  const update = (index: number, patch: Partial<KeyDraft>) =>
    setKeys(keys.map((k, i) => (i === index ? { ...k, ...patch } : k)));
  const move = (index: number, to: number) => {
    const next = keys.slice();
    [next[index], next[to]] = [next[to], next[index]];
    setKeys(next);
  };

  /** Change the rows, then focus the text of row `index` (from the end: -1). */
  const setKeysAndFocus = (next: KeyDraft[], index: number) => {
    flushSync(() => {
      setKeys(next);
      if (index === -1) setShowAll(true);
    });
    const inputs = Array.from(
      rootRef.current?.querySelectorAll<HTMLInputElement>(".type-keys__text") ?? []
    );
    inputs[index < 0 ? inputs.length + index : index]?.focus();
  };

  /** Where the caret was last, in which row; the end of the last row before that. */
  const caret = useRef<{ uid: string; at: number } | null>(null);
  const insertAtCaret = (text: string) => {
    const known = keys.findIndex((key) => key.uid === caret.current?.uid);
    const index = known < 0 ? keys.length - 1 : known;
    if (index < 0) return;
    const row = keys[index];
    const at = Math.min(known < 0 ? row.text.length : (caret.current?.at ?? 0), row.text.length);
    update(index, { text: `${row.text.slice(0, at)}${text}${row.text.slice(at)}` });
    caret.current = { uid: row.uid, at: at + text.length };
  };

  const setSpeed = (timing: TypingSpeed) => onChange({ ...draft, step: { ...step, timing } });

  return (
    <div
      ref={rootRef}
      className="type-keys"
      role="group"
      aria-label={`Keys of step ${stepNumber}`}
      data-testid={`automation-editor-keys-${path}`}
    >
      <p
        className="type-keys__hint"
        id={`automation-step-keys-hint-${path}`}
        data-testid={`automation-editor-keys-hint-${path}`}
      >
        Typed exactly as written. Press Enter in a row to add an Enter key; while you edit a row it
        shows as <code>⏎</code>.{" "}
        {/* A button that looks like one, with what it opens (#6249, R-009). */}
        <Button
          variant="secondary"
          size="xs"
          className="type-keys__more"
          icon={<Keyboard size={ICON_SIZE.xs} />}
          aria-expanded={moreKeys}
          onClick={() => setMoreKeys((v) => !v)}
          data-testid={`automation-editor-keys-more-${path}`}
        >
          Special keys
          {moreKeys ? (
            <ChevronUp size={ICON_SIZE.xs} aria-hidden="true" />
          ) : (
            <ChevronDown size={ICON_SIZE.xs} aria-hidden="true" />
          )}
        </Button>
      </p>
      {moreKeys && <MoreKeys path={path} onInsert={insertAtCaret} />}
      <div className="type-keys__rows">
        {keys.slice(0, shown).map((key, i) => (
          <KeyRow
            key={key.uid}
            draft={key}
            id={`${path}-${i}`}
            number={i + 1}
            stepNumber={stepNumber}
            last={i === keys.length - 1}
            showDelay={showDelays && i > 0}
            hintId={`automation-step-keys-hint-${path}`}
            error={
              errors[`${errorBase}.${key.uid}.text`] ?? errors[`${errorBase}.${key.uid}.delayMs`]
            }
            textInvalid={errors[`${errorBase}.${key.uid}.text`] !== undefined}
            only={keys.length === 1}
            onCaret={(at) => {
              caret.current = { uid: key.uid, at };
            }}
            onChange={(patch) => update(i, patch)}
            onMove={(direction) => move(i, i + direction)}
            onDelete={
              keys.length > 1
                ? () =>
                    setKeysAndFocus(
                      keys.filter((_, j) => j !== i),
                      Math.min(i, keys.length - 2)
                    )
                : undefined
            }
          />
        ))}
      </div>
      <div className="type-keys__actions">
        {keys.length > shown && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShowAll(true)}
            data-testid={`automation-editor-keys-show-all-${path}`}
          >
            Show all {keys.length} rows
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          icon={<Plus size={ICON_SIZE.xs} />}
          onClick={() => setKeysAndFocus([...keys, newKeyDraft(false)], -1)}
          data-testid={`automation-editor-keys-add-${path}`}
        >
          Add keys
        </Button>
      </div>
      {/* With one row there is nothing between rows to time (B-012). */}
      {(keys.length > 1 || speed !== "recorded") && (
        <div className="automation-step__inline">
          <Field label="Typing speed" htmlFor={`automation-step-speed-${path}`}>
            <Select
              id={`automation-step-speed-${path}`}
              value={speed}
              onChange={(value) => setSpeed(value as TypingSpeed)}
              options={TYPING_SPEEDS.map((value) => ({
                value,
                label: typingSpeedLabel(value, step.recorded === true),
              }))}
              data-testid={`automation-editor-step-speed-${path}`}
            />
          </Field>
          {speed === "fixed" && (
            <Field label="Delay (ms)" htmlFor={`automation-step-fixed-delay-${path}`}>
              <NumberInput
                id={`automation-step-fixed-delay-${path}`}
                value={step.fixedDelayMs ?? ""}
                min={0}
                max={MAX_STEP_DELAY_MS}
                step={10}
                placeholder={String(DEFAULT_FIXED_DELAY_MS)}
                onValueChange={(v) => {
                  const next = { ...step };
                  if (v === "") delete next.fixedDelayMs;
                  else next.fixedDelayMs = Math.max(0, Math.round(v));
                  onChange({ ...draft, step: next });
                }}
                data-testid={`automation-editor-step-fixed-delay-${path}`}
              />
            </Field>
          )}
        </div>
      )}
    </div>
  );
}

interface KeyRowProps {
  draft: KeyDraft;
  /** `<step path>-<row index>`, unique in the editor. */
  id: string;
  number: number;
  stepNumber: number;
  last: boolean;
  showDelay: boolean;
  /** The only row: nothing to move it past, and it cannot be deleted. */
  only: boolean;
  /** The caret moved to this place in the text. */
  onCaret: (at: number) => void;
  hintId: string;
  error?: string;
  textInvalid: boolean;
  onChange: (patch: Partial<KeyDraft>) => void;
  onMove: (direction: -1 | 1) => void;
  /** Absent for the only row. */
  onDelete?: () => void;
}

/** One row of keys: its text, the delay before it, and what can be done with it. */
function KeyRow({
  draft,
  id,
  number,
  stepNumber,
  last,
  showDelay,
  only,
  onCaret,
  hintId,
  error,
  textInvalid,
  onChange,
  onMove,
  onDelete,
}: KeyRowProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const errorId = `automation-step-keys-error-${id}`;
  const label = `keys ${number} of step ${stepNumber}`;

  /** Replace `start`..`end` of the text with an Enter key (`⏎`). */
  const insertEnter = (start: number, end: number) => {
    flushSync(() => onChange({ text: `${draft.text.slice(0, start)}⏎${draft.text.slice(end)}` }));
    // Keep typing after it: React puts the caret at the end of a changed value.
    inputRef.current?.setSelectionRange(start + 1, start + 1);
  };

  // Keys typed as escapes (`\r`, `\x03`) read as the row shows keys (`⏎`, `⌃C`)
  // once the row is left: Enter and Ctrl keys have one notation (live review
  // editor-2). A row that does not parse keeps what was typed, with its error.
  const handleBlur = () => {
    setEditing(false);
    const parsed = parseMacroStepText(draft.text);
    if (!parsed.ok) return;
    const canonical = escapeMacroStepData(parsed.data);
    if (canonical !== draft.text) onChange({ text: canonical });
  };

  // A complete escape becomes the key as it is typed (`\x03` → `⌃C`), the caret
  // staying behind it (#6212): an escape never stays on screen as raw text.
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    const at = e.target.selectionStart ?? value.length;
    const whole = parseMacroStepText(value);
    const before = parseMacroStepText(value.slice(0, at));
    const composing = (e.nativeEvent as InputEvent).isComposing === true;
    if (!composing && whole.ok && before.ok) {
      const canonical = escapeMacroStepData(whole.data);
      if (canonical !== value) {
        const caretAt = Math.min(escapeMacroStepData(before.data).length, canonical.length);
        flushSync(() => onChange({ text: canonical }));
        inputRef.current?.setSelectionRange(caretAt, caretAt);
        return;
      }
    }
    onChange({ text: value });
  };

  // Not being edited, the row shows its keys as named chips (#6212).
  const parsedText = parseMacroStepText(draft.text);
  const chips = !editing && draft.text !== "" && parsedText.ok ? parsedText.data : null;
  const chipsId = `automation-step-keys-chips-${id}`;
  // A row that is only Enter keys is offered no other (#6249, editor-2).
  const onlyEnter = parsedText.ok && parsedText.data !== "" && /^[\r\n]+$/.test(parsedText.data);
  const describedBy = [hintId, chips !== null ? chipsId : null, error ? errorId : null]
    .filter(Boolean)
    .join(" ");

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || isImeComposing(e)) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    const { selectionStart, selectionEnd } = e.currentTarget;
    const start = selectionStart ?? draft.text.length;
    insertEnter(start, selectionEnd ?? start);
  };

  return (
    <div className="type-keys__row-group">
      <div className="type-keys__row" data-testid={`automation-editor-keys-row-${id}`}>
        <span className="type-keys__index" aria-hidden="true">
          {number}
        </span>
        <span className="type-keys__field">
          <Input
            ref={inputRef}
            className={
              chips !== null ? "type-keys__text type-keys__text--chips" : "type-keys__text"
            }
            size="sm"
            value={draft.text}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onFocus={() => setEditing(true)}
            onBlur={handleBlur}
            onSelect={(e) => onCaret(e.currentTarget.selectionStart ?? draft.text.length)}
            placeholder="e.g. ls -la"
            spellCheck={false}
            autoComplete="off"
            aria-label={`Keys ${number} of step ${stepNumber}`}
            error={textInvalid}
            aria-describedby={describedBy}
            data-testid={`automation-editor-keys-text-${id}`}
          />
          {chips !== null && (
            <KeyChips
              id={chipsId}
              className="type-keys__chips"
              data={chips}
              maxLength={200}
              aria-hidden
              data-testid={`automation-editor-keys-chips-${id}`}
            />
          )}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className={onlyEnter ? "type-keys__enter type-keys__enter--none" : "type-keys__enter"}
          // Kept in the layout, so the columns of the rows stay aligned.
          aria-hidden={onlyEnter || undefined}
          tabIndex={onlyEnter ? -1 : undefined}
          aria-label={`Add Enter to ${label}`}
          icon={<Plus size={ICON_SIZE.xs} />}
          onClick={() => insertEnter(draft.text.length, draft.text.length)}
          data-testid={`automation-editor-keys-enter-${id}`}
        >
          Add Enter
        </Button>
        {showDelay && (
          <span className="type-keys__delay">
            <NumberInput
              size="sm"
              value={draft.delayMs}
              min={0}
              step={10}
              error={Boolean(error) && !textInvalid}
              onValueChange={(delayMs) => onChange({ delayMs })}
              aria-label={`Delay before ${label} in milliseconds`}
              data-testid={`automation-editor-keys-delay-${id}`}
            />
            <span className="type-keys__unit">ms before</span>
          </span>
        )}
        {!only && (
          <span className="type-keys__row-actions">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              aria-label={`Move ${label} up`}
              disabled={number === 1}
              aria-disabled={number === 1 || undefined}
              icon={<ArrowUp size={ICON_SIZE.xs} />}
              onClick={() => onMove(-1)}
              data-testid={`automation-editor-keys-up-${id}`}
            />
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              aria-label={`Move ${label} down`}
              disabled={last}
              aria-disabled={last || undefined}
              icon={<ArrowDown size={ICON_SIZE.xs} />}
              onClick={() => onMove(1)}
              data-testid={`automation-editor-keys-down-${id}`}
            />
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              aria-label={`Delete ${label}`}
              disabled={!onDelete}
              icon={<Trash2 size={ICON_SIZE.xs} />}
              onClick={() => onDelete?.()}
              data-testid={`automation-editor-keys-delete-${id}`}
            />
          </span>
        )}
      </div>
      {error && (
        <p
          className="type-keys__error"
          id={errorId}
          role="alert"
          data-testid={`automation-editor-keys-error-${id}`}
        >
          {error}
        </p>
      )}
    </div>
  );
}
