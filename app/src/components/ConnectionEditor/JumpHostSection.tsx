import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { ArrowDown, ArrowLeftRight, ArrowUp, Plus, Trash2, FileDown } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import type { JumpHostConfig } from "@/types/connection";
import type { SettingsSchema } from "@/types/schema";
import { Button, Checkbox, Field, HelpTip, Tooltip, toast } from "@/components/ui";
import { jumpHostInlineFields, type SavedConnectionOption } from "@/utils/jumpHost";
import type { StoredSecretsControl } from "@/components/DynamicForm/storedSecrets";
import { JumpHostEntry } from "./JumpHostEntry";
import { JumpHostPathDisplay } from "./JumpHostPathDisplay";
import { SshConfigImportDialog } from "./SshConfigImportDialog";
import { hopLabelPrefix } from "./jumpHostFields";
import { useRevealedErrors } from "@/hooks/useRevealedErrors";
import {
  announceReorder,
  applyReorderMove,
  reorderKeyShortcuts,
  reorderShortcutDelta,
  reorderShortcutHint,
} from "@/hooks/useListReorder";
import { showUndoToast } from "@/utils/undoableDelete";
import { useHopIds } from "./jumpHostHopIds";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface JumpHostSectionProps {
  /** Current `proxyJump` chain from the connection settings. */
  value: JumpHostConfig[] | undefined;
  /** Target host of the connection, shown in the connection-path summary. */
  targetHost: string | undefined;
  /** Emits the new chain, or `undefined` to remove jump-host config entirely. */
  onChange: (hops: JumpHostConfig[] | undefined) => void;
  /** SSH connections selectable as a saved-connection hop (#940). */
  savedConnections?: SavedConnectionOption[];
  /**
   * The SSH connection schema, used to drive each hop's inline fields through
   * the same schema-driven renderer as the primary connection form.
   */
  sshSchema?: SettingsSchema;
  /**
   * Blocking problems of the chain as a whole (a cycle, a missing or non-SSH
   * saved connection), said in the section's list.
   */
  errors?: string[];
  /**
   * Blocking problems of single hop fields, by path (`"1.username"`, see
   * `proxyJumpFieldPath`). Each is shown under its field once the user has
   * edited and left it, or tried to save (#8885), like a target field's.
   */
  fieldErrors?: Readonly<Record<string, string>>;
  /** Show every field error: the user tried to save. */
  showAllErrors?: boolean;
  /** Non-blocking advisories. */
  warnings?: string[];
  /** Inline-hop passwords stored for the saved connection, by hop identity (#4431). */
  storedHopSecrets?: StoredSecretsControl;
  /**
   * One more line for the explanation, about how the target is resolved
   * through the hops — e.g. for RDP/VNC, that Host and Port are seen from the
   * last jump host (#9101).
   */
  targetNote?: string;
}

const NO_FIELD_ERRORS: Readonly<Record<string, string>> = {};

/** A fresh inline hop, used when adding a hop. */
function defaultHop(): JumpHostConfig {
  return { host: "", port: 22, username: "", authMethod: "key" };
}

/** Position label for a hop in a chain of `total` hops (outermost → innermost). */
function positionLabel(index: number, total: number): string {
  if (index === 0) return "outermost";
  if (index === total - 1) return "innermost";
  return "intermediate";
}

/** Card title for a hop: "Jump host" alone, "Hop 2 (innermost)" in a chain. */
function hopTitle(index: number, total: number): string {
  if (total === 1) return "Jump host";
  return `Hop ${index + 1} (${positionLabel(index, total)})`;
}

/**
 * How a hop is named in its buttons, its Undo offer and a move announcement:
 * "Jump host" alone, "Hop 2" in a chain, with its address when it has one.
 */
function hopName(index: number, total: number, hop: JumpHostConfig): string {
  const base = hopLabelPrefix(index, total);
  const host = hop.host?.trim();
  return host ? `${base} (${host})` : base;
}

/** Whether `target` takes typed text, where the reorder keys select text instead. */
function isTextEntry(target: EventTarget): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target.isContentEditable
  );
}

/**
 * "Jump host" section of the connection editor, shared by every type that
 * reaches its target through SSH hops: SSH, RDP and VNC (#9101).
 *
 * Supports one or more hops (OpenSSH `-J` style), ordered outermost →
 * innermost. Every hop, even a lone one, renders in a titled, removable card and
 * its field labels name the hop, so its fields never look like the target's
 * (#6477). A card moves up or down the route and its Remove offers Undo
 * (#9447). The connection path comes first, then the hops, the explanation and
 * the "Add another hop" action. Writes the settings' `proxyJump` array.
 */
export function JumpHostSection({
  value,
  targetHost,
  onChange,
  savedConnections = [],
  sshSchema,
  errors = [],
  fieldErrors = NO_FIELD_ERRORS,
  showAllErrors = false,
  warnings = [],
  storedHopSecrets,
  targetNote,
}: JumpHostSectionProps) {
  const hops = useMemo(() => value ?? [], [value]);
  // The same reveal rule as the target's fields (#5909, #8885): a blank hop is
  // not yet a mistake when the box is ticked.
  const { shown: shownFieldErrors, revealProps } = useRevealedErrors(
    fieldErrors,
    hops,
    showAllErrors
  );
  /** The shown errors of hop `index`, by field key. */
  const hopErrors = (index: number): Record<string, string> => {
    const out: Record<string, string> = {};
    const prefix = `${index}.`;
    for (const [path, message] of Object.entries(shownFieldErrors)) {
      if (path.startsWith(prefix)) out[path.slice(prefix.length)] = message;
    }
    return out;
  };
  const enabled = hops.length > 0;
  const [importOpen, setImportOpen] = useState(false);
  // Inline-hop fields sourced from the SSH connection schema.
  const inlineFields = useMemo(() => jumpHostInlineFields(sshSchema), [sshSchema]);

  /** Replace the chain with an imported one (an empty import turns the chain off). */
  const importChain = useCallback(
    (imported: JumpHostConfig[]) => {
      onChange(imported.length > 0 ? imported : undefined);
    },
    [onChange]
  );

  /** Display host for the connection-path summary: a referenced hop shows its
   * connection's label rather than its (editor-empty) inline host. */
  const displayHost = useCallback(
    (hop: JumpHostConfig): string => {
      if (!hop.connectionId) return hop.host;
      const opt = savedConnections.find((o) => o.id === hop.connectionId);
      return opt?.label ?? hop.connectionId;
    },
    [savedConnections]
  );

  // A stable card id per hop (#9447): a card and its fields' local state
  // follow the hop through a move, a remove or an undo.
  const { ids, expect } = useHopIds(hops);
  // The latest chain, for an Undo pressed after later edits.
  const latest = useRef({ hops, ids });
  latest.current = { hops, ids };

  /** Emit `next` (with each hop's card id); an empty chain turns jump hosts off. */
  const emit = useCallback(
    (next: JumpHostConfig[], nextIds: string[]) => {
      expect({ hops: next, ids: nextIds });
      onChange(next.length > 0 ? next : undefined);
    },
    [expect, onChange]
  );

  const toggleEnabled = useCallback(
    (checked: boolean) => {
      onChange(checked ? [defaultHop()] : undefined);
    },
    [onChange]
  );

  const updateHop = useCallback(
    (index: number, patch: Partial<JumpHostConfig>) => {
      onChange(hops.map((h, i) => (i === index ? { ...h, ...patch } : h)));
    },
    [onChange, hops]
  );

  const addHop = useCallback(() => {
    onChange([...hops, defaultHop()]);
  }, [onChange, hops]);

  // The control to give focus back to once a move has re-rendered the cards:
  // it stays on the moved hop, or on its other move button when this one is
  // now off (moved to the top or the bottom).
  const refocus = useRef<{ el: HTMLElement; fallback?: string } | null>(null);
  useLayoutEffect(() => {
    const target = refocus.current;
    if (!target) return;
    refocus.current = null;
    const { el, fallback } = target;
    const off = (el as HTMLButtonElement).disabled === true;
    const next =
      off && fallback
        ? el.closest("[data-hop-id]")?.querySelector<HTMLElement>(`[data-testid="${fallback}"]`)
        : el;
    if (next?.isConnected && document.activeElement !== next) next.focus();
  });

  /** Move hop `index` one place up (`-1`) or down (`1`) in the route. */
  const moveHop = useCallback(
    (index: number, delta: -1 | 1) => {
      const newIndex = index + delta;
      if (newIndex < 0 || newIndex >= hops.length) return;
      const move = { oldIndex: index, newIndex };
      emit(applyReorderMove(hops, move), applyReorderMove(ids, move));
      announceReorder(hopName(index, hops.length, hops[index]), newIndex + 1, hops.length);
    },
    [emit, hops, ids]
  );

  // Undo offers still open: closed with the editor, so an Undo never writes
  // into a connection that is no longer being edited.
  const undoToasts = useRef(new Set<string | number>());
  useEffect(() => {
    const open = undoToasts.current;
    return () => {
      for (const id of open) toast.dismiss(id);
      open.clear();
    };
  }, []);

  /** Remove hop `index`, with an Undo that puts it back with every field (#9447). */
  const removeHop = useCallback(
    (index: number) => {
      const removed = hops[index];
      const removedId = ids[index];
      const host = removed.connectionId ? displayHost(removed) : removed.host?.trim();
      emit(
        hops.filter((_, i) => i !== index),
        ids.filter((_, i) => i !== index)
      );
      // A short title that fits the toast; the hop's address goes underneath.
      const toastId = showUndoToast(`${hopLabelPrefix(index, hops.length)} removed`, {
        testId: "jump-host-removed-toast",
        description: host || undefined,
        onUndo: () => {
          undoToasts.current.delete(toastId);
          const { hops: now, ids: nowIds } = latest.current;
          const at = Math.min(index, now.length);
          const next = [...now];
          const nextIds = [...nowIds];
          next.splice(at, 0, removed);
          nextIds.splice(at, 0, removedId);
          emit(next, nextIds);
        },
      });
      undoToasts.current.add(toastId);
    },
    [emit, hops, ids, displayHost]
  );

  const titleIdBase = useId();

  return (
    <div className="settings-panel__category" data-testid="jump-host-section" {...revealProps}>
      <h3 className="settings-panel__category-title">Jump host</h3>

      <Field
        variant="settings"
        layout="checkbox"
        label="Connect through a jump host"
        labelIcon={<ArrowLeftRight size={ICON_SIZE.xs} aria-hidden />}
        labelClassName="jump-host__toggle-label"
      >
        <Checkbox
          checked={enabled}
          onCheckedChange={toggleEnabled}
          aria-label="Connect through a jump host"
          data-testid="jump-host-enabled"
        />
      </Field>

      <SshConfigImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImport={importChain}
      />

      {enabled && (
        <>
          {/* The same helper as "Fill from ~/.ssh/config…" beside Host, scoped
              to the chain, so it shares the verb, the look and the icon, and
              shows only while the chain is on (#8890, #9447). */}
          <Button
            variant="ghost"
            size="xs"
            className="jump-host__action"
            title="Replaces the jump-host chain with the ProxyJump hops of one OpenSSH config entry."
            icon={<FileDown size={ICON_SIZE.xs} aria-hidden />}
            onClick={() => setImportOpen(true)}
            data-testid="jump-host-import-open"
          >
            Fill chain from ~/.ssh/config…
          </Button>

          {/* The route first, so the user sees where the hops sit (#6477). */}
          <JumpHostPathDisplay hops={hops.map(displayHost)} target={targetHost ?? ""} />

          {hops.map((hop, i) => {
            const titleId = `${titleIdBase}-hop-${ids[i]}`;
            const name = hopName(i, hops.length, hop);
            const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
              // The shared reorder keys, but never while typing in a field:
              // there they select text.
              if (isTextEntry(e.target)) return;
              const delta = reorderShortcutDelta(e);
              if (delta === null) return;
              e.preventDefault();
              if (e.target instanceof HTMLElement) refocus.current = { el: e.target };
              moveHop(i, delta);
            };
            return (
              // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the hop card catches the shared reorder keys bubbling up from its controls (#9447); it is not a control itself
              <div
                className="jump-host__card"
                key={ids[i]}
                data-hop-id={ids[i]}
                role="group"
                aria-labelledby={titleId}
                data-testid={`jump-host-card-${i}`}
                onKeyDown={onKeyDown}
              >
                <div className="jump-host__card-head">
                  <span
                    className="ui-section-label jump-host__card-title"
                    id={titleId}
                    data-testid={`jump-host-card-title-${i}`}
                  >
                    {hopTitle(i, hops.length)}
                  </span>
                  <span className="jump-host__card-actions">
                    {hops.length > 1 && (
                      <>
                        <Tooltip content={`Move up (${reorderShortcutHint("Up")})`}>
                          <Button
                            variant="ghost"
                            size="xs"
                            iconOnly
                            icon={<ArrowUp size={ICON_SIZE.xs} aria-hidden />}
                            aria-label={`Move ${name} up`}
                            aria-keyshortcuts={reorderKeyShortcuts()}
                            disabled={i === 0}
                            onClick={(e) => {
                              refocus.current = {
                                el: e.currentTarget,
                                fallback: "jump-host-move-down",
                              };
                              moveHop(i, -1);
                            }}
                            data-testid="jump-host-move-up"
                          />
                        </Tooltip>
                        <Tooltip content={`Move down (${reorderShortcutHint("Down")})`}>
                          <Button
                            variant="ghost"
                            size="xs"
                            iconOnly
                            icon={<ArrowDown size={ICON_SIZE.xs} aria-hidden />}
                            aria-label={`Move ${name} down`}
                            aria-keyshortcuts={reorderKeyShortcuts()}
                            disabled={i === hops.length - 1}
                            onClick={(e) => {
                              refocus.current = {
                                el: e.currentTarget,
                                fallback: "jump-host-move-up",
                              };
                              moveHop(i, 1);
                            }}
                            data-testid="jump-host-move-down"
                          />
                        </Tooltip>
                      </>
                    )}
                    <Button
                      variant="danger"
                      size="xs"
                      icon={<Trash2 size={ICON_SIZE.xs} aria-hidden />}
                      aria-label={`Remove ${name}`}
                      onClick={() => removeHop(i)}
                      data-testid={`jump-host-remove-${i}`}
                    >
                      Remove
                    </Button>
                  </span>
                </div>
                <JumpHostEntry
                  hop={hop}
                  index={i}
                  labelPrefix={hopLabelPrefix(i, hops.length)}
                  fields={inlineFields}
                  onChange={(patch) => updateHop(i, patch)}
                  savedConnections={savedConnections}
                  storedHopSecrets={storedHopSecrets}
                  errors={hopErrors(i)}
                />
              </div>
            );
          })}

          <p className="settings-form__hint jump-host__hint" data-testid="jump-host-hint">
            termiHub signs in to the jump {hops.length > 1 ? "hosts" : "host"} first, then connects
            to the target from there. Each jump host must allow TCP forwarding.{" "}
            {targetNote && <span data-testid="jump-host-target-note">{targetNote} </span>}
            {/* The OpenSSH jargon stays behind the app's one "?" help (#6477, #9447). */}
            <HelpTip name="the OpenSSH equivalent" data-testid="jump-host-hint-openssh">
              The same as OpenSSH&apos;s -J option (ProxyJump). Hops are listed from the first one
              you reach to the last one before the target.
            </HelpTip>
          </p>

          <Button
            variant="secondary"
            size="sm"
            className="jump-host__action"
            icon={<Plus size={ICON_SIZE.xs} aria-hidden />}
            onClick={addHop}
            data-testid="jump-host-add-hop"
          >
            Add another hop
          </Button>

          {warnings.map((w, i) => (
            <p
              className="settings-form__hint settings-form__hint--warning"
              key={i}
              data-testid="jump-host-warning"
            >
              {w}
            </p>
          ))}

          {errors.length > 0 && (
            <div className="jump-host__errors" data-testid="jump-host-errors" role="alert">
              <MEANING_ICONS.failure
                size={ICON_SIZE.xs}
                className={MEANING_TONE_CLASS.failure}
                aria-hidden
              />
              <ul className="jump-host__error-list">
                {errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
