import { useState } from "react";
import type { JumpHostConfig } from "@/types/connection";
import type { SettingsField } from "@/types/schema";
import type { SavedConnectionOption } from "@/utils/jumpHost";
import { isFieldVisible } from "@/utils/schemaDefaults";
import { DynamicField } from "@/components/DynamicForm/DynamicField";
import {
  storedSecretState,
  type StoredSecretsControl,
} from "@/components/DynamicForm/storedSecrets";
import { hopIdentity } from "@/utils/fieldSecrets";
import { splitHostField } from "@/utils/quickConnect";
import { HostSplitNote } from "@/components/DynamicForm/HostSplitNote";
import { Field, RadioGroup, Select, SelectItem } from "@/components/ui";
import { choiceHelp } from "@/utils/choiceHelp";
import { t } from "@/i18n/catalog";
import { hopFieldLabel, hopFieldTestId } from "./jumpHostFields";

interface JumpHostEntryProps {
  /** The hop being edited. */
  hop: JumpHostConfig;
  /** Zero-based index, used to make field test ids unique within the chain. */
  index: number;
  /**
   * Names the hop in every field label ("Jump host" → "Jump host password",
   * "Hop 2" → "Hop 2 password"), so a hop's fields never read like the
   * target's once the card title has scrolled away (#6477). Omitted: the
   * schema's plain labels.
   */
  labelPrefix?: string;
  /**
   * Inline-hop fields sourced from the SSH connection schema (host, port,
   * username, auth method, key path, password) plus the per-hop connect
   * timeout — see {@link jumpHostInlineFields}. Rendered through the shared
   * {@link DynamicField} so the hop editor never hand-rolls the SSH form.
   */
  fields: SettingsField[];
  /** Merge a partial update into this hop. */
  onChange: (patch: Partial<JumpHostConfig>) => void;
  /** SSH connections selectable as a saved-connection hop (folder-path labelled). */
  savedConnections: SavedConnectionOption[];
  /**
   * The inline-hop passwords stored for the saved connection, by hop identity
   * (`user@host:port`), with the user's pending clears (#4431).
   */
  storedHopSecrets?: StoredSecretsControl;
  /**
   * The errors to show under this hop's fields, by field key (`host`), once
   * they are the user's to fix: after leaving the field or a refused Save
   * (#8885). Each marks its input `aria-invalid`, like a target field.
   */
  errors?: Readonly<Record<string, string>>;
}

/**
 * Hop fields the validator requires (#8885): their labels carry the required
 * mark, whatever the target's schema says about its own field.
 */
const REQUIRED_HOP_FIELDS = new Set(["host", "username", "port"]);

/**
 * Read a hop field value in the shape {@link DynamicField} expects. The port
 * follows the shared `number | ""` blank-value convention (#1444): a cleared
 * port is stored as `""`, but the numeric widget wants `undefined` to render
 * blank (an empty string would coerce to `0`).
 */
function fieldValue(hop: JumpHostConfig, key: string): unknown {
  const raw = (hop as unknown as Record<string, unknown>)[key];
  if (key === "port") return raw === "" ? undefined : raw;
  return raw;
}

/**
 * Translate a {@link DynamicField} change back into a {@link JumpHostConfig}
 * patch, preserving the exact stored shape: `host`/`username`/`authMethod` are
 * non-optional strings (empty string, never `undefined`); a cleared `port` is
 * `""` (#1444); `keyPath`/`password`/`connectTimeoutSecs` clear to `undefined`.
 */
function fieldPatch(key: string, value: unknown): Partial<JumpHostConfig> {
  switch (key) {
    case "port":
      return { port: value === undefined ? "" : (value as number) };
    case "host":
      return { host: (value as string) ?? "" };
    case "username":
      return { username: (value as string) ?? "" };
    case "authMethod":
      return { authMethod: (value as string) ?? "" };
    default:
      return { [key]: value } as Partial<JumpHostConfig>;
  }
}

/**
 * The fields for a single jump host hop. A hop is configured one of two ways
 * (#940): by **referencing a saved SSH connection** (a dropdown; stored as
 * `connectionId`) or by **inline configuration** (host, port, username, auth).
 * The inline fields are rendered through the shared schema-driven
 * {@link DynamicField} against the SSH connection schema, so they
 * stay identical to the primary connection form — no hand-rolled inputs and no
 * locally re-declared auth-method list. The per-hop connect timeout applies to
 * both modes. Used both for a lone jump host and inside a hop card in a
 * multi-hop chain.
 */
export function JumpHostEntry({
  hop,
  index,
  labelPrefix,
  fields,
  onChange,
  savedConnections,
  storedHopSecrets,
  errors = {},
}: JumpHostEntryProps) {
  const named = (key: string, label: string) =>
    labelPrefix ? hopFieldLabel(labelPrefix, key, label) : label;
  const tid = (field: string) => `jump-host-${field}-${index}`;
  const mode: "saved" | "inline" = hop.connectionId ? "saved" : "inline";
  // A referenced connection that is no longer in the list (deleted/renamed).
  const refMissing = mode === "saved" && !savedConnections.some((o) => o.id === hop.connectionId);
  // A referenced id held by more than one connection file cannot be resolved (#3602).
  const refAmbiguous =
    mode === "saved" && savedConnections.some((o) => o.id === hop.connectionId && o.ambiguous);
  const firstPickable = savedConnections.find((o) => !o.ambiguous);
  const noSavedAvailable = firstPickable === undefined;

  // The connect timeout applies to both modes; the SSH-sourced fields are the
  // inline configuration.
  const inlineFields = fields.filter((f) => f.key !== "connectTimeoutSecs");
  const timeoutField = fields.find((f) => f.key === "connectTimeoutSecs");

  const selectSaved = () => {
    if (mode === "saved") return;
    // Default to the first available connection (the dropdown's natural value)
    // and clear inline fields so a reference doesn't carry stale config.
    onChange({ connectionId: firstPickable?.id ?? "", host: "", username: "" });
  };

  const selectInline = () => {
    if (mode === "inline") return;
    onChange({ connectionId: undefined });
  };

  // The typed user the last Host split did not take (#9357).
  const [keptUser, setKeptUser] = useState<{ kept: string; typed: string } | null>(null);

  // Split a target typed into the hop's Host on blur with the same parser and
  // rules as the connection form's Host field (#9357): `ops@db01:2222` → Host
  // `db01`, Port 2222, and Username `ops` when it is empty.
  const splitHost = () => {
    const split = splitHostField(hop.host ?? "", {
      hasPort: fields.some((f) => f.key === "port"),
      hasUsername: fields.some((f) => f.key === "username"),
      currentUsername: hop.username,
    });
    if (!split) return;
    onChange(split.patch);
    setKeptUser(split.keptUser ?? null);
  };

  const renderField = (field: SettingsField) => {
    const value = fieldValue(hop, field.key);
    // A hop's password is stored by the hop's identity, so the indicator follows
    // the hop through reordering (#4431).
    const storedSecret =
      field.key === "password"
        ? storedSecretState(
            storedHopSecrets,
            hopIdentity(hop as unknown as Record<string, unknown>),
            value
          )
        : undefined;
    const shownField = {
      ...field,
      label: named(field.key, field.label),
      required: field.required || REQUIRED_HOP_FIELDS.has(field.key),
    };
    return (
      <DynamicField
        key={field.key}
        field={shownField}
        value={value}
        onChange={(next) => {
          onChange(fieldPatch(field.key, next));
          if (field.key === "username") setKeptUser(null);
        }}
        onBlur={field.key === "host" ? splitHost : undefined}
        testId={hopFieldTestId(index, field.key)}
        extraHint={
          field.key === "username" && keptUser ? (
            <HostSplitNote keptUser={keptUser} testIdBase={hopFieldTestId(index, "username")} />
          ) : undefined
        }
        error={errors[field.key]}
        storedSecret={storedSecret}
      />
    );
  };

  // What each source means (#6036).
  const savedHelp = choiceHelp("jumpHostSource", "saved")!;
  const inlineHelp = choiceHelp("jumpHostSource", "inline")!;

  return (
    <>
      <Field
        variant="settings"
        label={named("source", "Source")}
        // What the chosen source means for this connection (#6036).
        hint={t(
          mode === "saved"
            ? "choice.jumpHostSource.saved.chosen"
            : "choice.jumpHostSource.inline.chosen"
        )}
        hintTestId={`jump-host-source-chosen-${index}`}
      >
        <RadioGroup
          variant="cards"
          // Below the cards: the other card stays in view while comparing.
          helpSide="bottom"
          orientation="horizontal"
          value={mode}
          onValueChange={(v) => (v === "saved" ? selectSaved() : selectInline())}
          aria-label={labelPrefix ? named("source", "Source") : "Jump host source"}
          options={[
            {
              value: "saved",
              label: "Saved connection",
              description: savedHelp.summary,
              disabled: noSavedAvailable && mode !== "saved",
              // The reason it is unavailable is its tooltip then; two would open.
              title: noSavedAvailable ? "No saved SSH connections to reference" : undefined,
              help: noSavedAvailable ? undefined : savedHelp.lines,
              "data-testid": `jump-host-source-saved-${index}`,
            },
            {
              value: "inline",
              label: "Inline configuration",
              description: inlineHelp.summary,
              help: inlineHelp.lines,
              "data-testid": `jump-host-source-inline-${index}`,
            },
          ]}
        />
      </Field>

      {mode === "saved" ? (
        <Field
          variant="settings"
          label={named("connectionId", "Connection")}
          error={
            refAmbiguous
              ? "A connection with this id exists in more than one connection file, so it cannot " +
                "be used as a jump host. Rename or move one of them, or configure the hop inline."
              : undefined
          }
          errorTestId={tid("ambiguous")}
        >
          <Select
            value={hop.connectionId ?? ""}
            onChange={(v) => onChange({ connectionId: v })}
            aria-label={named("connectionId", "Connection")}
            data-testid={`jump-host-connection-${index}`}
          >
            {refMissing && (
              <SelectItem value={hop.connectionId ?? ""}>{hop.connectionId} (not found)</SelectItem>
            )}
            {savedConnections.map((opt) => (
              <SelectItem key={opt.id} value={opt.id} disabled={opt.ambiguous}>
                {opt.ambiguous ? `${opt.label} (in several connection files)` : opt.label}
              </SelectItem>
            ))}
          </Select>
        </Field>
      ) : (
        inlineFields
          .filter((field) => isFieldVisible(field, hop as unknown as Record<string, unknown>))
          .map(renderField)
      )}

      {timeoutField && renderField(timeoutField)}
    </>
  );
}
