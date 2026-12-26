import { useCallback, useId, useMemo, useState } from "react";
import { ArrowLeftRight, Plus, Trash2, FileDown } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import type { JumpHostConfig } from "@/types/connection";
import type { SettingsSchema } from "@/types/schema";
import { Checkbox, Field, Tooltip } from "@/components/ui";
import { jumpHostInlineFields, type SavedConnectionOption } from "@/utils/jumpHost";
import type { StoredSecretsControl } from "@/components/DynamicForm/storedSecrets";
import { JumpHostEntry } from "./JumpHostEntry";
import { JumpHostPathDisplay } from "./JumpHostPathDisplay";
import { SshConfigImportDialog } from "./SshConfigImportDialog";
import { hopLabelPrefix } from "./jumpHostFields";
import { useRevealedErrors } from "@/hooks/useRevealedErrors";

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
 * "Jump host" section of the connection editor, shared by every type that
 * reaches its target through SSH hops: SSH, RDP and VNC (#9101).
 *
 * Supports one or more hops (OpenSSH `-J` style), ordered outermost →
 * innermost. Every hop, even a lone one, renders in a titled, removable card and
 * its field labels name the hop, so its fields never look like the target's
 * (#6477). The connection path comes first, then the hops, the explanation and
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

  const removeHop = useCallback(
    (index: number) => {
      const next = hops.filter((_, i) => i !== index);
      onChange(next.length > 0 ? next : undefined);
    },
    [onChange, hops]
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
              to the chain, so it shares the verb and shows only while the
              chain is on (#8890). */}
          <button
            type="button"
            className="jump-host__import"
            title="Replaces the jump-host chain with the ProxyJump hops of one OpenSSH config entry."
            onClick={() => setImportOpen(true)}
            data-testid="jump-host-import-open"
          >
            <FileDown size={ICON_SIZE.xs} aria-hidden />
            Fill chain from ~/.ssh/config…
          </button>

          {/* The route first, so the user sees where the hops sit (#6477). */}
          <JumpHostPathDisplay hops={hops.map(displayHost)} target={targetHost ?? ""} />

          {hops.map((hop, i) => {
            const titleId = `${titleIdBase}-hop-${i}`;
            return (
              <div
                className="jump-host__card"
                key={i}
                role="group"
                aria-labelledby={titleId}
                data-testid={`jump-host-card-${i}`}
              >
                <div className="jump-host__card-head">
                  <span
                    className="ui-section-label jump-host__card-title"
                    id={titleId}
                    data-testid={`jump-host-card-title-${i}`}
                  >
                    {hopTitle(i, hops.length)}
                  </span>
                  <button
                    type="button"
                    className="jump-host__card-remove"
                    onClick={() => removeHop(i)}
                    data-testid={`jump-host-remove-${i}`}
                  >
                    <Trash2 size={ICON_SIZE.xs} aria-hidden />
                    Remove
                  </button>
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
            <Tooltip
              content="The same as OpenSSH's -J option (ProxyJump). Hops are listed from the first one you reach to the last one before the target."
              data-testid="jump-host-hint-openssh-tooltip"
            >
              <button
                type="button"
                className="jump-host__term"
                data-testid="jump-host-hint-openssh"
              >
                OpenSSH equivalent
              </button>
            </Tooltip>
          </p>

          <button
            type="button"
            className="jump-host__add-hop"
            onClick={addHop}
            data-testid="jump-host-add-hop"
          >
            <Plus size={ICON_SIZE.xs} aria-hidden />
            Add another hop
          </button>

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
