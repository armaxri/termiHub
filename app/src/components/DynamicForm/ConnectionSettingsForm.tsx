import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Controller } from "react-hook-form";
import { useZodEditorForm } from "@/hooks/useZodEditorForm";
import { useRevealedErrors } from "@/hooks/useRevealedErrors";
import { ChevronRight } from "lucide-react";
import type { SettingsSchema, SettingsGroup } from "@/types/schema";
import type { ConnectionFolder, SavedConnection } from "@/types/connection";
import { interpolateSettings, isFieldVisible, withSchemaDefaults } from "@/utils/schemaDefaults";
import { splitHostField } from "@/utils/quickConnect";
import { HostSplitNote } from "./HostSplitNote";
import { ResolutionScaleNote } from "./ResolutionScaleNote";
import { dynamicResolutionStaysPut } from "@/types/remoteDesktop";
import { ftpPortForTlsMode } from "@/utils/ftpSecurity";
import { vncPortForDisplay } from "@/utils/vncDisplayPort";
import { settingsSchemaToZod } from "./settingsSchemaToZod";
import { DynamicField } from "./DynamicField";
import { savedConnectionValues } from "./savedConnectionValues";
import { settingsGroupSummary } from "@/utils/settingsGroupSummary";
import {
  connectionSecretState,
  storedSecretState,
  untickedSecrets,
  type StoredSecretsControl,
} from "./storedSecrets";
import type { StoredSecretState } from "./DynamicField";
import { SAVE_PASSWORD_KEY } from "@/utils/credentialStorageCopy";
import {
  KeyPassphraseHandoffContext,
  type GeneratedKeyPassphrase,
  type KeyPassphraseHandoff,
} from "./generatedKeyPassphrase";
import { SshKeyInstallContext, type SshKeyInstallTarget } from "./sshKeyInstall";
import type { DetectedTargetSource } from "./SchemaTargetField";

import { ICON_SIZE } from "@/components/ui/iconSize";
/**
 * The settings key whose secret has its own credential entries (with the key
 * passphrase, the connection's own saved secrets, #6965); every other
 * password field is a field secret.
 */
const PASSWORD_KEY = "password";

/** The key-auth field the saved key passphrase is shown under (#6965). */
const KEY_PATH_KEY = "keyPath";

/** Stable empty lists for the optional saved-connection props. */
const NO_CONNECTIONS: SavedConnection[] = [];
const NO_FOLDERS: ConnectionFolder[] = [];

/**
 * The stored-secret row of `field`: the connection's own password or key
 * passphrase (#6965), or one of its other stored field secrets (#4431).
 */
function storedSecretFor(
  field: { key: string; fieldType: { type: string } },
  value: unknown,
  fieldSecrets: StoredSecretsControl | undefined,
  connectionSecrets: StoredSecretsControl | undefined
): StoredSecretState | undefined {
  if (field.key === PASSWORD_KEY) {
    return field.fieldType.type === "password"
      ? connectionSecretState(connectionSecrets, field.key, value)
      : undefined;
  }
  if (field.key === KEY_PATH_KEY) return connectionSecretState(connectionSecrets, field.key, value);
  return field.fieldType.type === "password"
    ? storedSecretState(fieldSecrets, field.key, value)
    : undefined;
}

/** Content placed beside the field with `key` (see `afterField`/`beforeField`). */
export interface FieldSlot {
  key: string;
  node: React.ReactNode;
}

/** A section placed after the group with `key` (see `afterGroup`). */
export interface GroupSlot {
  key: string;
  node: React.ReactNode;
}

/** The slots of `slots` that belong to the field or group `key`, in order. */
function slotsFor(
  slots: FieldSlot | readonly FieldSlot[] | undefined,
  key: string
): React.ReactNode[] {
  if (!slots) return [];
  const list: readonly FieldSlot[] = Array.isArray(slots) ? slots : [slots as FieldSlot];
  return list
    .filter((slot) => slot.key === key)
    .map((slot, i) => <React.Fragment key={`${key}-slot-${i}`}>{slot.node}</React.Fragment>);
}

interface ConnectionSettingsFormProps {
  schema: SettingsSchema;
  settings: Record<string, unknown>;
  onChange: (settings: Record<string, unknown>) => void;
  /**
   * The connection's own saved password / key passphrase, with the user's
   * pending clears (#6965): a "saved · Clear" row under the empty password
   * field (password auth) or under the key path (key auth).
   */
  storedConnectionSecrets?: StoredSecretsControl;
  /**
   * The saved record has "Save credentials" on: unticking it removes the
   * saved password / passphrase on save (#6963), which their rows then say
   * in place, with Undo re-ticking the box (#6978).
   */
  savedWithSaveCredentials?: boolean;
  /**
   * When true, credential storage is off (None mode, #5186): the
   * `savePassword` toggle renders disabled with an "Enable credential
   * storage…" action instead of silently disappearing.
   */
  credentialStorageOff?: boolean;
  /**
   * When true, no credential-storage choice exists yet (#5187): turning the
   * `savePassword` toggle on first opens the one-time storage chooser, and the
   * toggle only turns on once a store is set up.
   */
  credentialStorageChoose?: boolean;
  /**
   * The schema secrets other than `password` stored for the saved connection,
   * by settings key, with the user's pending clears (#4431). An empty password
   * field among them shows a "saved" placeholder and a Clear control.
   */
  storedFieldSecrets?: StoredSecretsControl;
  /**
   * Pre-supplied serial port names for `serialPort` fields.
   * Pass the remote agent's `availableSerialPorts` here when editing an
   * agent definition so the dropdown reflects the remote machine's ports.
   */
  availablePorts?: string[];
  /**
   * When set, `serialPort` fields rescan this connected agent's ports while
   * visible (#5069) — pass the agent's id only when it advertises
   * `serialPortRescan`. `availablePorts` stays the fallback.
   */
  serialPortAgentId?: string;
  /**
   * Whether `dockerContainer` fields may list the LOCAL container runtime's
   * containers. Pass `false` for agent-hosted connections, whose
   * containers live on the agent's machine; the field then accepts a typed
   * name/ID only. Defaults to `true`.
   */
  localContainerListing?: boolean;
  /**
   * When set, `dockerContainer` fields list the containers of this connected
   * agent's host instead (#3424) — pass the agent's id when editing an
   * agent-hosted Docker connection. An agent too old to list containers
   * degrades to the typed name/ID field. Takes precedence over
   * `localContainerListing`.
   */
  containerListingAgentId?: string;
  /**
   * The saved connections (the unified view) that `savedConnection` fields
   * list (#4194), and their folders for path labels. A picked connection's
   * host is exposed to conditions and notices as `<key>.host`.
   */
  savedConnections?: SavedConnection[];
  connectionFolders?: ConnectionFolder[];
  /**
   * Values the editor derives outside the form for visibility conditions and
   * notice placeholders, e.g. `proxyJump.enabled` / `proxyJump.host` from the
   * Jump host section (#9101).
   */
  derivedValues?: Record<string, unknown>;
  /**
   * Reports overall client-side validity plus a per-field error map (keyed by
   * field key) whenever validation state changes. Only currently-visible fields
   * are considered, so a required field hidden by `visibleWhen` never blocks.
   * The parent uses this to disable Save/Save and connect on invalid input.
   */
  onValidityChange?: (valid: boolean, errors: Record<string, string>) => void;
  /**
   * Field keys to hide (and exclude from validation) regardless of the
   * schema — e.g. the password fields while a shared named credential
   * supplies the secret (#3557). Values stay in the form untouched.
   */
  hiddenFieldKeys?: readonly string[];
  /**
   * Extra content rendered right after the field with `key` while that field
   * is shown — e.g. the shared-credential picker after `authMethod` (#3557).
   * Several slots on one field render in the given order.
   */
  afterField?: FieldSlot | readonly FieldSlot[];
  /**
   * Extra content rendered right before the field with `key` while that field
   * is shown, inside its group — e.g. SSH agent forwarding just above X11
   * forwarding, so both forwarding toggles sit together (#8890).
   */
  beforeField?: FieldSlot | readonly FieldSlot[];
  /**
   * Whole sections rendered right after the group with `key` — e.g. the SSH
   * route (Jump host, SSH tunnels) after Authentication, before Advanced
   * (#8890). They render even when that group shows no field.
   */
  afterGroup?: readonly GroupSlot[];
  /**
   * The schema field shown as the shared detected-target picker (#9505) —
   * e.g. WSL's Distribution, with Refresh, its default marked and one status
   * line. A notice named by `unavailableNoticeKey` is not rendered on its
   * own: its message becomes the picker's status line.
   */
  detectedTarget?: DetectedTargetSource;
  /**
   * A compact action rendered beside the label of the field with `key` — e.g.
   * "Fill from ~/.ssh/config…" next to Host (#5835), so a helper does not push
   * the first field down.
   */
  labelAction?: { key: string; node: React.ReactNode };
  /**
   * A section-level note rendered as the first shown group's description,
   * inside its header (above the divider) — e.g. the `${VAR}` expansion hint,
   * which applies to the connection fields rather than to the editor's Type
   * select (#5560), and must not read as the first field's label (#5641).
   * When the schema marks `${VAR}` fields, it goes with the first shown one
   * instead: its group header if that field leads the group, else right after
   * that field (#6321).
   */
  leadNote?: React.ReactNode;
  /**
   * Show every field error at once — pass `true` once the user tried to save
   * (#5909). Otherwise a field's error appears only after the user edited the
   * field and left it, so a new form does not open full of red messages.
   */
  showAllErrors?: boolean;
  /**
   * One extra line under the hint of the field with `key` — e.g. that a local
   * shell's variables override workspace variables of the same name (#6995).
   */
  fieldNote?: { key: string; text: string };
  /**
   * Problems found outside the schema, by field key — e.g. that a local
   * shell's custom shell path was not found (#9502). A shown field's problem
   * blocks validity like a schema error and shows under the field at once,
   * as it is checked while typing. A schema error on the same field wins.
   */
  fieldProblems?: Readonly<Record<string, string>>;
  /**
   * Receives the passphrase a key made with "Generate new key…" was given
   * (#7075), so the editor can use it instead of asking for it again. Omitted:
   * the passphrase is not handed over.
   */
  onGeneratedKeyPassphrase?: (key: GeneratedKeyPassphrase) => void;
  /**
   * Offers "Install on server…" next to Key path (#7076) for the server this
   * form describes; `connectionName` is named in an unknown-host prompt.
   * Omitted: no install is offered (agent connections, other types).
   */
  sshKeyInstall?: { connectionName?: string };
}

/**
 * Generic connection settings form renderer backed by react-hook-form and zod.
 *
 * Manages field state, dirty tracking, and client-side validation internally.
 * Changes are propagated to the parent via `onChange` on every field update.
 * Backend validation in Agent.connect remains authoritative; zod is UX only.
 */
export function ConnectionSettingsForm({
  schema,
  settings,
  onChange,
  storedConnectionSecrets,
  savedWithSaveCredentials = false,
  credentialStorageOff,
  credentialStorageChoose,
  storedFieldSecrets,
  availablePorts,
  serialPortAgentId,
  localContainerListing = true,
  containerListingAgentId,
  savedConnections = NO_CONNECTIONS,
  derivedValues,
  connectionFolders = NO_FOLDERS,
  onValidityChange,
  hiddenFieldKeys,
  afterField,
  beforeField,
  afterGroup,
  labelAction,
  leadNote,
  detectedTarget,
  showAllErrors = false,
  fieldNote,
  fieldProblems,
  onGeneratedKeyPassphrase,
  sshKeyInstall,
}: ConnectionSettingsFormProps) {
  const zodSchema = useMemo(() => settingsSchemaToZod(schema), [schema]);

  // The shared RHF + zod scaffold: `watchedValues` is a complete,
  // stable snapshot of the form, and `schemaErrors` holds every zod issue. Only
  // the visible fields' errors count towards validity (see `validity` below).
  const {
    form: { control, watch, reset, setValue, getValues },
    draft: watchedValues,
    errors: schemaErrors,
  } = useZodEditorForm<Record<string, unknown>>({ schema: zodSchema, defaultValues: settings });
  // Which errors the user sees (#5909): an edited field's once they leave it,
  // all of them once they try to save. Validity below still counts every one.
  const {
    shown: shownSchemaErrors,
    revealProps,
    rebaseline: rebaselineErrors,
  } = useRevealedErrors(schemaErrors, watchedValues, showAllErrors);

  // Whether this schema has a sibling `port` field — gates the host:port split.
  const hasPortField = useMemo(
    () => schema.groups.some((g) => g.fields.some((f) => f.key === "port")),
    [schema]
  );

  // Whether this schema is FTP-shaped (has both a `tlsMode` select and a `port`
  // field) — gates the TLS-mode → port auto-adjust special-case below.
  const hasTlsAndPort = useMemo(
    () => hasPortField && schema.groups.some((g) => g.fields.some((f) => f.key === "tlsMode")),
    [schema, hasPortField]
  );

  // Whether this schema is VNC-shaped (has both a `display` field and a `port`
  // field) — gates the live display↔port interplay special-case below.
  const hasVncDisplay = useMemo(
    () => hasPortField && schema.groups.some((g) => g.fields.some((f) => f.key === "display")),
    [schema, hasPortField]
  );

  // VNC display↔port interplay (#1716): a VNC server listens on `5900 + display`,
  // so editing the display number auto-fills the port, and editing the port
  // directly clears the display (the explicit port then
  // wins). Wired into the field `onChange` rather than a `watch` effect so it
  // fires only on genuine user edits: `setValue` below updates the sibling
  // field's value without re-invoking its `onChange`, so there is no feedback
  // loop and no spurious change on mount/reset. Auto-fill never overwrites an
  // intentional port with an invalid/cleared display (see `vncPortForDisplay`).
  const syncDisplayPort = useCallback(
    (fieldKey: string, value: unknown) => {
      if (!hasVncDisplay) return;
      if (fieldKey === "display") {
        const port = vncPortForDisplay(value);
        if (port !== null && getValues("port") !== port) {
          setValue("port", port, { shouldValidate: true, shouldDirty: true });
        }
      } else if (fieldKey === "port") {
        const currentDisplay = getValues("display");
        if (currentDisplay !== undefined && currentDisplay !== null && currentDisplay !== "") {
          // Clear to `null` rather than `undefined`: react-hook-form's Controller
          // does not re-render a controlled input when a value is set back to
          // `undefined`, so the numeric widget would keep showing the stale
          // display. `null` clears the widget (NumberField treats it as empty)
          // and, unlike `""`, deserializes cleanly to the backend's
          // `display: Option<u16>` as "no display" — the explicit port then wins.
          setValue("display", null, { shouldValidate: true, shouldDirty: true });
        }
      }
    },
    [hasVncDisplay, getValues, setValue]
  );

  // Whether this schema has a sibling `username` field — gates the user@ split.
  const hasUsernameField = useMemo(
    () => schema.groups.some((g) => g.fields.some((f) => f.key === "username")),
    [schema]
  );

  // The typed user the last Host split did not take, because Username already
  // named another (#9357): said under Username, never dropped silently.
  const [keptUser, setKeptUser] = useState<{ kept: string; typed: string } | null>(null);

  // Split a target typed into the Host field on blur (PR #195 / #895, #9357),
  // with the one target parser quick connect reads (`splitHostField`):
  // `ops@db01:2222` → host `db01`, port `2222`, and user `ops` when Username is
  // empty; `ssh://ops@db01` drops the scheme; `[::1]:22` → IPv6 host + port; a
  // bare host or bare IPv6 is left untouched.
  const handleFieldBlur = useCallback(
    (fieldKey: string, value: unknown) => {
      if (fieldKey !== "host" || !hasPortField) return;
      if (typeof value !== "string") return;
      const split = splitHostField(value, {
        hasPort: hasPortField,
        hasUsername: hasUsernameField,
        currentUsername: getValues("username"),
      });
      if (!split) return;
      const opts = { shouldValidate: true, shouldDirty: true };
      setValue("host", split.patch.host, opts);
      if (split.patch.port !== undefined) setValue("port", split.patch.port, opts);
      if (split.patch.username !== undefined) setValue("username", split.patch.username, opts);
      setKeptUser(split.keptUser ?? null);
    },
    [hasPortField, hasUsernameField, getValues, setValue]
  );

  // Snapshot of the values most recently seeded into the form or propagated to
  // the parent. The `watch` propagation below skips an emission whose values
  // match this snapshot, which suppresses the no-op `onChange` that `reset`
  // echoes on a type switch — WITHOUT a sticky "am I resetting?" flag.
  //
  // A flag was the previous approach and was unsafe: it was set before
  // `reset`, expecting the synchronous watch echo to consume it, but that echo is
  // not guaranteed to reach our subscription. When the parent passes a fresh
  // `onChange` identity on the switch render, React tears the watch subscription
  // down and rebuilds it *around* the reset (effect cleanup runs before setup),
  // so the echo lands on no subscriber, the flag stays set, and it then swallows
  // the next genuine user edit. Comparing values has no such ordering hazard.
  const lastPropagatedRef = useRef<string>(JSON.stringify(settings));

  // Reset the form when the connection type changes (schema groups differ).
  //
  // Every field key in the new schema is seeded to `undefined` before the new
  // settings are layered on top. react-hook-form keeps a value cache keyed by
  // field name (shouldUnregister defaults to false), so when two connection
  // types share a field name (e.g. both local and SSH have a `shell` field) a
  // bare `reset(settings)` that omits that key leaves the *previous* type's
  // cached value in place — the local shell (`powershell` on Windows) then
  // leaks into a new SSH connection's Advanced → Shell field and cannot be
  // cleared (#1820). Explicitly clearing every current-schema key overrides the
  // stale cache so absent keys reset to empty.
  const schemaKey = schema.groups.map((g) => g.key).join("|");
  const prevSchemaKey = useRef(schemaKey);
  useEffect(() => {
    if (prevSchemaKey.current !== schemaKey) {
      prevSchemaKey.current = schemaKey;
      const cleared: Record<string, unknown> = {};
      for (const group of schema.groups) {
        for (const field of group.fields) {
          // Clear to `null`, not `undefined`: react-hook-form's `reset` ignores
          // keys whose value is `undefined` and falls back to its per-name value
          // cache, which is exactly what leaks the previous type's shared-name
          // field (#1820). `null` is an explicit "empty" that overrides the cache
          // and renders as blank in every widget (`value ?? ""`).
          cleared[field.key] = null;
        }
      }
      const resetValues = { ...cleared, ...settings };
      // Seed the snapshot *before* reset so the reset's watch echo is recognised
      // as a no-op and not forwarded to the parent as a spurious change.
      lastPropagatedRef.current = JSON.stringify(resetValues);
      reset(resetValues);
      // Another type's form is a fresh form: nothing is the user's to fix yet.
      rebaselineErrors();
    }
    // Only trigger on schema change, not on every settings update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schemaKey]);

  // Propagate every genuine form value change to the parent. Skip an emission
  // whose serialized values equal the last snapshot: that only ever happens for
  // the reset echo (values just seeded) — a real edit necessarily differs. A
  // mismatched key order can at worst cause one harmless redundant propagation;
  // it can never falsely suppress a genuine edit, since equal strings require
  // equal content.
  useEffect(() => {
    const subscription = watch((values) => {
      const snapshot = JSON.stringify(values);
      if (snapshot === lastPropagatedRef.current) return;
      lastPropagatedRef.current = snapshot;
      onChange(values as Record<string, unknown>);
    });
    return () => subscription.unsubscribe();
  }, [watch, onChange]);

  // The connection's own saved secrets, read as cleared while the draft
  // unticks "Save credentials" (#6978).
  const unticked = savedWithSaveCredentials && watchedValues?.[SAVE_PASSWORD_KEY] !== true;
  const retick = useCallback(
    () => setValue(SAVE_PASSWORD_KEY, true, { shouldDirty: true, shouldValidate: true }),
    [setValue]
  );
  const connectionSecrets = useMemo(
    () => untickedSecrets(storedConnectionSecrets, unticked, retick),
    [storedConnectionSecrets, unticked, retick]
  );

  // `visibilityValues` overlays the live form values on the schema defaults so a
  // key the saved config omits evaluates `visibleWhen` as its default (the value
  // the field itself renders), plus the values derived from picked saved
  // connections (`<key>.host`, #4194).
  const visibilityValues = useMemo(
    () => ({
      ...withSchemaDefaults(schema, watchedValues),
      ...savedConnectionValues(schema, watchedValues, savedConnections),
      ...derivedValues,
    }),
    [schema, watchedValues, savedConnections, derivedValues]
  );
  // Dynamic resolution resizes only in the "Resize remote to tab" scale mode
  // (#9448): say so under Resolution, with a one-click switch.
  const hasScaleMode = useMemo(
    () => schema.groups.some((g) => g.fields.some((f) => f.key === "scaleMode")),
    [schema]
  );
  const resolutionStaysPut = hasScaleMode && dynamicResolutionStaysPut(visibilityValues);
  const switchToResizeScale = useCallback(
    () => setValue("scaleMode", "match", { shouldDirty: true, shouldValidate: true }),
    [setValue]
  );
  const isShown = useCallback(
    (field: SettingsGroup["fields"][number]) =>
      isFieldVisible(field, visibilityValues) && !hiddenFieldKeys?.includes(field.key),
    [visibilityValues, hiddenFieldKeys]
  );

  // Port auto-adjust special-case (FTP): the schema `Condition` is `equals`-only
  // and cannot mutate a value, so when the user switches TLS Mode we snap the
  // control port to the mode's default (990 for implicit FTPS, 21 otherwise) —
  // but only when it still sits on a standard port, preserving a custom one.
  const tlsMode = watchedValues?.tlsMode as string | undefined;
  const prevTlsMode = useRef(tlsMode);
  useEffect(() => {
    const previous = prevTlsMode.current;
    prevTlsMode.current = tlsMode;
    if (!hasTlsAndPort || previous === undefined || tlsMode === previous) return;
    const currentPort = watchedValues?.port as number | undefined;
    const nextPort = ftpPortForTlsMode(tlsMode, currentPort);
    if (nextPort !== null) {
      setValue("port", nextPort, { shouldValidate: true, shouldDirty: true });
    }
    // Only react to a TLS-mode change; `watchedValues.port` is read as a live
    // snapshot and intentionally excluded to avoid re-running on port edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tlsMode, hasTlsAndPort, setValue]);

  // Overall validity + per-field error map for currently-visible fields, from
  // the hook's synchronous schema check (not react-hook-form's async error
  // proxy), so the signal is deterministic and recomputes on every value change.
  // Issues are folded onto their top-level field key. A required field hidden by
  // `visibleWhen` is excluded, so it never blocks the parent's Save.
  const validity = useMemo(() => {
    const errorMap: Record<string, string> = {};
    for (const [path, message] of Object.entries(schemaErrors)) {
      const key = path.split(".")[0];
      if (!(key in errorMap)) errorMap[key] = message;
    }
    const visibleErrors: Record<string, string> = {};
    for (const group of schema.groups) {
      for (const field of group.fields) {
        const error = errorMap[field.key] ?? fieldProblems?.[field.key];
        if (isShown(field) && error) {
          visibleErrors[field.key] = error;
        }
      }
    }
    return { valid: Object.keys(visibleErrors).length === 0, errors: visibleErrors };
  }, [schemaErrors, isShown, schema, fieldProblems]);

  // Only propagate when the reported validity actually changes, so typing more
  // characters into an already-valid (or already-invalid, same-errors) field
  // doesn't churn a fresh error object into the parent every keystroke.
  const lastReportedRef = useRef<string>("");
  useEffect(() => {
    const signal = `${validity.valid}|${JSON.stringify(validity.errors)}`;
    if (signal === lastReportedRef.current) return;
    lastReportedRef.current = signal;
    onValidityChange?.(validity.valid, validity.errors);
  }, [validity, onValidityChange]);

  // The top-level field keys whose error is revealed.
  const revealedKeys = useMemo(
    () => new Set(Object.keys(shownSchemaErrors).map((path) => path.split(".")[0])),
    [shownSchemaErrors]
  );

  const saveBoxShown = schema.groups.some((g) =>
    g.fields.some((f) => f.key === SAVE_PASSWORD_KEY && isShown(f))
  );
  // Before a storage choice exists, the shown password field says a typed
  // password isn't saved and offers "Turn on saving…" (#5835). With storage
  // off, that one line sits under the disabled save switch instead, the same
  // for every type and auth method (#8294); the password field says it only
  // when no save switch is shown. Never both.
  const passwordNotSaved =
    (credentialStorageChoose === true || (credentialStorageOff === true && !saveBoxShown)) &&
    schema.groups.some((g) => g.fields.some((f) => f.key === PASSWORD_KEY && isShown(f)));

  // A generated key's passphrase goes to the editor (#7075). "Save
  // credentials" decides whether it is saved (#6963); the Generate dialog may
  // tick it (the opt-in) only while a store is set up and the box is shown.
  const saveCredentials = watchedValues?.[SAVE_PASSWORD_KEY] === true;
  const canTurnOnSave = saveBoxShown && !credentialStorageOff && !credentialStorageChoose;
  const keyPassphraseHandoff = useMemo((): KeyPassphraseHandoff | null => {
    if (!onGeneratedKeyPassphrase) return null;
    return {
      saveCredentials,
      turnOnSaveCredentials: canTurnOnSave ? retick : undefined,
      onGenerated: onGeneratedKeyPassphrase,
    };
  }, [onGeneratedKeyPassphrase, saveCredentials, canTurnOnSave, retick]);

  // "Install on server…" (#7076) installs for the server these values name,
  // and may switch the connection to key auth afterwards.
  const usesKeyAuth = watchedValues?.authMethod === "key";
  const installConnectionName = sshKeyInstall?.connectionName;
  const keyInstallTarget = useMemo((): SshKeyInstallTarget | null => {
    if (!sshKeyInstall) return null;
    return {
      settings: watchedValues ?? {},
      connectionName: installConnectionName,
      switchToKeyAuth: usesKeyAuth
        ? undefined
        : () => setValue("authMethod", "key", { shouldDirty: true, shouldValidate: true }),
    };
  }, [sshKeyInstall, watchedValues, installConnectionName, usesKeyAuth, setValue]);

  // Where the lead note goes (#6321): with the first shown field that expands
  // `${VAR}`. When that field leads its group, the note is the group's header
  // description; otherwise it sits inside that field under its hint (#6342), so it
  // keeps the field gap before the next label and does not sit above a
  // field it cannot apply to (the local shell's Shell select). A schema that
  // marks no field either way falls back to the first group that renders at
  // all; one that marks its fields but shows none that expands `${VAR}` (the
  // WSL form) gets no note (#6991).
  const leadNoteField = useMemo(() => {
    for (const group of schema.groups) {
      const visible = group.fields.filter(isShown);
      const index = visible.findIndex((f) => f.supportsEnvExpansion === true);
      if (index >= 0) {
        return { groupKey: group.key, fieldKey: index === 0 ? undefined : visible[index].key };
      }
    }
    return undefined;
  }, [schema, isShown]);
  const schemaMarksExpansion = useMemo(
    () => schema.groups.some((g) => g.fields.some((f) => f.supportsEnvExpansion !== undefined)),
    [schema]
  );
  // Already "shown" when no note may go anywhere, so no group takes it.
  let leadNoteShown = !leadNoteField && schemaMarksExpansion;
  return (
    <KeyPassphraseHandoffContext.Provider value={keyPassphraseHandoff}>
      <SshKeyInstallContext.Provider value={keyInstallTarget}>
        <div data-testid="connection-settings-form" {...revealProps}>
          {schema.groups.map((group) => {
            const visibleFields = group.fields.filter(isShown);
            const groupSlots = slotsFor(afterGroup, group.key);
            const trailing =
              groupSlots.length > 0 ? (
                <React.Fragment key={`${group.key}-after`}>{groupSlots}</React.Fragment>
              ) : null;
            if (visibleFields.length === 0) return trailing;
            const isLeadGroup = leadNoteField
              ? leadNoteField.groupKey === group.key && leadNoteField.fieldKey === undefined
              : !leadNoteShown;
            leadNoteShown = true;
            return (
              <React.Fragment key={group.key}>
                <FormGroupSection
                  group={group}
                  description={isLeadGroup ? leadNote : undefined}
                  summary={settingsGroupSummary(group.key, visibilityValues)}
                >
                  {visibleFields.map((field) => (
                    <React.Fragment key={field.key}>
                      {slotsFor(beforeField, field.key)}
                      {
                        // Display-only notice fields carry no value, so they render
                        // standalone rather than through a react-hook-form Controller.
                        // Their message may name live values as `{{fieldKey}}` (#4198).
                        field.fieldType.type === "notice" &&
                        detectedTarget?.unavailableNoticeKey === field.key ? null : field.fieldType
                            .type === "notice" ? (
                          <DynamicField
                            key={field.key}
                            field={
                              field.description
                                ? {
                                    ...field,
                                    description: interpolateSettings(
                                      field.description,
                                      visibilityValues
                                    ),
                                  }
                                : field
                            }
                            value={undefined}
                            onChange={() => {}}
                          />
                        ) : (
                          <Controller
                            key={field.key}
                            name={field.key}
                            control={control}
                            render={({ field: rhfField }) => (
                              <DynamicField
                                field={field}
                                value={rhfField.value}
                                onChange={(value: unknown) => {
                                  rhfField.onChange(value);
                                  syncDisplayPort(field.key, value);
                                  if (field.key === "username") setKeptUser(null);
                                }}
                                onBlur={() => handleFieldBlur(field.key, rhfField.value)}
                                labelAction={
                                  labelAction?.key === field.key ? labelAction.node : undefined
                                }
                                extraHint={fieldExtraHint(
                                  leadNoteField?.groupKey === group.key &&
                                    leadNoteField.fieldKey === field.key
                                    ? leadNote
                                    : undefined,
                                  fieldNote?.key === field.key ? fieldNote.text : undefined,
                                  field.key,
                                  field.key === "username" && keptUser ? (
                                    <HostSplitNote
                                      keptUser={keptUser}
                                      testIdBase="field-username"
                                    />
                                  ) : field.key === "resolutionMode" && resolutionStaysPut ? (
                                    <ResolutionScaleNote onSwitch={switchToResizeScale} />
                                  ) : undefined
                                )}
                                error={
                                  revealedKeys.has(field.key)
                                    ? validity.errors[field.key]
                                    : // Checked while typing, so shown at once (#9502).
                                      fieldProblems?.[field.key] && validity.errors[field.key]
                                }
                                credentialStorageOff={
                                  credentialStorageOff && field.key === SAVE_PASSWORD_KEY
                                }
                                credentialStorageChoose={
                                  credentialStorageChoose && field.key === SAVE_PASSWORD_KEY
                                }
                                passwordNotSaved={passwordNotSaved && field.key === PASSWORD_KEY}
                                storedSecret={storedSecretFor(
                                  field,
                                  rhfField.value,
                                  storedFieldSecrets,
                                  connectionSecrets
                                )}
                                availablePorts={availablePorts}
                                serialPortAgentId={serialPortAgentId}
                                detectedTarget={
                                  detectedTarget?.key === field.key
                                    ? {
                                        source: detectedTarget,
                                        unavailableReason: unavailableReasonFor(
                                          schema,
                                          detectedTarget
                                        ),
                                      }
                                    : undefined
                                }
                                containerContext={
                                  field.fieldType.type === "dockerContainer"
                                    ? {
                                        runtime: visibilityValues.runtime as string | undefined,
                                        listingEnabled:
                                          containerListingAgentId !== undefined ||
                                          localContainerListing,
                                        agentId: containerListingAgentId,
                                      }
                                    : undefined
                                }
                                savedConnectionContext={
                                  field.fieldType.type === "savedConnection"
                                    ? {
                                        connections: savedConnections,
                                        folders: connectionFolders,
                                        matchHost: matchHostOf(
                                          field.fieldType.matchHostField,
                                          visibilityValues
                                        ),
                                      }
                                    : undefined
                                }
                              />
                            )}
                          />
                        )
                      }
                      {slotsFor(afterField, field.key)}
                    </React.Fragment>
                  ))}
                </FormGroupSection>
                {trailing}
              </React.Fragment>
            );
          })}
        </div>
      </SshKeyInstallContext.Provider>
    </KeyPassphraseHandoffContext.Provider>
  );
}

/** The string value of the field `key` names, for a picker's host match. */
/**
 * The message of the schema notice saying the detected list could not be read
 * (#8848), when the schema carries one; it becomes the picker's status line.
 */
function unavailableReasonFor(
  schema: SettingsSchema,
  source: DetectedTargetSource
): string | undefined {
  if (!source.unavailableNoticeKey) return undefined;
  for (const group of schema.groups) {
    const notice = group.fields.find((f) => f.key === source.unavailableNoticeKey);
    if (notice) return notice.description ?? "";
  }
  return undefined;
}

function matchHostOf(key: string | undefined, values: Record<string, unknown>): string | undefined {
  const value = key === undefined ? undefined : values[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * One settings group section. A plain group renders its label as a static
 * heading with its fields below; a group flagged `collapsed` (progressive
 * disclosure) delegates to {@link CollapsibleGroupSection}. Kept as a
 * thin switch so only genuinely-collapsible groups pay for the open/close
 * state.
 */
function FormGroupSection({
  group,
  description,
  summary,
  children,
}: {
  group: SettingsGroup;
  /** Section description shown in the header, under the title (#5641). */
  description?: React.ReactNode;
  /** What a collapsed group holds, shown beside its label (#9105). */
  summary?: string;
  children: React.ReactNode;
}) {
  if (group.collapsed === true) {
    return (
      <CollapsibleGroupSection group={group} summary={summary}>
        {description}
        {children}
      </CollapsibleGroupSection>
    );
  }
  if (!description) {
    return (
      <div className="settings-panel__category" data-testid={`form-group-${group.key}`}>
        <h3 className="settings-panel__category-title">{group.label}</h3>
        {children}
      </div>
    );
  }
  // Title and description share the header, above the divider, so the
  // description reads as the section's, never as the first field's label.
  return (
    <div className="settings-panel__category" data-testid={`form-group-${group.key}`}>
      <div
        className="settings-panel__category-header"
        data-testid={`form-group-${group.key}-header`}
      >
        <h3 className="settings-panel__category-title">{group.label}</h3>
        {description}
      </div>
      {children}
    </div>
  );
}

/**
 * A settings group rendered as an expander: a real `<button>` header with
 * `aria-expanded`/`aria-controls` and a rotating chevron, starting collapsed.
 * The fields always stay mounted — collapsing toggles the `hidden` attribute,
 * so react-hook-form keeps every value and validation still runs against the
 * live form values; nothing is unregistered or dropped.
 */
function CollapsibleGroupSection({
  group,
  summary,
  children,
}: {
  group: SettingsGroup;
  /** The current values in a few words, beside the label (#9105). */
  summary?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const contentId = `${useId()}-group-content`;

  return (
    <div
      className="settings-panel__category settings-panel__category--collapsible"
      data-testid={`form-group-${group.key}`}
    >
      <button
        type="button"
        className="settings-panel__category-toggle"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => setOpen((prev) => !prev)}
        data-testid={`form-group-${group.key}-toggle`}
      >
        <ChevronRight
          size={ICON_SIZE.sm}
          className="settings-panel__category-chevron"
          data-open={open || undefined}
          aria-hidden="true"
        />
        <span className="settings-panel__category-title settings-panel__category-title--button">
          {group.label}
        </span>
        {summary && (
          <span
            className="settings-panel__category-summary"
            data-testid={`form-group-${group.key}-summary`}
          >
            {summary}
          </span>
        )}
      </button>
      <div
        id={contentId}
        className="settings-panel__category-content"
        hidden={!open}
        data-testid={`form-group-${group.key}-content`}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * The extra lines under one field's hint: the lead note when it goes with this
 * field, the caller's field note (#6995) and the form's own `extra` line (the
 * kept-user note, #9357). `undefined` when there are none, so the field renders
 * no empty details block.
 */
function fieldExtraHint(
  leadNote: React.ReactNode,
  note: string | undefined,
  fieldKey: string,
  extra?: React.ReactNode
): React.ReactNode {
  if (!note && !extra) return leadNote ?? undefined;
  return (
    <>
      {leadNote}
      {note && (
        <p className="settings-form__hint" data-testid={`field-${fieldKey}-field-note`}>
          {note}
        </p>
      )}
      {extra}
    </>
  );
}
