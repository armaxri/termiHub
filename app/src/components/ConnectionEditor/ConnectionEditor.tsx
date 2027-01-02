import { useAutoLockMinutes } from "@/hooks/useAutoLockMinutes";
import { toastingSaveFailure } from "@/utils/credentialSaveFailure";
import { toastConnectCanceledNotice } from "@/utils/connectCanceledToast";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { t } from "@/i18n/catalog";
import { useEditorSave } from "@/hooks/useEditorSave";
import { SAVE_FAILED, SAVE_NEEDS_FIELDS } from "@/utils/editorSave";
import { useConnectAgent, useConnectAgentDefinition } from "@/hooks/useConnectAgent";
import { useElementWidth } from "@/hooks/useElementWidth";
import { shellPathProblemMessage, useShellPathCheck } from "@/hooks/useShellPathCheck";
import { useState, useCallback, useEffect, useRef, useMemo, useId } from "react";
import type { ReactNode } from "react";
import { confirmOnceSaved } from "@/services/savedConnectionTrust";
import { announceSessionsOnOldSettings } from "@/store/savedConnectionSessions";
import { ITEM_DESCRIPTION_MAX_LENGTH, normalizeItemDescription } from "@/utils/itemDescription";
import { dropBlankEnvRowsFromSettings } from "@/utils/envVars";

import { Controller, useController, useForm, useWatch } from "react-hook-form";
import { useZodValidity } from "@/hooks/useZodEditorForm";
import { z } from "zod";
import { iconColorSchema, iconEmojiSchema } from "@/utils/connectionIconStyle";
import { ConnectionTypeIcon } from "@/utils/connectionIcons";
import { PlugZap, Palette, Settings, KeyRound, FileDown, Puzzle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { agentDefinitionRowKey, markRowSaved } from "@/store/savedRows";
import { useAppStore } from "@/store/appStore";
import { useLayoutRenderTree } from "@/store/layoutSelectors";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import {
  ConnectionConfig,
  ExternalAgentFile,
  ShellType,
  TerminalOptions,
  ConnectionEditorMeta,
  ConnectionEditorPrefillSource,
} from "@/types/terminal";
import {
  storeCredential,
  testTerminal,
  testConnectionCertDecision,
  cancelConnecting,
} from "@/services/api";
import { onConnectionTestCertPrompt } from "@/services/events";
import { RemoteDesktopCertPrompt } from "@/components/RemoteDesktop/RemoteDesktopCertPrompt";
import type { RemoteDesktopCertPromptPayload } from "@/types/remoteDesktop";
import { fireAndForget, frontendLog } from "@/utils/frontendLog";
import { openSshAgentSetupTab, SSH_AGENT_SETUP_LABEL } from "@/utils/sshAgentSetup";
import { persistSecretOnceConnected } from "@/utils/persistSecretOnceConnected";
import { resolveConnectSecret } from "@/utils/resolveConnectSecret";
import { ensureCredentialStoreUnlocked } from "@/utils/ensureCredentialStoreUnlocked";
import {
  hasFieldSecretsToSave,
  resolveFieldSecrets,
  withoutFieldSecretFields,
} from "@/utils/fieldSecrets";
import type { ConnectionTypeInfo } from "@/services/api";
import type { SettingsSchema } from "@/types/schema";
import { normalizeAgentTypeId } from "@/utils/agentSessionType";
import { newId } from "@/services/transport/ids";
import { applyImportedSshHost } from "@/services/sshConfigImport";
import { applyImportedSshHostToAgent, sshConfigHostSource } from "@/utils/remoteAgentFromSsh";
import { AgentSourceNote } from "./AgentSourceNote";
import {
  buildAgentConnectionCreate,
  buildAgentConnectionUpdate,
} from "@/services/agentConnectionPayloads";
import {
  SavedConnection,
  RemoteAgentDefinition,
  AgentSettings,
  DEFAULT_AGENT_SETTINGS,
  JumpHostConfig,
  SshEditorSettings,
  SshConfigImportConnection,
} from "@/types/connection";
import { SettingsNav, settingsTabId } from "@/components/Settings";
import {
  Button,
  Badge,
  Field,
  Input,
  Select,
  SelectItem,
  SelectGroup,
  SelectSeparator,
  SelectLabel,
  Toggle,
  UnsavedChangesDialog,
  InlineStatus,
  ModalFootStatus,
  toast,
  TOAST_AVOID_PROPS,
  TOAST_AVOID_FORM_PROPS,
} from "@/components/ui";
import { SettingsField } from "@/components/Settings/SettingsField";
import { EditorFavoriteField, type EditorFavoriteTarget } from "./EditorFavoriteField";
import { ConnectionSettingsForm, agentSchemaFrom } from "@/components/DynamicForm";
import type { FieldSlot, GroupSlot } from "@/components/DynamicForm";
import {
  buildDefaults,
  filterRuntimeOptions,
  filterCredentialFields,
} from "@/utils/schemaDefaults";
import { credentialStorageNeedsChoice } from "@/utils/credentialStorageChoice";
import { useAvailableRuntimes } from "@/hooks/useAvailableRuntimes";
import { useConnectionIdChanges } from "@/hooks/useFollowConnectionIdChanges";
import { useCarriedFormDraft, useFormDraftProvider } from "@/hooks/useFormDraftHandoff";
import { prepareDraftSecrets } from "@/utils/formDraftSecrets";
import {
  inferFolderFollow,
  remapJumpHostRefs,
  type FolderFollow,
} from "@/utils/connectionIdChanges";
import { shouldOfferGitBashSetup } from "@/utils/gitBashSetup";
import { GitBashSetupDialog } from "@/components/OpenConnections/GitBashSetupDialog";
import { ConnectionTerminalSettings } from "./ConnectionTerminalSettings";
import { ConnectionAppearanceSettings } from "./ConnectionAppearanceSettings";
import { AgentExternalFilesSettings } from "./AgentExternalFilesSettings";
import { connectionStillNeededFields, STILL_NEEDED_NAME_KEY } from "./stillNeeded";
import { StillNeededMessage } from "@/components/ui/StillNeededMessage";
import { saveUnlessRefused, useRefusedSave } from "@/components/ui/useRefusedSave";
import { deriveConnectionName } from "./derivedName";
import { DERIVED_NAME_HINT, useDerivedName } from "@/hooks/useDerivedName";
import { TestFailureActions } from "./TestFailureActions";
import {
  agentTestReachedText,
  classifyTestFailure,
  testFailureFieldLabel,
  testReachedText,
  type TestFailure,
} from "./testResultCopy";
import { JumpHostSection } from "./JumpHostSection";
import { withStoredSecretAlias } from "./legacyRouteSecrets";
import { useStoredFieldSecrets } from "./useStoredFieldSecrets";
import { useStoredConnectionSecrets } from "./useStoredConnectionSecrets";
import { useGeneratedKeyPassphrase } from "./useGeneratedKeyPassphrase";
import { ConnectionPortForwardingSection } from "./ConnectionPortForwardingSection";
import { ConnectionAutomationsLine } from "./ConnectionAutomationsLine";
import { SshConnectionImportDialog } from "./SshConnectionImportDialog";
import {
  proxyJumpChainErrors,
  proxyJumpFieldErrors,
  validateProxyJump,
} from "@/utils/validateProxyJump";
import { hopFieldTestId, isHopFieldKey, jumpHostStillNeededFields } from "./jumpHostFields";
import { sshJumpHostOptions } from "@/utils/jumpHost";
import {
  hasSshRoute,
  LEGACY_ROUTE_KEYS,
  legacyRouteSecretAliases,
  migrateLegacySshTunnel,
  routeConditionValues,
} from "@/utils/sshRoute";
import {
  agentSshTestConfig,
  remoteAgentConfigToRecord,
  sameAgentTransport,
  toRemoteAgentConfig,
} from "@/utils/remoteAgentConfig";
import { AgentSettingsForm } from "./AgentSettingsForm";
import { AgentDockerOffNote } from "./AgentDockerOffNote";
import { AgentTypeLockedNote } from "./AgentTypeLockedNote";
import { AgentRunOnField } from "./AgentRunOnField";
import {
  AGENT_DOCKER_TYPE_ID,
  agentFeatureEnabled,
  agentPickableTypes,
} from "@/utils/agentFeatures";
import { buildTypeDefaults } from "./connectionTypeDefaults";
import {
  droppedFieldLabels,
  dropNote,
  settingsAfterTypeChange,
  type TypeDraft,
  type TypeSide,
} from "./typeChange";
import {
  LOCAL_SHELL_KEY,
  detectedShellValues,
  labelLocalShellSchema,
  localShellDefault,
  localShellFormValues,
  localShellSavedValues,
  localShellTypedValue,
} from "./localShellSchema";
import {
  dockerShellTarget,
  localShellDetectedTarget,
  shellNotInstalledText,
} from "./shellDetectedTargets";
import { isShellKind } from "@/utils/shellLabels";
import {
  withTargetDefault,
  type DetectedTargetSource,
} from "@/components/DynamicForm/SchemaTargetField";
import { NamedCredentialPicker } from "./NamedCredentialPicker";
import { CREDENTIAL_REF_FIELD } from "@/utils/sharedCredentialMissing";
import { findLeafByTab } from "@/utils/panelTree";
import { useEditorKeyboard } from "@/hooks/useEditorKeyboard";
import { saveShortcutTooltip } from "@/hooks/useSaveShortcut";
import { useAutofocusSelect } from "@/hooks/useAutofocusSelect";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import {
  buildGatedTypeOptions,
  PREVIEW_BADGE_LABEL,
  previewTypeNote,
} from "@/utils/experimentalTypes";
import { connectionTabContentType } from "@/utils/connectionTabContentType";
import {
  agentGraphicalTabConfig,
  isAgentTunnelledGraphicalType,
  withAgentTunnelledTypes,
} from "@/utils/agentGraphicalTunnel";
import { resolveAgentGraphicalSettings } from "@/utils/agentGraphicalSecret";
import { holdTypedGraphicalSecret } from "@/utils/graphicalSecret";
import { holdGraphicalSecretUntilConnected } from "@/utils/graphicalSecretOnceConnected";
import { partitionConnectionTypes } from "@/utils/pluginConnectionTypes";
import { isWindows } from "@/utils/platform";
import { scrollIntoViewRespectingMotion } from "@/utils/reduceMotion";
import "./ConnectionEditor.css";
import { errorMessage } from "@/utils/errorMessage";
import { connectFailureTitle } from "@/utils/failureTitles";
import { requestRemoteAgentReveal } from "@/components/Sidebar/remoteAgentReveal";
import { whenAgentInView } from "@/store/agentsBridge";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { wslDetectedTarget } from "./wslDetectedTarget";
import { isCompactEditorWidth, isNarrowFooterWidth } from "./editorLayout";
type EditorCategory = "connection" | "terminal" | "appearance" | "agent";

/** Docker's Shell on the shared picker: suggestions, Auto marked default (#9582). */
const DOCKER_SHELL_TARGET = dockerShellTarget();

/** Under a local shell's variables: which value wins (#6995). */
const LOCAL_ENV_PRECEDENCE_NOTE = {
  key: "envVars",
  text: "Overrides a workspace variable of the same name.",
};

/**
 * A field-secret reason, worded for a connect ("Connect canceled — API Token is
 * required."), as the detail of the footer's "Test canceled" line (#9891).
 */
function testCanceledReason(reason: string): string {
  const prefix = "Connect canceled — ";
  if (!reason.startsWith(prefix)) return reason;
  const rest = reason.slice(prefix.length);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/**
 * Thrown from `handleSaveAndConnect` / `handleTest` when the user dismisses a
 * credential prompt (password or store-unlock). Both Buttons suppress their default
 * error toast (`errorToast={false}`), so this rejection lands the Button back at
 * idle — no false success flash. Test shows "Test canceled" in the footer
 * (#9891); Save and connect explains itself. See #1344.
 */
class PromptCanceledError extends Error {
  constructor() {
    super("Connect canceled by user");
    this.name = "PromptCanceledError";
  }
}

/**
 * A failure of Save and connect the handler has already told the user about, so
 * the click's catch-all does not say it twice (#6079).
 */
class AlreadyReportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AlreadyReportedError";
  }
}

/** The page of the editor a top-level field is on. */
const TOP_LEVEL_FIELD_PAGE: Record<string, { page: EditorCategory; label: string }> = {
  iconColor: { page: "appearance", label: "Appearance" },
  iconEmoji: { page: "appearance", label: "Appearance" },
  icon: { page: "appearance", label: "Appearance" },
  terminalOptions: { page: "terminal", label: "Terminal" },
  agentSettings: { page: "agent", label: "Agent" },
};

const EDITOR_CATEGORIES = [
  { id: "connection", label: "Connection" },
  { id: "terminal", label: "Terminal" },
  { id: "appearance", label: "Appearance" },
];

/** Agent transport mode: SSH connection params + agent runtime settings. */
const AGENT_TRANSPORT_CATEGORIES = [
  { id: "connection", label: "Connection" },
  { id: "agent", label: "Agent" },
];

/** Agent definition mode: connection settings + per-session terminal appearance. */
const AGENT_DEF_CATEGORIES = [
  { id: "connection", label: "Connection" },
  { id: "terminal", label: "Terminal" },
  { id: "appearance", label: "Appearance" },
];

const EDITOR_ICONS: Record<EditorCategory, LucideIcon> = {
  connection: PlugZap,
  terminal: MEANING_ICONS.terminal,
  appearance: Palette,
  agent: Settings,
};

/** Check whether any field in TerminalOptions has a non-undefined value. */
function hasTerminalOptions(opts: TerminalOptions): boolean {
  return Object.values(opts).some((v) => v !== undefined);
}

/** Find schema for a type ID in the connection types registry. */
/** The server kind each non-SSH route type names in its Jump host note. */
const ROUTE_TARGET_KINDS: Readonly<Record<string, string>> = {
  rdp: "RDP",
  vnc: "VNC",
  telnet: "telnet",
};

/**
 * The line the Jump host section adds for a type whose jump hosts forward to
 * its server (#6698, #9101, #9147): with jump hosts, Host and Port name the
 * server as the last jump host sees it.
 */
function routeTargetNote(typeId: string): string | undefined {
  const kind = ROUTE_TARGET_KINDS[typeId];
  if (!kind) return undefined;
  return `Host and Port are then the ${kind} server as seen from the last jump host: 127.0.0.1 means that jump host itself.`;
}

function findSchema(connectionTypes: ConnectionTypeInfo[], typeId: string) {
  return connectionTypes.find((ct) => ct.typeId === typeId);
}

/**
 * Sentinel for the "Default (connections.json)" storage-file option. Radix
 * Select reserves the empty string to clear the selection, so an explicit
 * non-empty value is required and mapped back to `null` (the default storage
 * file) at the call site.
 */
const DEFAULT_STORAGE_FILE = "__default__";

/**
 * Form fields hidden while a shared named credential supplies the secret
 * (#3557): the connection's own password and its "save" toggle.
 */
const SHARED_CREDENTIAL_HIDDEN_FIELDS = ["password", "savePassword"] as const;

/** The SSH schema group the route (Jump host, SSH tunnels) follows (#8890). */
const SSH_AUTH_GROUP_KEY = "authentication";

/** The SSH field "Forward SSH agent" sits just above, in Advanced (#8890). */
const SSH_X11_FORWARDING_KEY = "enableX11Forwarding";

/**
 * The field the shared-credential picker follows. With key auth it sits under
 * "Key path", so the key comes before where its passphrase comes from (#6561);
 * otherwise (or when the schema has no key path) right under the auth method.
 */
function credentialPickerAnchor(authMethod: unknown, schema: SettingsSchema): string {
  const hasKeyPath = schema.groups.some((g) => g.fields.some((f) => f.key === "keyPath"));
  return authMethod === "key" && hasKeyPath ? "keyPath" : "authMethod";
}

/**
 * What {@link ConnectionEditor}'s save step returns: the saved entry and the id
 * the backend stored it under (`null` when the persist failed).
 */
interface SavedEntry {
  entry: SavedConnection | RemoteAgentDefinition;
  persistedId: Promise<string | null>;
}

interface ConnectionEditorProps {
  tabId: string;
  meta: ConnectionEditorMeta;
  isVisible: boolean;
}

/**
 * Top-level connection metadata backed by react-hook-form + zod: the
 * fields the editor owns directly, separate from the schema-driven per-type
 * config (which lives on ConnectionSettingsForm / DynamicForm). `icon`,
 * `terminalOptions`, and `agentSettings` are rendered by dedicated
 * sub-components (Appearance / Terminal / Agent tabs) that receive the form
 * value and write back through the field's `onChange` (#3081).
 */
interface TopLevelFormValues {
  name: string;
  /** Short one-line description (#5757); `""` = none. Saved connections only. */
  description: string;
  sourceFile: string | null;
  persistent: boolean;
  /** Connection icon; `null` = no icon (mapped to `undefined` in payloads). */
  icon: string | null;
  /** Icon colour: palette name or `#rrggbb`; `null` = default (#5008). */
  iconColor: string | null;
  /** Single-emoji icon; `null` = none. Validated by the zod schema (#5008). */
  iconEmoji: string | null;
  terminalOptions: TerminalOptions;
  agentSettings: AgentSettings;
}

/**
 * A connection editor's unsaved values as "Move tabs" carries them to another
 * window (#4500): the type, the schema-driven settings and the top-level form.
 * Typed secrets are always empty here.
 */
interface ConnectionEditorDraft {
  selectedType: string;
  connSettings: Record<string, unknown>;
  topLevel: TopLevelFormValues;
}

/**
 * The selector of a field the editor can go to: a schema field by its key
 * (`field-host`), a jump-host hop field by its own test id
 * (`jump-host-host-0`, #8885), the shared-credential picker by
 * `credentialRef` (the password prompt's Edit connection, #9754). A key path
 * field is the key picker's input (`field-keyPath-key-path-input`, #10235).
 */
function fieldSelector(key: string): string {
  if (isHopFieldKey(key)) return `[data-testid="${key}"]`;
  if (key === CREDENTIAL_REF_FIELD) return `[data-testid="named-credential-select"]`;
  return `[data-testid="field-${key}"], [data-testid="field-${key}-key-path-input"]`;
}
/**
 * Its row in the sidebar shows the shared just-saved mark (#8029), keyed by the
 * id the backend stored it under; `null` is a failed persist.
 */
function markConnectionSaved(persistedId: string | null): void {
  if (persistedId) markRowSaved("connections", persistedId);
}

/**
 * A Recent entry saved as a connection (#10235) is marked promoted once the
 * connection is stored. Best-effort: the connection is saved either way, so a
 * failed mark only affects the entry's badge.
 */
function markHistoryPromotedOnceSaved(dedupKey: string | undefined, persistedId: string | null) {
  if (!dedupKey || !persistedId) return;
  fireAndForget(
    useAppStore.getState().markHistoryPromoted(dedupKey),
    `mark history entry ${dedupKey} promoted`
  );
}

export function ConnectionEditor({ tabId, meta, isVisible }: ConnectionEditorProps) {
  const { connections, folders } = useProjectedConnections();
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  // The jump-host section's inline hops use the SSH type's fields, whichever
  // type is edited (#9101), and a remote agent signs in with them (#10055).
  const sshTypeSchema = useMemo(
    () => findSchema(connectionTypes, "ssh")?.schema,
    [connectionTypes]
  );
  const agentSchema = agentSchemaFrom(sshTypeSchema);
  const rescanConnectionType = useAppStore((s) => s.rescanConnectionType);
  const addConnection = useAppStore((s) => s.addConnection);
  const updateConnection = useAppStore((s) => s.updateConnection);
  const saveConnectionToFile = useAppStore((s) => s.saveConnectionToFile);
  const closeTab = useAppStore((s) => s.closeTab);
  const addTab = useAppStore((s) => s.addTab);
  const requestPassword = useAppStore((s) => s.requestPassword);
  const rootPanel = useLayoutRenderTree();
  const { remoteAgents, agentDefinitions } = useProjectedAgents();
  const addRemoteAgent = useAppStore((s) => s.addRemoteAgent);
  const updateRemoteAgent = useAppStore((s) => s.updateRemoteAgent);
  const saveAgentDef = useAppStore((s) => s.saveAgentDef);
  const updateAgentDef = useAppStore((s) => s.updateAgentDef);
  const settings = useProjectedSettings();
  const credentialStoreStatus = useAppStore((s) => s.credentialStoreStatus);
  // No storage choice yet (#5187): turning "Save credentials" on asks first.
  const credentialStorageChoose = credentialStorageNeedsChoice(credentialStoreStatus);
  // A portable copy recommends Master password in the save help (#7200).
  const isPortableMode = useAppStore((s) => s.isPortableMode);
  // The save help says when the master password is asked again (#10128).
  const autoLockMinutes = useAutoLockMinutes();
  const setEditorDirty = useAppStore((s) => s.setEditorDirty);
  const renameTab = useAppStore((s) => s.renameTab);
  // The Agent page's Connect agent, as on the agent's row (#8518).
  const connectAgent = useConnectAgent();
  // Save and connect of the remote-agent editor connects the saved agent (#9358).
  const connectAgentDefinition = useConnectAgentDefinition();
  const retargetConnectionEditorFolder = useAppStore((s) => s.retargetConnectionEditorFolder);
  const retargetConnectionEditor = useAppStore((s) => s.retargetConnectionEditor);
  const openTunnelEditorTab = useAppStore((s) => s.openTunnelEditorTab);
  const pendingCloseRequest = useAppStore((s) => s.pendingCloseRequest);
  const setPendingCloseRequest = useAppStore((s) => s.setPendingCloseRequest);
  const experimental = useExperimentalFeatures();

  const editingConnectionId = meta.connectionId;
  const editingConnectionFolderId = meta.folderId;

  const existingConnection =
    editingConnectionId !== "new"
      ? connections.find((c) => c.id === editingConnectionId)
      : undefined;

  const existingAgent =
    editingConnectionId && editingConnectionId !== "new"
      ? remoteAgents.find((a) => a.id === editingConnectionId)
      : undefined;

  // Resolve agent definition when editing one
  const existingAgentDef = useMemo(() => {
    if (!meta.agentDefinitionId || meta.agentDefinitionId === "new" || !existingAgent)
      return undefined;
    const defs = agentDefinitions[existingAgent.id] ?? [];
    return defs.find((d) => d.id === meta.agentDefinitionId);
  }, [meta.agentDefinitionId, existingAgent, agentDefinitions]);

  /** Agent definition mode: editing/creating a session definition on a connected agent. */
  const isAgentDefinitionMode = !!meta.agentDefinitionId && !!existingAgent;
  /**
   * Whether the agent this definition is saved on stores a description
   * (`connectionDescription`, protocol 0.42.0, #5769). An older agent would
   * ignore the key and the text would silently vanish, so the field is hidden.
   */
  const agentStoresDescription =
    isAgentDefinitionMode && !!existingAgent?.capabilities?.connectionDescription;

  // In definition mode, use the agent's own type registry
  // plus this computer's VNC/RDP types, which run here and tunnel through the
  // agent's port forwarding (#3241).
  const agentConnectionTypes = useMemo(
    () =>
      withAgentTunnelledTypes(existingAgent?.capabilities?.connectionTypes ?? [], connectionTypes),
    [existingAgent?.capabilities?.connectionTypes, connectionTypes]
  );
  const effectiveRegistry = isAgentDefinitionMode ? agentConnectionTypes : connectionTypes;

  const defaultShell = useAppStore((s) => s.defaultShell);

  // Derive initial typeId and settings from existing connection or defaults
  const initialTypeAndSettings = useMemo(() => {
    // Agent definition: existing or new
    if (existingAgentDef) {
      const typeId = normalizeAgentTypeId(existingAgentDef.sessionType, agentConnectionTypes);
      const typeInfo = agentConnectionTypes.find((ct) => ct.typeId === typeId);
      return {
        typeId,
        settings: Object.keys(existingAgentDef.config).length
          ? existingAgentDef.config
          : typeInfo
            ? buildDefaults(typeInfo.schema)
            : {},
      };
    }
    if (isAgentDefinitionMode) {
      const firstType = agentConnectionTypes[0];
      if (firstType) {
        return { typeId: firstType.typeId, settings: buildDefaults(firstType.schema) };
      }
      return { typeId: "", settings: {} };
    }
    // Agent transport
    if (existingAgent && !meta.agentDefinitionId) {
      return {
        typeId: "remote",
        settings: remoteAgentConfigToRecord(existingAgent.config),
      };
    }
    // Local connection
    if (existingConnection) {
      const typeId = existingConnection.config.type;
      const settings = existingConnection.config.config;
      // An RDP/VNC connection saved with the old one-hop SSH tunnel opens with
      // it as a jump host in the shared section (#9101).
      return {
        typeId,
        settings:
          typeId !== "ssh" && hasSshRoute(typeId) ? migrateLegacySshTunnel(settings) : settings,
      };
    }
    // New remote agent opened via Remote Agents "+" button
    if (editingConnectionId === "new-remote-agent") {
      return { typeId: "remote", settings: buildDefaults(agentSchema) };
    }
    // New local connection defaults to local shell
    const localType = findSchema(connectionTypes, "local");
    const defaults = localType ? buildTypeDefaults(localType, settings) : { shell: defaultShell };
    return { typeId: "local", settings: defaults };
  }, [
    agentSchema,
    editingConnectionId,
    existingConnection,
    existingAgent,
    existingAgentDef,
    isAgentDefinitionMode,
    agentConnectionTypes,
    meta.agentDefinitionId,
    connectionTypes,
    settings,
    defaultShell,
  ]);

  // Top-level connection metadata migrated to react-hook-form + zod
  // (#3073, #3081): the fields the editor owns directly — connection name,
  // storage-file target, the agent-definition "persistent" flag, the icon, the
  // per-connection terminal options, and the remote-agent runtime settings. The
  // schema-driven per-type config below stays on ConnectionSettingsForm /
  // DynamicForm (already react-hook-form + zod), and the connection-type selector
  // stays on local state (see `selectedType` below). Same pattern as the
  // migrated CustomRuleEditor / TunnelEditor.
  const initialTopLevel = useMemo<TopLevelFormValues>(
    () => ({
      name:
        existingAgentDef?.name ??
        existingConnection?.name ??
        (isAgentDefinitionMode ? "" : (existingAgent?.name ?? "")),
      description:
        existingAgentDef?.description ??
        existingConnection?.description ??
        (isAgentDefinitionMode ? "" : (existingAgent?.description ?? "")),
      sourceFile: existingConnection?.sourceFile ?? null,
      persistent: existingAgentDef?.persistent ?? false,
      icon: existingAgentDef?.icon ?? existingConnection?.icon ?? null,
      iconColor: existingAgentDef?.iconColor ?? existingConnection?.iconColor ?? null,
      iconEmoji: existingAgentDef?.iconEmoji ?? existingConnection?.iconEmoji ?? null,
      terminalOptions:
        existingAgentDef?.terminalOptions ?? existingConnection?.terminalOptions ?? {},
      agentSettings: existingAgent?.agentSettings ?? DEFAULT_AGENT_SETTINGS,
    }),
    // Baseline captured once at mount (the editor remounts per tab), mirroring the
    // previous useState initializers; later store churn must not re-seed it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  // Unsaved values carried in from another window by "Move tabs" (#4500). They
  // seed the form, while the baseline below stays the saved record, so the
  // moved editor is dirty from its first render and nothing is saved for it.
  const carriedDraft = useCarriedFormDraft<ConnectionEditorDraft>(tabId, "connection-editor");
  const {
    control: topLevelControl,
    setValue: setTopLevelValue,
    reset: resetTopLevel,
  } = useForm<TopLevelFormValues>({
    defaultValues: carriedDraft
      ? { ...initialTopLevel, ...carriedDraft.topLevel }
      : initialTopLevel,
  });
  // Live top-level values. `useWatch` can lag the seeded defaults by a render, so
  // merge it over the initial values to keep a complete, immediately-correct view
  // for validation, the Save gate, dirty tracking, and the save payload.
  const watchedTopLevel = useWatch({ control: topLevelControl });
  // What the user typed into Name; while it is blank the connection is named
  // after its target (see `name` below, #6646).
  const typedName = watchedTopLevel.name ?? initialTopLevel.name;
  const description = watchedTopLevel.description ?? initialTopLevel.description;
  const sourceFile =
    watchedTopLevel.sourceFile !== undefined
      ? watchedTopLevel.sourceFile
      : initialTopLevel.sourceFile;
  const persistent = watchedTopLevel.persistent ?? initialTopLevel.persistent;
  // Sub-component-delegated fields: registered via `useController` so the
  // Terminal / Appearance / Agent tabs can read the form value and write back
  // through `onChange`, and the values survive those tabs unmounting on a
  // category switch (RHF keeps unregistered-on-unmount values by default).
  const { field: iconField } = useController({ name: "icon", control: topLevelControl });
  const { field: iconColorField } = useController({ name: "iconColor", control: topLevelControl });
  const { field: iconEmojiField } = useController({ name: "iconEmoji", control: topLevelControl });
  const { field: terminalOptionsField } = useController({
    name: "terminalOptions",
    control: topLevelControl,
  });
  const { field: agentSettingsField } = useController({
    name: "agentSettings",
    control: topLevelControl,
  });
  const icon: string | undefined = iconField.value ?? undefined;
  const iconColor: string | undefined = iconColorField.value ?? undefined;
  const iconEmoji: string | undefined = iconEmojiField.value ?? undefined;
  const terminalOptions: TerminalOptions = terminalOptionsField.value;
  const agentSettings: AgentSettings = agentSettingsField.value;

  const folderId = existingConnection?.folderId ?? editingConnectionFolderId ?? null;
  // `selectedType` intentionally stays on local state, NOT in the RHF form
  // (#3081): `handleTypeChange` atomically rebuilds the schema-driven
  // `connSettings` defaults alongside it, `connSettingsSchemaDefaultsRef` reads it
  // during the first render, and dozens of derived memos/effects key off it —
  // moving it would disturb the ConnectionSettingsForm/DynamicForm lifecycle for
  // no validation benefit (the type is picked from a closed list).
  // A new connection opened on a type and settings, e.g. the host a palette
  // search named (#6685) or a port a network tool found open (#6833). Like a
  // carried draft it seeds the form while the baseline stays the default, so
  // the editor is dirty: nothing is saved yet.
  // Captured once at mount (a lazy state initializer), like the baseline above.
  // A new agent definition takes one too, from the agent's own registry: the
  // agent menu's serial "Other…" opens on the Serial type with its port (#9469).
  const [prefilled] = useState(() => {
    const prefill = meta.prefill;
    const newAgentDefinition = isAgentDefinitionMode && meta.agentDefinitionId === "new";
    if (!prefill || carriedDraft) return null;
    // A new remote agent copied from a saved SSH connection (#9470).
    if (editingConnectionId === "new-remote-agent") {
      if (prefill.type !== "remote") return null;
      return { typeId: "remote", settings: { ...buildDefaults(agentSchema), ...prefill.config } };
    }
    if (editingConnectionId !== "new" && !newAgentDefinition) return null;
    const typeId = newAgentDefinition
      ? normalizeAgentTypeId(prefill.type, agentConnectionTypes)
      : prefill.type;
    const typeInfo = findSchema(effectiveRegistry, typeId);
    const defaults = !typeInfo
      ? {}
      : newAgentDefinition
        ? buildDefaults(typeInfo.schema)
        : buildTypeDefaults(typeInfo, settings);
    return { typeId, settings: { ...defaults, ...prefill.config } };
  });
  // The Recent entry this new connection is saved from, if any (#10235).
  const promotesHistoryEntry = prefilled ? meta.prefill?.promotes : undefined;
  const [selectedType, setSelectedType] = useState(
    carriedDraft?.selectedType ?? prefilled?.typeId ?? initialTypeAndSettings.typeId
  );
  const [connSettings, setConnSettings] = useState<Record<string, unknown>>(
    carriedDraft?.connSettings ?? prefilled?.settings ?? initialTypeAndSettings.settings
  );

  // Each type's draft for the editor's lifetime (#9446): switching back to a
  // type restores what was typed there. Held in memory only, never persisted.
  const [typeDrafts, setTypeDrafts] = useState<Record<string, TypeDraft>>({});
  // What the current type was entered with; unset for the type the editor opened on.
  const [typeEntry, setTypeEntry] = useState<Record<string, unknown> | undefined>(undefined);

  /** Agent transport mode: editing the SSH config to reach the agent itself. */
  const isAgentTransportMode =
    !isAgentDefinitionMode &&
    (!!existingAgent || (selectedType === "remote" && !existingConnection));
  /** Either agent mode (used for shared behavior like hiding Terminal/Appearance). */
  const isAnyAgentMode = isAgentTransportMode || isAgentDefinitionMode;
  // The local shell's Shell is the detected-target picker (#9582): a path
  // typed into it is saved as Custom... with its customShellPath.
  const localShellPicker = selectedType === "local" && !isAgentTransportMode;
  /** The detected shells while the picker shows; read when its values are saved. */
  const detectedShellsRef = useRef<readonly string[] | null>(null);
  /**
   * The Shell picker's source (local or Docker), read when the settings are
   * saved: an empty Shell is saved as the default it means (#9654).
   */
  const shellTargetRef = useRef<DetectedTargetSource | undefined>(undefined);
  /**
   * `settings` as saved: an empty Shell holds the default it means (#9654).
   * A local Custom... shell with no path shows an empty picker, so it is read
   * as the picker shows it first.
   */
  const shellSettingsToSave = (settings: Record<string, unknown>): Record<string, unknown> => {
    const detected = detectedShellsRef.current;
    const shown = detected
      ? localShellSavedValues(localShellFormValues(settings), settings, detected)
      : settings;
    return withTargetDefault(shown, shellTargetRef.current);
  };
  // Favorite (#7230): an existing connection is starred at once, a new one when
  // it is saved. A remote agent itself and a new agent definition have none.
  const [newFavorite, setNewFavorite] = useState(false);
  const favoriteTarget: EditorFavoriteTarget | null = isAgentDefinitionMode
    ? existingAgentDef && existingAgent
      ? { kind: "agent", agentId: existingAgent.id, definitionId: existingAgentDef.id }
      : null
    : isAgentTransportMode
      ? null
      : existingConnection
        ? {
            kind: "saved",
            connectionId: existingConnection.id,
            starred: existingConnection.favorite === true,
          }
        : { kind: "new", starred: newFavorite, onChange: setNewFavorite };
  /**
   * A VNC/RDP connection under an agent (#3241): it runs on this computer and
   * tunnels through the agent, so it has no agent-side persistence and no
   * agent-session test.
   */
  const isAgentTunnelledGraphical =
    isAgentDefinitionMode && isAgentTunnelledGraphicalType(selectedType);

  /**
   * Whether the shared "Jump host" section applies to the current edit: every
   * type that dials TCP through an SSH route (#9101).
   */
  const showJumpHostSection = hasSshRoute(selectedType) && !isAnyAgentMode;

  /** Whether the SSH-only route extras (port forwards) apply. */
  const showSshRouteExtras = selectedType === "ssh" && !isAnyAgentMode;

  /**
   * Whether the whole-connection `~/.ssh/config` import applies (#1722): an
   * SSH connection, or a remote agent's own SSH transport (#9470).
   */
  const showSshConfigImport = (selectedType === "ssh" && !isAnyAgentMode) || isAgentTransportMode;

  /**
   * Where a new remote agent's settings were copied from (#9470): a saved SSH
   * connection it was opened from, or the `~/.ssh/config` host it was filled
   * from. Said under its Name, with a warning when the source's route (jump
   * host, proxy) is not copied.
   */
  const [agentSource, setAgentSource] = useState<ConnectionEditorPrefillSource | null>(() =>
    prefilled && editingConnectionId === "new-remote-agent" ? (meta.prefill?.from ?? null) : null
  );

  /** Whether the SSH "Agent Forwarding" toggle applies (same gate as jump hosts). */
  const showAgentForwarding = selectedType === "ssh" && !isAnyAgentMode;

  /**
   * Whether the "Set up SSH agent" helper applies: agent auth on an SSH
   * connection or on a remote agent, whose sign-in uses this computer's
   * ssh-agent too (#9467). Not an agent-side connection: its agent is remote.
   */
  const showSshAgentSetup =
    (isAgentTransportMode || (selectedType === "ssh" && !isAnyAgentMode)) &&
    connSettings.authMethod === "agent";

  // The schema-driven form only tracks its own fields, so its onChange would drop
  // sibling keys the editor manages directly (`proxyJump` from JumpHostSection,
  // `forwardAgent` from the agent-forwarding toggle, and the inert rows of a
  // migrated old SSH tunnel, #9101). Re-merge them.
  const handleSchemaSettingsChange = useCallback((values: Record<string, unknown>) => {
    setConnSettings((prev) => {
      const detectedShells = detectedShellsRef.current;
      const merged: Record<string, unknown> = detectedShells
        ? localShellSavedValues(values, prev, detectedShells)
        : { ...values };
      if (prev.proxyJump !== undefined) merged.proxyJump = prev.proxyJump;
      for (const key of LEGACY_ROUTE_KEYS) {
        if (prev[key] !== undefined && merged[key] === undefined) merged[key] = prev[key];
      }
      if (prev.forwardAgent !== undefined) merged.forwardAgent = prev.forwardAgent;
      // Owned by the shared-credential picker, not the schema form (#3557).
      if (prev.credentialRef !== undefined) merged.credentialRef = prev.credentialRef;
      else delete merged.credentialRef;
      return merged;
    });
  }, []);

  /** Use a shared named credential (#3557); omit the key for the connection's own. */
  const handleCredentialRefChange = useCallback((credentialRef: string | undefined) => {
    setConnSettings((prev) => {
      if (credentialRef) return { ...prev, credentialRef };
      const { credentialRef: _omit, ...rest } = prev;
      return rest;
    });
  }, []);

  const handleJumpHostChange = useCallback((hops: JumpHostConfig[] | undefined) => {
    setConnSettings((prev) => {
      if (hops && hops.length > 0) return { ...prev, proxyJump: hops };
      const { proxyJump: _omit, ...rest } = prev;
      return rest;
    });
  }, []);

  /** Toggle SSH agent forwarding; omit the key when off so saved JSON stays stable. */
  const handleForwardAgentChange = useCallback((checked: boolean) => {
    setConnSettings((prev) => {
      if (checked) return { ...prev, forwardAgent: true };
      const { forwardAgent: _omit, ...rest } = prev;
      return rest;
    });
  }, []);

  /** Whole-connection import from `~/.ssh/config` (#1722). */
  const [importOpen, setImportOpen] = useState(false);
  // The settings form seeds itself once per type, so an import mounts it
  // afresh on the imported values; without it the fields kept the old ones.
  const [importCount, setImportCount] = useState(0);

  /**
   * Populate the editor from an imported `~/.ssh/config` host: name, target
   * host/user/port, auth (`IdentityFile` → key, else agent), any resolved
   * jump-host chain, and a proxy translated from `nc -X` (#7857). The user
   * reviews and edits before saving.
   */
  const handleImportConnection = useCallback(
    (conn: SshConfigImportConnection) => {
      if (conn.name) setTopLevelValue("name", conn.name);
      setImportCount((n) => n + 1);
      if (isAgentTransportMode) {
        // An agent has no route: copy the target and sign-in, say the rest.
        setConnSettings((prev) => applyImportedSshHostToAgent(prev, conn));
        setAgentSource(sshConfigHostSource(conn));
        return;
      }
      setConnSettings((prev) => applyImportedSshHost(prev, conn));
    },
    [setTopLevelValue, isAgentTransportMode]
  );

  /** SSH connections offered as saved-connection jump-host hops (#940), labelled
   * by folder path and excluding the connection being edited (no self-reference). */
  const jumpHostOptions = useMemo(
    () =>
      showJumpHostSection ? sshJumpHostOptions(connections, folders, editingConnectionId) : [],
    [showJumpHostSection, connections, folders, editingConnectionId]
  );

  /** What the schema's conditions and notices read from the Jump host section (#9101). */
  const routeValues = useMemo(
    () =>
      showJumpHostSection
        ? routeConditionValues(connSettings.proxyJump as JumpHostConfig[] | undefined, connections)
        : undefined,
    [showJumpHostSection, connSettings.proxyJump, connections]
  );

  /** Jump-host chain validation (errors block save; warnings are advisory). */
  const jumpHostValidation = useMemo(
    () =>
      showJumpHostSection
        ? validateProxyJump((connSettings.proxyJump as JumpHostConfig[] | undefined) ?? [], {
            connections,
            currentConnectionId: editingConnectionId,
          })
        : { issues: [], errors: [], warnings: [] },
    [showJumpHostSection, connSettings.proxyJump, connections, editingConnectionId]
  );
  // A hop field's problem is shown under that field; the rest under the
  // section (#8885).
  const jumpHostFieldErrors = useMemo(
    () => proxyJumpFieldErrors(jumpHostValidation.issues),
    [jumpHostValidation]
  );
  const jumpHostChainErrors = useMemo(
    () => proxyJumpChainErrors(jumpHostValidation.issues),
    [jumpHostValidation]
  );

  // Snapshot initial field values so we can compare against them to detect changes.
  // Using refs (not state) means the snapshot never triggers a re-render.
  // This approach is robust against React StrictMode's double-effect invocation: the
  // comparison is idempotent, so calling the effect twice with unchanged values still
  // yields isDirty=false.  It also enables "revert to original → clean" behaviour.
  //
  // connSettings normalization: the stored config may omit fields that have schema
  // defaults (e.g. shellIntegration).  The form writes them explicitly on the first
  // change, so a toggle-and-revert cycle would otherwise compare {} vs {field: true}.
  // We pre-merge schema defaults into both the baseline snapshot and each comparison
  // to make the check semantically correct ("same effective value" rather than "same
  // stored bytes").
  const connSettingsSchemaDefaultsRef = useRef<Record<string, unknown> | null>(null);
  if (connSettingsSchemaDefaultsRef.current === null) {
    const schema = isAgentTransportMode
      ? agentSchema
      : effectiveRegistry.find((ct) => ct.typeId === selectedType)?.schema;
    connSettingsSchemaDefaultsRef.current = schema ? buildDefaults(schema) : {};
  }
  const connSettingsSchemaDefaults = connSettingsSchemaDefaultsRef.current!;

  // The baseline is what the editor opened on, never a draft carried in from
  // another window (#4500), so a moved draft keeps comparing against the record.
  const initialName = useRef(initialTopLevel.name);
  const initialDescription = useRef(initialTopLevel.description);
  const initialSelectedType = useRef(initialTypeAndSettings.typeId);
  const initialConnSettings = useRef({
    ...connSettingsSchemaDefaults,
    ...initialTypeAndSettings.settings,
  });
  const initialTerminalOptions = useRef<TerminalOptions>(initialTopLevel.terminalOptions);
  const initialIcon = useRef<string | undefined>(initialTopLevel.icon ?? undefined);
  const initialIconColor = useRef<string | undefined>(initialTopLevel.iconColor ?? undefined);
  const initialIconEmoji = useRef<string | undefined>(initialTopLevel.iconEmoji ?? undefined);
  const initialPersistent = useRef(initialTopLevel.persistent);
  const initialAgentSettings = useRef<AgentSettings>(initialTopLevel.agentSettings);
  const initialSourceFile = useRef(initialTopLevel.sourceFile);

  // Another saved connection renamed or moved while this editor is open: re-point
  // the draft's saved-connection jump-host hops, or saving would write the old id
  // back over the backend's follow (#3603). The remap is not a user edit, so the
  // dirty baseline follows too — a clean editor stays clean, a dirty one dirty.
  //
  // A *new* connection's target folder (`meta.folderId`) was renamed, moved or
  // deleted (#3622): the event carries connection ids only, so infer where the
  // folder went from the connections under it (read here, before the tree
  // updates) and retarget once the tree confirms the old folder is gone.
  const folderFollowRef = useRef<FolderFollow | null>(null);
  useConnectionIdChanges((remap, changes) => {
    initialConnSettings.current = remapJumpHostRefs(initialConnSettings.current, remap);
    setConnSettings((prev) => remapJumpHostRefs(prev, remap));
    setTypeDrafts((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([typeId, draft]) => [
          typeId,
          {
            settings: remapJumpHostRefs(draft.settings, remap),
            entry: remapJumpHostRefs(draft.entry, remap),
          },
        ])
      )
    );
    if (!existingConnection && meta.folderId != null) {
      const follow = inferFolderFollow(
        meta.folderId,
        changes,
        connections.map((c) => c.id)
      );
      if (follow) folderFollowRef.current = follow;
    }
  });
  useEffect(() => {
    const follow = folderFollowRef.current;
    if (!follow || follow.from !== meta.folderId) return;
    if (folders.some((f) => f.id === follow.from)) return;
    if (follow.to !== null && !folders.some((f) => f.id === follow.to)) return;
    folderFollowRef.current = null;
    retargetConnectionEditorFolder(tabId, follow.to);
  }, [folders, meta.folderId, tabId, retargetConnectionEditorFolder]);

  // This editor's own connection renamed or moved (#3622): the tab's
  // `connectionEditorMeta.connectionId` follows the new id (see
  // `remapTabContentConnectionIds`), so `existingConnection` resolves to the
  // renamed record and saving updates it — the draft (and its dirty state) is
  // kept as is. A renamed connection's name and storage file are not user edits:
  // where the draft still holds the old value it takes the new one, and the dirty
  // baseline follows either way, so a clean editor stays clean and an edited
  // field keeps the user's value.
  const [baselineVersion, setBaselineVersion] = useState(0);
  // The last dirty verdict, for the "Move tabs" draft provider below (#4500).
  const isDirtyRef = useRef(false);
  const followedConnectionRef = useRef(existingConnection);
  useEffect(() => {
    if (!existingConnection) return;
    const prev = followedConnectionRef.current;
    followedConnectionRef.current = existingConnection;
    if (!prev || prev.id === existingConnection.id) return;
    let baselineChanged = false;
    if (existingConnection.name !== prev.name && initialName.current === prev.name) {
      if (typedName === prev.name) setTopLevelValue("name", existingConnection.name);
      initialName.current = existingConnection.name;
      baselineChanged = true;
      const tab = useAppStore.getState().tabContent[tabId];
      if (tab?.title === `Edit: ${prev.name}`) renameTab(tabId, `Edit: ${existingConnection.name}`);
    }
    const prevSource = prev.sourceFile ?? null;
    const nextSource = existingConnection.sourceFile ?? null;
    if (nextSource !== prevSource && initialSourceFile.current === prevSource) {
      if (sourceFile === prevSource) setTopLevelValue("sourceFile", nextSource);
      initialSourceFile.current = nextSource;
      baselineChanged = true;
    }
    if (baselineChanged) setBaselineVersion((v) => v + 1);
    // Runs on the resolved record changing only; the draft values are read as of then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existingConnection]);

  // A remote agent renamed while its editor is open (F2 on its row, #8468):
  // the tab keeps naming it, as a saved connection's does (#8517).
  const followedAgentNameRef = useRef(existingAgent?.name);
  useEffect(() => {
    const prevName = followedAgentNameRef.current;
    followedAgentNameRef.current = existingAgent?.name;
    if (isAgentDefinitionMode || !existingAgent || prevName === undefined) return;
    if (prevName === existingAgent.name) return;
    const tab = useAppStore.getState().tabContent[tabId];
    if (tab?.title === `Edit: ${prevName}`) renameTab(tabId, `Edit: ${existingAgent.name}`);
  }, [existingAgent, isAgentDefinitionMode, renameTab, tabId]);

  // A new agent connection opened before the agent reported its own session
  // types could only offer this computer's tunnelled VNC/RDP types, so it
  // defaulted to VNC and kept it once the agent's shells arrived (#6353). Until
  // the user picks a type or edits the form, follow the agent's own first type
  // as soon as it is known. It is the default, not an edit: the baseline follows.
  const typePickedRef = useRef(false);
  const agentOwnTypes = existingAgent?.capabilities?.connectionTypes;
  useEffect(() => {
    const first = agentOwnTypes?.[0];
    if (!isAgentDefinitionMode || existingAgentDef || carriedDraft || prefilled || !first) return;
    if (typePickedRef.current || agentOwnTypes.some((t) => t.typeId === selectedType)) return;
    const untouched =
      JSON.stringify({ ...connSettingsSchemaDefaultsRef.current, ...connSettings }) ===
      JSON.stringify(initialConnSettings.current);
    if (!untouched) return;
    const defaults = buildDefaults(first.schema);
    connSettingsSchemaDefaultsRef.current = defaults;
    initialSelectedType.current = first.typeId;
    initialConnSettings.current = defaults;
    setSelectedType(first.typeId);
    setConnSettings(defaults);
    setBaselineVersion((v) => v + 1);
    // Re-runs on every draft change too, but the guards above make it act only
    // once: after the switch the selected type is one of the agent's own.
  }, [
    agentOwnTypes,
    isAgentDefinitionMode,
    existingAgentDef,
    carriedDraft,
    prefilled,
    selectedType,
    connSettings,
  ]);

  // Which schema field secrets are stored for this saved connection — names
  // only — and the ones the user marked for removal on save (#4431).
  const storedSecrets = useStoredFieldSecrets({
    connectionId: existingConnection?.id,
    sourceFile: existingConnection?.sourceFile ?? null,
    storeMode: credentialStoreStatus?.mode,
    storeStatus: credentialStoreStatus?.status,
  });

  // A migrated old SSH tunnel's stored secrets show on its hop and Proxy rows.
  const legacyAliases = useMemo(
    () =>
      selectedType === "ssh" ? { hop: null, proxy: false } : legacyRouteSecretAliases(connSettings),
    [selectedType, connSettings]
  );
  const routeStoredHopSecrets = useMemo(
    () =>
      withStoredSecretAlias(
        storedSecrets.hops,
        storedSecrets.fields,
        legacyAliases.hop,
        "sshPassword"
      ),
    [storedSecrets.hops, storedSecrets.fields, legacyAliases.hop]
  );
  const routeStoredFieldSecrets = useMemo(
    () =>
      withStoredSecretAlias(
        storedSecrets.fields,
        storedSecrets.fields,
        legacyAliases.proxy ? "proxyPassword" : null,
        "sshProxyPassword"
      ),
    [storedSecrets.fields, legacyAliases.proxy]
  );

  // The connection's (or remote agent's) own saved password and key
  // passphrase, by name only (#6965): reading the value just to show "saved"
  // could raise an OS keychain prompt. Saved secrets are scoped by connection
  // file (#3591). A new agent-hosted definition owns none yet — not its agent's.
  const ownSecrets = useStoredConnectionSecrets({
    ownerId: isAgentDefinitionMode
      ? existingAgentDef?.id
      : (existingConnection?.id ?? existingAgent?.id),
    sourceFile: existingConnection?.sourceFile ?? null,
    storeMode: credentialStoreStatus?.mode,
    storeStatus: credentialStoreStatus?.status,
  });

  // The passphrase a key made with "Generate new key…" was given (#7075).
  const generatedKey = useGeneratedKeyPassphrase();

  useEffect(() => {
    const normalizedConnSettings = {
      ...(connSettingsSchemaDefaultsRef.current ?? {}),
      ...connSettings,
    };
    const isDirty =
      typedName !== initialName.current ||
      description !== initialDescription.current ||
      selectedType !== initialSelectedType.current ||
      JSON.stringify(normalizedConnSettings) !== JSON.stringify(initialConnSettings.current) ||
      JSON.stringify(terminalOptions) !== JSON.stringify(initialTerminalOptions.current) ||
      icon !== initialIcon.current ||
      iconColor !== initialIconColor.current ||
      iconEmoji !== initialIconEmoji.current ||
      persistent !== initialPersistent.current ||
      JSON.stringify(agentSettings) !== JSON.stringify(initialAgentSettings.current) ||
      sourceFile !== initialSourceFile.current ||
      storedSecrets.hasPendingClears ||
      ownSecrets.hasPendingClears;
    isDirtyRef.current = isDirty;
    setEditorDirty(tabId, isDirty);
  }, [
    typedName,
    description,
    selectedType,
    connSettings,
    terminalOptions,
    icon,
    iconColor,
    iconEmoji,
    persistent,
    agentSettings,
    sourceFile,
    storedSecrets.hasPendingClears,
    ownSecrets.hasPendingClears,
    baselineVersion,
    tabId,
    setEditorDirty,
  ]);

  // The names this one must not repeat (lower-cased, trimmed). Connections,
  // remote agents, and per-agent definitions occupy independent namespaces — a
  // connection named "Foo" must not collide with an agent named "Foo" — so only
  // the peers of the entity being edited count.
  const takenNames = useMemo(() => {
    const key = (n: string) => n.trim().toLowerCase();
    if (isAgentDefinitionMode) {
      const siblings = existingAgent ? (agentDefinitions[existingAgent.id] ?? []) : [];
      return new Set(siblings.filter((d) => d.id !== existingAgentDef?.id).map((d) => key(d.name)));
    }
    if (isAgentTransportMode) {
      return new Set(
        remoteAgents.filter((a) => a.id !== editingConnectionId).map((a) => key(a.name))
      );
    }
    return new Set(
      connections
        .filter((c) => c.id !== editingConnectionId && c.folderId === folderId)
        .map((c) => key(c.name))
    );
  }, [
    connections,
    remoteAgents,
    agentDefinitions,
    existingAgent,
    existingAgentDef,
    isAgentDefinitionMode,
    isAgentTransportMode,
    editingConnectionId,
    folderId,
  ]);

  // The name the target suggests while Name is blank (#6646): shown as the
  // field's placeholder and saved when the user types none, numbered when
  // taken. A name the user typed is never replaced.
  const suggestion = useMemo(() => {
    const typeLabel = isAgentTransportMode
      ? "Remote agent"
      : (findSchema(effectiveRegistry, selectedType)?.displayName ?? selectedType);
    return deriveConnectionName(selectedType, connSettings, typeLabel);
  }, [isAgentTransportMode, effectiveRegistry, selectedType, connSettings]);
  /** `name` is what the connection is saved under: the typed one, else the suggestion. */
  const { suggestedName, nameIsDerived, name } = useDerivedName(typedName, suggestion, takenNames);

  // Zod schema for the top-level metadata: a non-blank name that is
  // unique among the right peer set (`takenNames`). `sourceFile`, `persistent`,
  // `icon`, `terminalOptions`, and `agentSettings` ride along unvalidated (they
  // had no validation before; `z.custom` without a check accepts any value). A
  // blank name is the one issue the editor reveals lazily (see
  // `visibleNameError`); with a derived name (#6646) it only arises when no
  // suggestion exists.
  const BLANK_NAME_ISSUE = "Name is required.";
  const duplicateNameIssue = isAgentDefinitionMode
    ? "A definition with this name already exists on this agent."
    : isAgentTransportMode
      ? "A remote agent with this name already exists."
      : "A connection with this name already exists in this folder.";
  const topLevelSchema = useMemo(
    () =>
      z
        .object({
          name: z.string(),
          description: z.string(),
          sourceFile: z.string().nullable(),
          persistent: z.boolean(),
          icon: z.string().nullable(),
          // Optional fields accept `null` (= unset) — see #2467.
          iconColor: iconColorSchema,
          iconEmoji: iconEmojiSchema,
          terminalOptions: z.custom<TerminalOptions>(),
          agentSettings: z.custom<AgentSettings>(),
        })
        .superRefine((val, ctx) => {
          const trimmed = val.name.trim().toLowerCase();
          if (!trimmed) {
            ctx.addIssue({ code: "custom", path: ["name"], message: BLANK_NAME_ISSUE });
          } else if (takenNames.has(trimmed)) {
            ctx.addIssue({ code: "custom", path: ["name"], message: duplicateNameIssue });
          }
        }),
    [takenNames, duplicateNameIssue]
  );

  // Deterministic, synchronous validity from the shared hook, so
  // errors and the Save gate update on the same render as the edit and stay
  // testable without awaiting. The schema depends on state declared after the
  // form (the editing mode), so this uses the validity half of
  // useZodEditorForm rather than the whole scaffold.
  const topLevelValidity = useZodValidity(topLevelSchema, {
    name,
    description,
    sourceFile,
    persistent,
    icon: icon ?? null,
    iconColor: iconColor ?? null,
    iconEmoji: iconEmoji ?? null,
    terminalOptions,
    agentSettings,
  });
  const iconEmojiError = topLevelValidity.errors["iconEmoji"] ?? null;

  // Every name issue gates Save. The blank-name one is only shown inline once
  // the user has edited the Name field and left it, or tried to save (#5284,
  // #5909): before that a brand-new connection's empty name is not yet a
  // mistake. Focus alone does not count — Name is autofocused, so picking a
  // Type first must not flag it. A duplicate name is shown at once, as before.
  const nameError = topLevelValidity.errors["name"] ?? null;
  const nameEditedRef = useRef(false);
  const [nameTouched, setNameTouched] = useState(false);
  const [saveAttempted, setSaveAttempted] = useState(false);
  const visibleNameError =
    nameError === BLANK_NAME_ISSUE && !nameTouched && !saveAttempted ? null : nameError;

  // Client-side validity of the schema-driven connection form (reported upward
  // by ConnectionSettingsForm). Gates Save/Save and connect while a visible
  // required field is empty or a value is out of range, instead of deferring to
  // a connect-time backend error.
  const [schemaValid, setSchemaValid] = useState(true);
  const [schemaErrors, setSchemaErrors] = useState<Record<string, string>>({});
  // Whether the schema form has reported once, so `stillNeeded` is known (#9359).
  const [schemaValidityReported, setSchemaValidityReported] = useState(false);
  const handleFormValidityChange = useCallback((valid: boolean, errors: Record<string, string>) => {
    setSchemaValid(valid);
    setSchemaErrors(errors);
    setSchemaValidityReported(true);
  }, []);

  /** Whether the connection can be saved: named, unique, valid form + jump hosts. */
  const canSave = topLevelValidity.valid && schemaValid && jumpHostValidation.errors.length === 0;

  // What blocks a save, for the click handlers above its definition (#6079).
  const saveBlockerRef = useRef<{ message: string; page: EditorCategory } | null>(null);
  // Shown once a click was blocked, until nothing blocks any more: the same
  // answer as the automation and schedule editors (#8327).
  const refusedSave = useRefusedSave(canSave);
  const blockedShown = refusedSave.refused;
  const markSaveRefused = refusedSave.markRefused;
  // Why the last Save stopped on a declined unlock (#9891): it reads in the
  // footer's refused-save line, not in a toast. Cleared by the next save and
  // by any edit.
  const [saveStoppedReason, setSaveStoppedReason] = useState<string | null>(null);

  // Category navigation
  const [activeCategory, setActiveCategory] = useState<EditorCategory>("connection");
  // The editor body's width picks the layout (#8765): see editorLayout.ts.
  const [observeBody, bodyWidth] = useElementWidth<HTMLDivElement>();
  const isCompact = isCompactEditorWidth(bodyWidth);
  // The footer's own width decides whether its status line needs a row (#6702).
  const [observeActions, actionsWidth] = useElementWidth<HTMLDivElement>();
  const narrowFooter = isNarrowFooterWidth(actionsWidth);
  const containerRef = useRef<HTMLDivElement>(null);

  // Build the connection-type picker from the effective registry, split into
  // built-in and plugin-provided types (#2002). Built-ins gate experimental
  // (graphical remote-desktop) types behind `experimentalFeaturesEnabled`
  // (#1705); the currently-selected type is always kept so editing an existing
  // experimental connection never loses its selection. Plugin-provided types
  // (registered by active plugins via #1999) render below the built-ins under a
  // puzzle-badged "Plugins" separator, carrying the registry's already
  // disambiguated display names.
  const { builtinTypeOptions, pluginTypes } = useMemo(() => {
    // An agent's Docker type is left out while its Docker switch is off (#9472).
    const registry = isAgentDefinitionMode
      ? agentPickableTypes(agentConnectionTypes, existingAgent, selectedType)
      : connectionTypes;
    const { builtins, plugins } = partitionConnectionTypes(registry);
    return {
      builtinTypeOptions: buildGatedTypeOptions(builtins, experimental, selectedType),
      pluginTypes: plugins,
    };
  }, [
    isAgentDefinitionMode,
    agentConnectionTypes,
    existingAgent,
    connectionTypes,
    experimental,
    selectedType,
  ]);
  // Say why an agent's Docker type is missing from the list (#9472).
  const agentDockerOff =
    isAgentDefinitionMode &&
    !!existingAgent &&
    !agentFeatureEnabled(existingAgent, "docker") &&
    agentConnectionTypes.some((ct) => ct.typeId === AGENT_DOCKER_TYPE_ID);
  const selectedTypeIsPreview =
    builtinTypeOptions.find((opt) => opt.value === selectedType)?.preview === true;

  // Get the current schema from the effective registry
  const currentTypeInfo = useMemo(
    () => findSchema(effectiveRegistry, selectedType),
    [effectiveRegistry, selectedType]
  );

  /**
   * What keeps it from being saved, in words, and the page that has it (#6079): a
   * click on Save, Save and connect or Test then says so, even when that page does
   * not show.
   */
  const saveBlocker = useMemo((): { message: string; page: EditorCategory } | null => {
    if (canSave) return null;
    if (nameError) return { message: `Name: ${nameError}`, page: "connection" };
    const [fieldKey, fieldIssue] = Object.entries(schemaErrors)[0] ?? [];
    if (fieldKey) {
      const field = currentTypeInfo?.schema.groups
        .flatMap((g) => g.fields)
        .find((f) => f.key === fieldKey);
      return { message: `${field?.label ?? fieldKey}: ${fieldIssue}`, page: "connection" };
    }
    if (jumpHostValidation.errors.length > 0) {
      return { message: jumpHostValidation.errors[0], page: "connection" };
    }
    for (const [key, issue] of Object.entries(topLevelValidity.errors)) {
      const where = TOP_LEVEL_FIELD_PAGE[key];
      if (where) return { message: `${where.label}: ${issue}`, page: where.page };
    }
    return { message: "Check the marked fields.", page: "connection" };
  }, [
    canSave,
    nameError,
    schemaErrors,
    currentTypeInfo,
    jumpHostValidation,
    topLevelValidity.errors,
  ]);
  saveBlockerRef.current = saveBlocker;

  // Why Save and connect is dimmed, before any click (#6321).
  // Each named field links to itself (#7912).
  // A hop's fields come after the target's, each linked to its input (#8885).
  const stillNeeded = useMemo(
    () =>
      canSave
        ? []
        : [
            ...connectionStillNeededFields(
              nameError === BLANK_NAME_ISSUE,
              schemaErrors,
              currentTypeInfo?.schema,
              localShellPicker ? localShellFormValues(connSettings) : connSettings
            ),
            ...jumpHostStillNeededFields(
              jumpHostValidation.issues,
              (connSettings.proxyJump as Record<string, unknown>[] | undefined) ?? [],
              currentTypeInfo?.schema.groups.flatMap((g) => g.fields) ?? []
            ),
          ],
    [
      canSave,
      nameError,
      schemaErrors,
      currentTypeInfo,
      connSettings,
      jumpHostValidation,
      localShellPicker,
    ]
  );

  // Shared named credentials (#3557) serve saved connections and remote agents
  // on this machine — not agent-hosted definitions, which run on the agent.
  const sharedCredentialsSupported = !isAgentDefinitionMode;
  const credentialRef =
    typeof connSettings.credentialRef === "string" && connSettings.credentialRef
      ? connSettings.credentialRef
      : undefined;
  const usesSharedCredential = sharedCredentialsSupported && credentialRef !== undefined;

  // The saved record has "Save credentials" on: unticking it removes the
  // saved secrets on save (#6963), which the rows say in place (#6978).
  const savedWithSaveCredentials =
    !!existingConnection && initialConnSettings.current.savePassword === true;

  // In agent transport mode, only "connection" and "agent" are valid tabs
  useEffect(() => {
    if (isAgentTransportMode && activeCategory !== "connection" && activeCategory !== "agent") {
      setActiveCategory("connection");
    }
  }, [isAgentTransportMode, activeCategory]);

  const handleCategoryChange = useCallback((category: EditorCategory) => {
    setActiveCategory(category);
  }, []);

  /**
   * Direct the user to the first blocking validation error: flag the owning
   * category (all blocking validation — name, schema fields, jump hosts — lives
   * in the Connection tab), then scroll it into view and focus it. Called when
   * Save/Save and connect is attempted while the form is invalid.
   */
  const focusFirstInvalidField = useCallback(() => {
    setSaveAttempted(true);
    markSaveRefused();
    const page = saveBlockerRef.current?.page ?? "connection";
    setActiveCategory(page);
    // Defer until the Connection tab content is mounted/visible.
    requestAnimationFrame(() => {
      const root = containerRef.current;
      if (!root) return;
      let selector: string;
      if (nameError) {
        selector = '[data-testid="connection-editor-name-input"]';
      } else {
        // The first marked target field, else the first marked hop field (#8885).
        const firstHopIssue = jumpHostValidation.issues.find(
          (issue) => issue.hop !== undefined && issue.field
        );
        const firstKey =
          Object.keys(schemaErrors)[0] ??
          (firstHopIssue?.hop !== undefined && firstHopIssue.field
            ? hopFieldTestId(firstHopIssue.hop, firstHopIssue.field)
            : undefined);
        selector = firstKey ? fieldSelector(firstKey) : "";
      }
      const target = selector ? root.querySelector<HTMLElement>(selector) : null;
      if (target) {
        scrollIntoViewRespectingMotion(target, { block: "center" });
        target.focus();
      }
    });
  }, [nameError, schemaErrors, jumpHostValidation, markSaveRefused]);

  // Focus the field a failed connect's Edit connection action asked for
  // (#5183). The schema form may still be loading the saved settings, so poll
  // a few frames for the field; the request's nonce re-runs this for a repeat.
  // The first of the field and its alternates the form shows wins, and a
  // collapsed group holding it (Proxy) is opened first (#6589).
  const focusField = meta.focusRequest?.field;
  const focusAlternates = meta.focusRequest?.alternates?.join(",") ?? "";
  const focusNonce = meta.focusRequest?.nonce;
  // The pending frame of the last focus request, so a newer one replaces it.
  const focusFrameRef = useRef(0);
  const focusFirstShownField = useCallback((keys: readonly string[]) => {
    setActiveCategory("connection");
    cancelAnimationFrame(focusFrameRef.current);
    let frames = 0;
    let revealed = false;
    const tryFocus = () => {
      const root = containerRef.current;
      const target = keys
        .map((key) => root?.querySelector<HTMLElement>(fieldSelector(key)))
        .find((el): el is HTMLElement => el != null);
      if (target) {
        // Open a collapsed group once; its content shows on the next frame.
        if (!revealed && revealCollapsedGroup(target)) {
          revealed = true;
          focusFrameRef.current = requestAnimationFrame(tryFocus);
          return;
        }
        target.scrollIntoView?.({ block: "center" });
        target.focus();
        if (target instanceof HTMLInputElement && target.value) target.select();
        return;
      }
      if (++frames < 30) focusFrameRef.current = requestAnimationFrame(tryFocus);
    };
    focusFrameRef.current = requestAnimationFrame(tryFocus);
  }, []);
  useEffect(() => () => cancelAnimationFrame(focusFrameRef.current), []);
  useEffect(() => {
    if (!focusField) return;
    focusFirstShownField([focusField, ...(focusAlternates ? focusAlternates.split(",") : [])]);
  }, [focusField, focusAlternates, focusNonce, focusFirstShownField]);

  const typeSide = useCallback(
    (typeId: string): TypeSide => ({
      typeId,
      schema: typeId === "remote" ? agentSchema : findSchema(effectiveRegistry, typeId)?.schema,
    }),
    [effectiveRegistry, agentSchema]
  );

  const typeDefaults = useCallback(
    (typeId: string): Record<string, unknown> => {
      // "remote" is not in the registry; seed defaults from the agent schema so
      // required fields like authMethod are present from the start.
      if (typeId === "remote") return buildDefaults(agentSchema);
      // This host's default shell does not apply to an agent's shells.
      return buildTypeDefaults(
        findSchema(effectiveRegistry, typeId),
        isAgentDefinitionMode ? { ...settings, defaultShell: undefined } : settings
      );
    },
    [effectiveRegistry, settings, isAgentDefinitionMode, agentSchema]
  );

  const handleTypeChange = useCallback(
    (typeId: string) => {
      if (typeId === selectedType) return;
      typePickedRef.current = true;
      // The fields both types share carry over, and a type picked before
      // comes back as it was left (#9446).
      const next = settingsAfterTypeChange({
        from: typeSide(selectedType),
        fromSettings: connSettings,
        fromEntry: typeEntry,
        fromDefaults: typeDefaults(selectedType),
        to: typeSide(typeId),
        toDefaults: typeDefaults(typeId),
        toDraft: typeDrafts[typeId],
      });
      setTypeDrafts((prev) => ({
        ...prev,
        [selectedType]: { settings: connSettings, entry: typeEntry ?? connSettings },
      }));
      setTypeEntry(next);
      setSelectedType(typeId);
      // Another type's fields are a fresh form: hold their errors back until the
      // user edits them or tries to save again (#5909).
      setSaveAttempted(false);
      setConnSettings(next);
    },
    [selectedType, connSettings, typeEntry, typeDrafts, typeSide, typeDefaults]
  );

  // Editing a saved connection, say in one line which of its values the newly
  // picked type drops (#9446); nothing while it is back on its own type.
  const typeDropNote = useMemo(() => {
    if (!existingConnection || isAnyAgentMode) return null;
    const savedType = initialSelectedType.current;
    if (selectedType === savedType) return null;
    const saved = typeDrafts[savedType]?.settings ?? initialConnSettings.current;
    const labels = droppedFieldLabels(typeSide(savedType), saved, typeSide(selectedType));
    if (labels.length === 0) return null;
    return dropNote(labels, currentTypeInfo?.displayName ?? selectedType);
  }, [existingConnection, isAnyAgentMode, selectedType, typeDrafts, typeSide, currentTypeInfo]);

  const closeThisTab = useCallback(() => {
    const leaf = findLeafByTab(rootPanel, tabId);
    if (leaf) {
      closeTab(tabId, leaf.id);
    }
  }, [rootPanel, tabId, closeTab]);

  /**
   * Remove the saved password / passphrase the user cleared (#6965) before
   * the save persists anything; a locked store is unlocked first. Resolves
   * `false` (and says why) when the save must stop.
   */
  const applyOwnSecretClears = useCallback(async (): Promise<boolean> => {
    if (!ownSecrets.hasPendingClears) return true;
    if (!(await ensureCredentialStoreUnlocked({ authMethod: "", fieldSecrets: true }))) {
      setSaveStoppedReason(t("savedPasswords.editor.unlockToClearPassword"));
      return false;
    }
    try {
      await ownSecrets.applyPendingClears();
      return true;
    } catch (err) {
      frontendLog("connection_editor", `Failed to clear the saved password: ${errorMessage(err)}`);
      toast.failure({ title: "Couldn't remove the saved password", reason: err });
      return false;
    }
  }, [ownSecrets]);

  /**
   * Save agent definition to the remote agent. Returns true on success.
   * Rejections propagate so the calling async Button surfaces a recoverable
   * error toast instead of the save failing silently.
   */
  const saveAgentDefinition = useCallback(async (): Promise<boolean> => {
    if (!name.trim() || !existingAgent) return false;
    setSaveStoppedReason(null);
    if (!(await applyOwnSecretClears())) return false;
    const draft = {
      name: name.trim(),
      type: selectedType,
      config: dropBlankEnvRowsFromSettings(
        shellSettingsToSave(connSettings),
        currentTypeInfo?.schema
      ),
      persistent,
      terminalOptions: hasTerminalOptions(terminalOptions) ? terminalOptions : undefined,
      icon,
      iconColor,
      iconEmoji,
      // Only an agent that stores descriptions gets one (#5769); an older
      // agent would ignore the key, so its definitions never carry it.
      description: agentStoresDescription ? normalizeItemDescription(description) : undefined,
    };
    const savedId = existingAgentDef
      ? (await updateAgentDef(
          existingAgent.id,
          buildAgentConnectionUpdate(existingAgentDef.id, draft)
        )) && existingAgentDef.id
      : await saveAgentDef(
          existingAgent.id,
          buildAgentConnectionCreate(draft, meta.agentFolderId ?? null)
        );
    // Its row in the agent's tree shows the shared just-saved mark (#8029).
    if (savedId) markRowSaved("agentConnections", agentDefinitionRowKey(existingAgent.id, savedId));
    return true;
  }, [
    applyOwnSecretClears,
    name,
    selectedType,
    connSettings,
    currentTypeInfo?.schema,
    persistent,
    terminalOptions,
    icon,
    iconColor,
    iconEmoji,
    agentStoresDescription,
    description,
    existingAgent,
    existingAgentDef,
    meta.agentFolderId,
    saveAgentDef,
    updateAgentDef,
  ]);

  /**
   * Save the connection (or agent transport) and return the saved entry, with
   * the id the backend stores it under (`persistedId`, #5257): it is
   * recomputed from folder + name, so a new connection's optimistic `conn-<ulid>`
   * id and a renamed connection's old id are not it. Resolves `null` when the
   * persist failed (the store already toasted it).
   */
  const saveConnection = useCallback(async (): Promise<SavedEntry | null> => {
    if (!name.trim()) return null;
    if (nameError) return null;
    if (jumpHostValidation.errors.length > 0) return null;
    setSaveStoppedReason(null);
    if (!(await applyOwnSecretClears())) return null;

    // A generated key's passphrase is saved with "Save credentials" on (#7075),
    // for a remote agent too (#10069).
    if (!(await generatedKey.prepareSave(connSettings, setSaveStoppedReason))) return null;

    if (isAgentTransportMode) {
      const agentConfig = toRemoteAgentConfig(connSettings);
      // Unticking "Save credentials" removes the agent's saved secret on save
      // (#6977), which needs a usable store.
      const unticksSave =
        existingAgent?.config.savePassword === true &&
        agentConfig.savePassword === false &&
        !agentConfig.credentialRef;
      if (
        unticksSave &&
        !(await ensureCredentialStoreUnlocked({ authMethod: "", fieldSecrets: true }))
      ) {
        setSaveStoppedReason(t("savedPasswords.editor.unlockToRemovePassword"));
        return null;
      }
      if (existingAgent) {
        const updated: RemoteAgentDefinition = {
          ...existingAgent,
          name,
          description: normalizeItemDescription(description),
          config: agentConfig,
          agentSettings,
        };
        updateRemoteAgent(updated);
        requestRemoteAgentReveal(updated.id);
        await generatedKey.storeAfterSave(connSettings, updated, updated.id);
        return { entry: updated, persistedId: Promise.resolve(updated.id) };
      } else {
        const newAgent: RemoteAgentDefinition = {
          id: newId("agent"),
          name,
          description: normalizeItemDescription(description),
          config: agentConfig,
          agentSettings,
          isExpanded: false,
          connectionState: "disconnected",
        };
        addRemoteAgent(newAgent);
        requestRemoteAgentReveal(newAgent.id);
        await generatedKey.storeAfterSave(connSettings, newAgent, newAgent.id);
        return { entry: newAgent, persistedId: Promise.resolve(newAgent.id) };
      }
    }

    // A typed schema secret other than `password` is written to the credential
    // store on save (#4289), so a locked store is unlocked first (#4429).
    if (
      hasFieldSecretsToSave(currentTypeInfo?.schema, connSettings) &&
      !(await ensureCredentialStoreUnlocked({ authMethod: "", fieldSecrets: true }))
    ) {
      setSaveStoppedReason(t("savedPasswords.editor.unlockToKeepSecrets"));
      return null;
    }

    // Stored secrets the user cleared are removed before the connection is
    // persisted (#4431), from the file it is stored in now — a move then
    // carries only what is left. A locked store is unlocked first.
    if (storedSecrets.hasPendingClears) {
      if (!(await ensureCredentialStoreUnlocked({ authMethod: "", fieldSecrets: true }))) {
        setSaveStoppedReason(t("savedPasswords.editor.unlockToClearSecrets"));
        return null;
      }
      try {
        await storedSecrets.applyPendingClears();
      } catch (err) {
        frontendLog("connection_editor", `Failed to clear stored secrets: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't remove the cleared secrets`, reason: err });
        return null;
      }
    }

    // An "Add" left blank in an environment variable list is not stored (#6995).
    const connectionConfig: ConnectionConfig = {
      type: selectedType,
      config: dropBlankEnvRowsFromSettings(
        shellSettingsToSave(connSettings),
        currentTypeInfo?.schema
      ),
    };
    const opts = hasTerminalOptions(terminalOptions) ? terminalOptions : undefined;

    if (existingConnection) {
      const saved: SavedConnection = {
        ...existingConnection,
        name,
        description: normalizeItemDescription(description),
        config: connectionConfig,
        folderId,
        terminalOptions: opts,
        icon,
        iconColor,
        iconEmoji,
        sourceFile,
      };
      // A changed storage file is saved and moved by one backend command, so the
      // connection lands in the target exactly once, with the edit (#3590).
      const originalSource = existingConnection.sourceFile ?? null;
      if (originalSource !== sourceFile) {
        const moved = await saveConnectionToFile(saved, originalSource);
        if (moved) void confirmOnceSaved(Promise.resolve(moved.id), moved.config);
        if (moved) announceSessionsOnOldSettings(existingConnection, moved);
        if (moved) await generatedKey.storeAfterSave(connSettings, moved, moved.id);
        if (moved) markConnectionSaved(moved.id);
        return moved ? { entry: moved, persistedId: Promise.resolve(moved.id) } : null;
      }

      const persistedId = updateConnection(saved);
      // What it runs is the user's own now (#6065).
      void confirmOnceSaved(persistedId, saved.config);
      // Its open sessions keep the old settings until they reconnect (#6163).
      const before = existingConnection;
      void Promise.resolve(persistedId).then((id) => {
        if (id !== null) announceSessionsOnOldSettings(before, saved);
      });
      await generatedKey.storeAfterSave(connSettings, saved, await persistedId);
      markConnectionSaved(await persistedId);
      return { entry: saved, persistedId };
    } else {
      const saved: SavedConnection = {
        id: newId("conn"),
        name,
        description: normalizeItemDescription(description),
        ...(newFavorite ? { favorite: true } : {}),
        config: connectionConfig,
        folderId,
        terminalOptions: opts,
        icon,
        iconColor,
        iconEmoji,
        sourceFile,
      };
      const persistedId = addConnection(saved);
      void confirmOnceSaved(persistedId, saved.config);
      await generatedKey.storeAfterSave(connSettings, saved, await persistedId);
      markConnectionSaved(await persistedId);
      markHistoryPromotedOnceSaved(promotesHistoryEntry, await persistedId);
      return { entry: saved, persistedId };
    }
  }, [
    promotesHistoryEntry,
    generatedKey,
    applyOwnSecretClears,
    currentTypeInfo?.schema,
    storedSecrets,
    name,
    nameError,
    jumpHostValidation,
    connSettings,
    selectedType,
    agentSettings,
    terminalOptions,
    icon,
    iconColor,
    iconEmoji,
    description,
    sourceFile,
    existingConnection,
    existingAgent,
    isAgentTransportMode,
    folderId,
    newFavorite,
    addConnection,
    updateConnection,
    saveConnectionToFile,
    addRemoteAgent,
    updateRemoteAgent,
  ]);

  const handleSetupSshAgent = useCallback(
    () => fireAndForget(openSshAgentSetupTab(addTab), "open the SSH agent setup tab"),
    [addTab]
  );

  /**
   * Save without closing. Returns true on success. On failure the underlying
   * save rejects, which propagates to the calling async Button so it surfaces a
   * recoverable error toast (rather than the save failing silently).
   *
   * Success feedback: regular connections get their success/error toast from the
   * store's async persist (`addConnection`/`updateConnection`), which is the
   * accurate source of truth — so we only toast here for the paths the store
   * leaves silent: agent definitions and remote-agent transport saves.
   */
  const handleSaveOnly = useCallback(async (): Promise<boolean> => {
    if (!canSave) {
      focusFirstInvalidField();
      return false;
    }
    // The editor closes and the saved row shows in the sidebar (#5859).
    if (isAgentDefinitionMode) return saveAgentDefinition();
    return (await saveConnection()) !== null;
  }, [canSave, focusFirstInvalidField, isAgentDefinitionMode, saveAgentDefinition, saveConnection]);

  const handleSave = useCallback(async () => {
    if (await handleSaveOnly()) {
      closeThisTab();
    }
  }, [handleSaveOnly, closeThisTab]);

  // The bulk close dialogs save this editor as its own "Save and close" does
  // (#9148). A form that cannot save yet says so instead of leaving the dialog.
  useEditorSave(tabId, async () => {
    if (!canSave) return { saved: false, reason: SAVE_NEEDS_FIELDS };
    return (await handleSaveOnly()) ? { saved: true } : { saved: false, reason: SAVE_FAILED };
  });

  /**
   * "Save and add tunnel" in a new SSH connection's tunnels section (#8888):
   * the normal save, but the editor stays open as the saved connection's own
   * editor (titled "Edit: <name>", clean), and the tunnel editor opens with
   * this connection chosen — what the saved section's New tunnel does.
   */
  const handleSaveAndAddTunnel = useCallback(async () => {
    if (!canSave) {
      focusFirstInvalidField();
      return;
    }
    const result = await saveConnection();
    if (!result) return;
    const id = await result.persistedId;
    if (id === null) return;
    const savedName = result.entry.name;
    // What the form shows now is what was saved: the new baseline, so it is clean.
    if (typedName !== savedName) setTopLevelValue("name", savedName);
    initialName.current = savedName;
    initialDescription.current = description;
    initialSelectedType.current = selectedType;
    initialConnSettings.current = { ...connSettingsSchemaDefaults, ...connSettings };
    initialTerminalOptions.current = terminalOptions;
    initialIcon.current = icon;
    initialIconColor.current = iconColor;
    initialIconEmoji.current = iconEmoji;
    initialPersistent.current = persistent;
    initialAgentSettings.current = agentSettings;
    initialSourceFile.current = sourceFile;
    setBaselineVersion((v) => v + 1);
    retargetConnectionEditor(tabId, id, savedName);
    openTunnelEditorTab(null, { sshConnectionId: id });
  }, [
    canSave,
    focusFirstInvalidField,
    saveConnection,
    typedName,
    setTopLevelValue,
    description,
    selectedType,
    connSettingsSchemaDefaults,
    connSettings,
    terminalOptions,
    icon,
    iconColor,
    iconEmoji,
    persistent,
    agentSettings,
    sourceFile,
    retargetConnectionEditor,
    tabId,
    openTunnelEditorTab,
  ]);

  const handleDialogCancel = useCallback(() => {
    setPendingCloseRequest(null);
  }, [setPendingCloseRequest]);

  const handleDialogJustClose = useCallback(() => {
    setPendingCloseRequest(null);
    closeThisTab();
  }, [setPendingCloseRequest, closeThisTab]);

  const handleDialogSaveAndClose = useCallback(async () => {
    // Nothing can be saved yet (#8886): leave the dialog and go to the problem,
    // since the field and the refused-save line are hidden behind the scrim.
    if (!canSave) {
      setPendingCloseRequest(null);
      focusFirstInvalidField();
      return;
    }
    if (await handleSaveOnly()) {
      setPendingCloseRequest(null);
      closeThisTab();
    }
  }, [canSave, focusFirstInvalidField, handleSaveOnly, setPendingCloseRequest, closeThisTab]);

  const saveAndConnect = useCallback(async () => {
    if (!canSave) {
      focusFirstInvalidField();
      return;
    }
    if (isAgentDefinitionMode && existingAgent) {
      try {
        if (!(await saveAgentDefinition())) return;
      } catch (err) {
        // Save and connect suppresses the Button's default error toast so it can
        // choose the right severity; surface the save failure explicitly here.
        toast.failure({ title: "Couldn't save agent connection", reason: err });
        throw new AlreadyReportedError(errorMessage(err));
      }
      if (isAgentTunnelledGraphicalType(selectedType)) {
        // VNC/RDP under an agent runs here and tunnels through the agent (#3241).
        // A password not typed into the form comes from this computer's
        // credential store or a prompt — never from the agent host (#3803).
        const resolved = await resolveAgentGraphicalSettings({
          agentId: existingAgent.id,
          definitionId: existingAgentDef?.id ?? null,
          settings: connSettings,
          requestPassword,
          // The connection's name titles the prompt (#4475).
          label: name.trim(),
          transport: currentTypeInfo?.displayName,
        });
        if (resolved.status === "canceled") {
          toastConnectCanceledNotice(name.trim(), "Connect canceled — your changes were saved.");
          throw new PromptCanceledError();
        }
        const tabId = addTab(
          name.trim(),
          selectedType,
          agentGraphicalTabConfig(existingAgent.id, selectedType, resolved.settings),
          { contentType: "remote-desktop" }
        );
        // A typed password is saved only once the tab connects (#5197).
        holdTypedGraphicalSecret(tabId, resolved);
        closeThisTab();
        return;
      }
      addTab(
        name.trim(),
        "remote-session",
        {
          type: "remote-session",
          config: {
            agentId: existingAgent.id,
            sessionType: selectedType,
            ...shellSettingsToSave(connSettings),
            persistent,
            title: name.trim(),
            // Link the session to the saved definition, as the sidebar's
            // connect does, so reattach finds it (#5257). A new definition's
            // id is not known here yet.
            ...(existingAgentDef ? { definitionId: existingAgentDef.id } : {}),
          },
        },
        { terminalOptions }
      );
      closeThisTab();
      return;
    }

    const result = await saveConnection();
    if (!result) return;
    if ("connectionState" in result.entry) {
      // A remote agent (#9358): saved and revealed in the sidebar, it connects
      // the way the row's Connect does, prompts and failure toast included. A
      // host without the agent says so, and its row offers Set up agent.
      const saved = result.entry;
      closeThisTab();
      // The connect reads the agent from the store, so wait for the save there.
      const agent = await whenAgentInView(
        (a) => a.id === saved.id && sameAgentTransport(a.config, saved.config)
      );
      if (!agent) {
        frontendLog("connection_editor", `Saved agent ${saved.id} did not appear to connect`);
        // toast-policy: explains-outcome — the agent was saved but not connected
        toast.info(`${saved.name} was saved. Connect it from its row in the sidebar.`);
        return;
      }
      // A key generated here connects with its passphrase, unasked (#10069).
      if (agent.connectionState === "disconnected") {
        await connectAgentDefinition(agent, {
          knownKeyPassphrase: generatedKey.knownPassphrase(connSettings),
        });
      }
      return;
    }
    const saved = result.entry;
    // Bind the tab to the saved connection the way a sidebar connect does
    // (#5257, #5258): schedules find their targets and a transfer's resume
    // finds its connection by this id. It is the *persisted* id, so wait for the
    // save to land; a failed save connects without one, like an unsaved tab.
    const connectionId = (await result.persistedId) ?? undefined;

    let config: ConnectionConfig = saved.config;
    const savedSourceFile = "sourceFile" in saved ? (saved.sourceFile ?? null) : null;

    // Schema secrets other than `password` live in the credential store
    // (#4289): take the stored ones, prompt for missing ones (#4429).
    const fieldSecrets = await resolveFieldSecrets({
      schema: currentTypeInfo?.schema,
      settings: connSettings,
      connectionId: connectionId ?? saved.id,
      sourceFile: savedSourceFile,
      requestPassword,
      // The connection's name titles each prompt (#4475).
      label: saved.name,
    });
    if (fieldSecrets.status !== "resolved") {
      toastConnectCanceledNotice(saved.name, `${fieldSecrets.reason} Your changes were saved.`);
      throw new PromptCanceledError();
    }
    config = { ...config, config: fieldSecrets.settings };

    // Resolve a password / key passphrase the form does not carry: stored
    // credential first (behind the unlock gate, #1144), else prompt (#879/#885).
    // Shared with Test via resolveConnectSecret (#3284).
    const secret = await resolveConnectSecret({
      schema: isAgentTransportMode
        ? agentSchema
        : withoutFieldSecretFields(currentTypeInfo?.schema),
      settings: fieldSecrets.settings,
      connectionId: connectionId ?? saved.id,
      sourceFile: savedSourceFile,
      requestPassword,
      label: saved.name,
      // Titled after the real transport (#5617); agent mode is SSH.
      transport: isAgentTransportMode ? "SSH" : currentTypeInfo?.displayName,
      // A key generated here connects with its passphrase, unasked (#7075).
      knownKeyPassphrase: generatedKey.knownPassphrase(fieldSecrets.settings),
    });
    if (secret.status === "canceled") {
      // The connection was saved; only the connect step was aborted. Surface a
      // recoverable state (rather than silently resolving, which would flash a
      // false success on the Button) and stop here — see #1344.
      toastConnectCanceledNotice(saved.name, "Connect canceled — your changes were saved.");
      throw new PromptCanceledError();
    }
    // A secret typed into the connect prompt with its Save box checked (#874,
    // #879) is written only once the tab's session is established (#5156), so
    // a typo is never saved. It is stored under the persisted id, in the file
    // the connection lives in (#3591); a failed save stores nothing.
    let typedSecret: (() => Promise<void>) | null = null;
    if (secret.status === "resolved") {
      if (secret.source === "prompt" && secret.shouldSave && connectionId) {
        const { credentialType, secret: value } = secret;
        // A write the store refuses shows an error toast with the reason (#6964).
        typedSecret = toastingSaveFailure(
          { kind: credentialType, name: saved.name },
          () => storeCredential(connectionId, credentialType, value, savedSourceFile),
          "connection_editor"
        );
      }
      config = {
        ...config,
        config: { ...config.config, [secret.passwordKey]: secret.secret },
      };
    }

    // Open the same tab the sidebar would: a graphical type (VNC/RDP) gets its
    // canvas, a terminal-less type (FTP) its browser — not a terminal (#4017).
    const contentType = connectionTabContentType(
      useAppStore.getState().connectionTypes,
      saved.config.type
    );
    const tabId = addTab(saved.name, saved.config.type, config, {
      connectionId,
      terminalOptions: saved.terminalOptions,
      contentType,
    });
    if (typedSecret) {
      // A remote-desktop tab never reports a terminal session lifecycle: its
      // own connect success is the signal (#5197). Waiting on the terminal one
      // dropped a typed VNC/RDP password unsaved (#6566).
      const held =
        contentType === "remote-desktop"
          ? holdGraphicalSecretUntilConnected(tabId, typedSecret)
          : persistSecretOnceConnected(tabId, typedSecret);
      void held.then((outcome) => {
        if (outcome === "discarded") {
          frontendLog("connection_editor", `Connect of ${tabId} did not succeed: not saved`);
        }
      });
    }
    closeThisTab();
  }, [
    agentSchema,
    isAgentDefinitionMode,
    isAgentTransportMode,
    existingAgent,
    existingAgentDef,
    saveAgentDefinition,
    saveConnection,
    requestPassword,
    addTab,
    closeThisTab,
    currentTypeInfo,
    connSettings,
    name,
    selectedType,
    persistent,
    terminalOptions,
    canSave,
    focusFirstInvalidField,
    generatedKey,
    connectAgentDefinition,
  ]);

  // The Button shows no error of its own (`errorToast={false}`): a failure the
  // handler did not report is said here, so a click never ends in nothing (#6079).
  const handleSaveAndConnect = useCallback(async () => {
    try {
      await saveAndConnect();
    } catch (err) {
      if (!(err instanceof PromptCanceledError) && !(err instanceof AlreadyReportedError)) {
        frontendLog("connection_editor", `Save and connect failed: ${errorMessage(err)}`);
        toast.failure({
          title: connectFailureTitle(name),
          reason: err,
        });
      }
      throw err;
    }
  }, [saveAndConnect, name]);

  // ── Test Connection ──────────────────────────────────────────────
  // Validate the current form's connection without saving it or opening a tab:
  // establish it, confirm reachability + credentials, then tear it down. The
  // in-flight `connectId` (null when idle) both drives the Cancel affordance and
  // lets a hung test be aborted via `cancelConnecting` (#952) — no un-cancellable
  // hang. `testCanceledRef` distinguishes a user-initiated cancel (info toast)
  // from a genuine failure (error toast) in the shared catch.
  const [testConnectId, setTestConnectId] = useState<string | null>(null);
  const testCanceledRef = useRef(false);
  // An untrusted RDP certificate the running test asks the user to review
  // (#4510). Only the user's explicit verdict in the dialog answers it; the
  // backend treats closing it, a cancel, or its timeout as a reject.
  const [testCertPrompt, setTestCertPrompt] = useState<RemoteDesktopCertPromptPayload | null>(null);
  // How the last finished test ended, exposed on the Test button as
  // `data-test-outcome` (#5175): the toasts carry no stable hook, so this is
  // what the system harness reads. Cleared while a new test runs.
  const [testOutcome, setTestOutcome] = useState<"success" | "failed" | "canceled" | null>(null);
  // What the last successful test reached, for the footer's result line
  // (#6645): the target ("Signed in as ops on db:22"), not the connection's name.
  const [testReached, setTestReached] = useState("");
  // How the last failed test failed, shown in the same place (#6645).
  const [testFailure, setTestFailure] = useState<TestFailure | null>(null);
  // The type + settings the last test ran with (#5879). The result line only
  // ever describes the settings in the form: once they differ, it clears.
  const testedConfigRef = useRef<string | null>(null);
  const formConfigKey = useMemo(
    () => JSON.stringify([selectedType, connSettings]),
    [selectedType, connSettings]
  );
  useEffect(() => {
    if (testOutcome !== null && formConfigKey !== testedConfigRef.current) {
      setTestOutcome(null);
    }
  }, [testOutcome, formConfigKey]);
  // Why a test ended canceled before it ran, e.g. a dismissed prompt (#9891).
  const [testCanceledDetail, setTestCanceledDetail] = useState<string | undefined>(undefined);
  // A save stopped on a declined unlock: an edit makes that reason history.
  useEffect(() => {
    setSaveStoppedReason(null);
  }, [formConfigKey]);

  /**
   * A prompt dismissed during Test ends it as canceled (#9891): the footer
   * says "Test canceled" with `detail`, like Cancel test does, and no toast.
   * Returns the error the caller throws.
   */
  const cancelTestBeforeProbe = useCallback(
    (detail: string): PromptCanceledError => {
      testedConfigRef.current = formConfigKey;
      setTestFailure(null);
      setTestCanceledDetail(detail);
      setTestOutcome("canceled");
      return new PromptCanceledError();
    },
    [formConfigKey]
  );

  const handleTest = useCallback(async () => {
    if (!canSave) {
      focusFirstInvalidField();
      return;
    }
    setTestOutcome(null);
    setTestCanceledDetail(undefined);
    // Build the connect config from the live form WITHOUT persisting it — the
    // same routing Save and connect uses (agent-definition → remote-session; a
    // direct connection → its type + config), minus any save.
    let config: ConnectionConfig =
      isAgentDefinitionMode && existingAgent
        ? {
            type: "remote-session",
            config: { agentId: existingAgent.id, sessionType: selectedType, ...connSettings },
          }
        : { type: selectedType, config: connSettings };

    // Resolve a stored credential / key passphrase the form does not carry,
    // exactly as Save and connect does — but in a non-persisting mode (#3284):
    // nothing is saved, a prompt-entered secret is never stored (the prompt
    // shows no Save box, #3316), and the secret goes only into this in-memory
    // probe config — never into form state, so it is neither dirty-tracked nor
    // persisted on a later Save. Agent-definition sessions resolve credentials
    // agent-side, as Save and connect does. An unsaved (create-flow) connection
    // has no persisted id to key the vault, so no stored credential can exist
    // (names are unique per folder) and the user is prompted directly.
    if (!isAgentDefinitionMode) {
      // The form's name titles each prompt, so a queued prompt says which
      // connection it is for (#4475).
      const testLabel = name.trim();
      // The saved connection's stored schema secrets other than `password`
      // (#4289) — Test uses them and prompts for missing ones, saving nothing
      // (#4429).
      const fieldSecrets = await resolveFieldSecrets({
        schema: isAgentTransportMode ? undefined : currentTypeInfo?.schema,
        settings: connSettings,
        connectionId: existingConnection?.id ?? null,
        sourceFile: existingConnection?.sourceFile ?? null,
        requestPassword,
        allowSave: false,
        label: testLabel,
      });
      if (fieldSecrets.status !== "resolved") {
        throw cancelTestBeforeProbe(testCanceledReason(fieldSecrets.reason));
      }
      config = { ...config, config: fieldSecrets.settings };
      const secret = await resolveConnectSecret({
        schema: isAgentTransportMode
          ? agentSchema
          : withoutFieldSecretFields(currentTypeInfo?.schema),
        settings: fieldSecrets.settings,
        connectionId: existingConnection?.id ?? existingAgent?.id ?? null,
        sourceFile: existingConnection?.sourceFile ?? null,
        requestPassword,
        // Test never persists the secret, so the prompt offers no Save box (#3316).
        allowSave: false,
        label: testLabel,
        // Titled after the real transport (#5617); agent mode is SSH.
        transport: isAgentTransportMode ? "SSH" : currentTypeInfo?.displayName,
        knownKeyPassphrase: generatedKey.knownPassphrase(fieldSecrets.settings),
      });
      if (secret.status === "canceled") {
        // Cancel cleanly: no probe ran, so no auth-failure line. The throw
        // returns the async Button to idle rather than flashing success.
        throw cancelTestBeforeProbe(
          secret.at === "unlock" ? "Saved passwords stayed locked." : "No password entered."
        );
      }
      if (secret.status === "resolved") {
        config = {
          ...config,
          config: { ...config.config, [secret.passwordKey]: secret.secret },
        };
      }
    }

    const connectId = `test:${newId("test")}`;
    testedConfigRef.current = formConfigKey;
    testCanceledRef.current = false;
    setTestConnectId(connectId);
    // Listen for this test's certificate review before it starts, so a prompt
    // raised at once is not missed (#4510).
    const unlistenCertPrompt = await onConnectionTestCertPrompt((prompt) => {
      if (prompt.session_id === connectId) setTestCertPrompt(prompt);
    }).catch((err: unknown) => {
      frontendLog(
        "connection_editor",
        `Failed to listen for test certificate prompts: ${errorMessage(err)}`
      );
      return null;
    });
    try {
      // An SSH host-key prompt of the test names the connection (#5943). A
      // remote agent's Test probes its SSH transport only (#9358).
      const probe = isAgentTransportMode ? agentSshTestConfig(config.config) : config;
      const outcome = await testTerminal(probe, connectId, {
        reviewCert: unlistenCertPrompt !== null,
        connectionName: name,
      });
      // A jump host that references a saved connection is named by it (#8889);
      // an RDP line reads the security the server negotiated (#9119).
      setTestReached(
        isAgentTransportMode
          ? agentTestReachedText(connSettings, name)
          : testReachedText(
              selectedType,
              connSettings,
              name,
              (id) => connections.find((c) => c.id === id)?.name,
              outcome
            )
      );
      setTestFailure(null);
      setTestOutcome("success");
    } catch (err) {
      // A failure shows beside the Test button, classified like the connect
      // overlay's (#6645); a cancel says so there too (#5859). No toast.
      const canceled = testCanceledRef.current;
      setTestFailure(
        canceled
          ? null
          : classifyTestFailure(err, isAgentTransportMode ? "ssh" : selectedType, connSettings)
      );
      setTestOutcome(canceled ? "canceled" : "failed");
      // Rethrow so the async Button leaves its pending state to idle rather than
      // flashing success on a failed or canceled test (its own error toast is
      // suppressed via errorToast={false} — this handler owns the messaging).
      throw err;
    } finally {
      unlistenCertPrompt?.();
      setTestCertPrompt(null);
      setTestConnectId(null);
    }
  }, [
    agentSchema,
    canSave,
    focusFirstInvalidField,
    isAgentDefinitionMode,
    isAgentTransportMode,
    existingAgent,
    existingConnection,
    currentTypeInfo,
    requestPassword,
    selectedType,
    connSettings,
    name,
    formConfigKey,
    generatedKey,
    connections,
    cancelTestBeforeProbe,
  ]);

  // A failed test's line and its "Go to <field>" step (#6645).
  const shownFailure = testOutcome === "failed" ? testFailure : null;
  // The footer's status line takes its own full-width row above the buttons in
  // a narrow footer (#6702), and for a failed test or a blocked save at any
  // width (#8296); a passed test stays beside Test in a wide one.
  const statusRow =
    narrowFooter ||
    shownFailure !== null ||
    (blockedShown && saveBlocker !== null) ||
    saveStoppedReason !== null;
  const failureFieldLabel = shownFailure
    ? testFailureFieldLabel(
        isAgentTransportMode ? agentSchema : currentTypeInfo?.schema,
        shownFailure
      )
    : null;

  // The user's verdict on the test's certificate review (#4510): close the
  // dialog and hand the verdict to the waiting probe.
  const handleTestCertDecision = useCallback(
    (accept: boolean, remember: boolean) => {
      const prompt = testCertPrompt;
      if (!prompt) return;
      setTestCertPrompt(null);
      testConnectionCertDecision(prompt.session_id, accept, remember).catch((err: unknown) =>
        frontendLog(
          "connection_editor",
          `Failed to deliver the test certificate decision: ${errorMessage(err)}`
        )
      );
    },
    [testCertPrompt]
  );

  const handleCancelTest = useCallback(async () => {
    if (!testConnectId) return;
    testCanceledRef.current = true;
    await cancelConnecting(testConnectId).catch((err) =>
      frontendLog("connection_editor", `Failed to cancel connection test: ${errorMessage(err)}`)
    );
  }, [testConnectId]);

  // Cancel dismisses the editor through the same unsaved-changes guard as the
  // Escape key and tab close (TabBar): when the form is dirty, open the
  // confirmation dialog via pendingCloseRequest; otherwise close immediately.
  // The visible Cancel button, Escape, and tab-close all share this one path so
  // none of them can silently discard unsaved edits.
  const handleCancel = useCallback(() => {
    if (useAppStore.getState().editorDirtyTabs[tabId]) {
      const leaf = findLeafByTab(rootPanel, tabId);
      if (leaf) setPendingCloseRequest({ tabId, panelId: leaf.id });
      return;
    }
    closeThisTab();
  }, [tabId, rootPanel, setPendingCloseRequest, closeThisTab]);

  // Which footer action is primary (#5755): a new connection or agent
  // connection is saved to be used, so "Save and connect" is primary; editing
  // an existing one keeps "Save". A new remote agent too (#9358).
  const saveAndConnectIsPrimary = isAgentTransportMode
    ? !existingAgent
    : isAgentDefinitionMode
      ? !existingAgentDef
      : !existingConnection;
  // The primary footer Button. Enter clicks it, so the keyboard runs the same
  // action — with the same pending state and error handling — as the button
  // the user sees highlighted.
  const primaryButtonRef = useRef<HTMLButtonElement>(null);

  // The footer's Save while Save and connect is primary; otherwise Save is the
  // primary button. Cmd/Ctrl+S clicks Save either way (#10061).
  const saveButtonRef = useRef<HTMLButtonElement>(null);

  // Enter (from a single-line text field, jump-host hop fields too, #10056)
  // runs the primary action; Escape cancels; Cmd/Ctrl+S runs Save.
  const handleKeyDown = useEditorKeyboard({
    onSubmit: () => primaryButtonRef.current?.click(),
    onCancel: handleCancel,
    onSave: () => (saveAndConnectIsPrimary ? saveButtonRef : primaryButtonRef).current?.click(),
  });

  // Where the caret starts (#9359), decided once at mount:
  // - editing: the Name, selected, for a rename;
  // - a new connection whose type the caller did not choose: the Type, the
  //   decision every field below depends on;
  // - a new connection opened on a type or target (a prefill, a carried draft,
  //   a new remote agent): the first still-needed field, else the primary
  //   action.
  // A failed connect's focus request (#5183) wins over all three.
  const [initialFocus] = useState<"name" | "type" | "still-needed" | null>(() => {
    if (meta.focusRequest) return null;
    const isEditing = isAgentDefinitionMode
      ? !!existingAgentDef
      : editingConnectionId !== "new" && editingConnectionId !== "new-remote-agent";
    if (isEditing) return "name";
    if (prefilled || carriedDraft || editingConnectionId === "new-remote-agent") {
      return "still-needed";
    }
    return "type";
  });
  // Autofocus (and select any prefilled name when editing) the Name.
  const nameRef = useAutofocusSelect<HTMLInputElement>(initialFocus === "name");

  // A "Still needed" link: the Name is a top-level input, the rest are schema
  // fields (#7912).
  const goToStillNeededField = useCallback(
    (key: string) => {
      if (key !== STILL_NEEDED_NAME_KEY) {
        focusFirstShownField([key]);
        return;
      }
      setActiveCategory("connection");
      requestAnimationFrame(() => {
        nameRef.current?.scrollIntoView?.({ block: "center" });
        nameRef.current?.focus();
      });
    },
    [focusFirstShownField, nameRef]
  );

  // A "Still needed" link in the unsaved-changes dialog (#8886): keep editing,
  // say the save was refused and go to that field.
  const goToStillNeededFieldFromDialog = useCallback(
    (key: string) => {
      setPendingCloseRequest(null);
      setSaveAttempted(true);
      markSaveRefused();
      goToStillNeededField(key);
    },
    [setPendingCloseRequest, markSaveRefused, goToStillNeededField]
  );

  /**
   * Why it cannot save, in words, with a link to each field (#6079, #8298):
   * the footer's refused-save line and the unsaved-changes dialog (#8886) say
   * it the same way.
   */
  const renderSaveBlocker = (
    lead: string | undefined,
    onGoToField: (key: string) => void,
    testIdPrefix: string
  ): ReactNode =>
    !saveBlocker ? null : stillNeeded.length > 0 ? (
      <>
        <StillNeededMessage
          lead={lead}
          fields={stillNeeded}
          onGoToField={onGoToField}
          testIdPrefix={testIdPrefix}
        />
        {/* A name that is set but refused (a duplicate) is not in the list;
            say it too. */}
        {nameError && nameError !== BLANK_NAME_ISSUE ? `. Name: ${nameError}` : null}
      </>
    ) : (
      `Not saved: ${saveBlocker.message}`
    );

  const nameInputId = useId();
  const descriptionInputId = useId();
  const typeSelectId = useId();
  // The content is the tab panel of the category nav (#6598).
  const panelId = useId();

  const enabledExternalFiles = settings.externalConnectionFiles.filter((f) => f.enabled);

  // Filter Docker runtime options based on what's actually installed
  const { dockerAvailable, podmanAvailable, loading: runtimesLoading } = useAvailableRuntimes();

  // Hand the unsaved draft to "Move tabs" on window close (#4500), with every
  // typed secret cleared: the schema's password fields (checked against the
  // unfiltered schema, so a field hidden by the credential store mode still
  // counts), inline jump-host passwords and any secret-named key. Within this
  // window (a split, move or maximize) the typed secrets are kept (#9250), and
  // the zoom overlay closing hands its draft back to this editor.
  const draftSchema = isAgentTransportMode ? agentSchema : currentTypeInfo?.schema;
  // How many drafts the zoom overlay handed back on Restore (#9250).
  const [handBackCount, setHandBackCount] = useState(0);
  useFormDraftProvider<ConnectionEditorDraft>(
    tabId,
    ({ keepSecrets }) => {
      if (!isDirtyRef.current) return null;
      const settingsPart = prepareDraftSecrets(connSettings, keepSecrets, draftSchema);
      const topLevelPart = prepareDraftSecrets<TopLevelFormValues>(
        {
          name: typedName,
          description,
          sourceFile,
          persistent,
          icon: icon ?? null,
          iconColor: iconColor ?? null,
          iconEmoji: iconEmoji ?? null,
          terminalOptions,
          agentSettings,
        },
        keepSecrets
      );
      const draft: ConnectionEditorDraft = {
        selectedType,
        connSettings: settingsPart.values,
        topLevel: topLevelPart.values,
      };
      const clearedSecrets = [...settingsPart.cleared, ...topLevelPart.cleared];
      return {
        kind: "connection-editor",
        values: draft as unknown as Record<string, unknown>,
        ...(clearedSecrets.length > 0 ? { clearedSecrets } : {}),
      };
    },
    {
      kind: "connection-editor",
      apply: (draft) => {
        setHandBackCount((n) => n + 1);
        setSelectedType(draft.selectedType);
        setConnSettings(draft.connSettings);
        resetTopLevel({ ...initialTopLevel, ...draft.topLevel });
      },
    }
  );

  const currentSchema = useMemo(() => {
    const base = isAgentTransportMode ? agentSchema : currentTypeInfo?.schema;
    if (!base) return base;
    let schema = base;
    if (selectedType === "docker" && !runtimesLoading) {
      schema = filterRuntimeOptions(schema, dockerAvailable, podmanAvailable);
    }
    if (selectedType === "local" && !isAgentTransportMode) {
      // The Shell picker with the display names shared with Settings and the
      // Session Picker (#6996), and no separate custom path field (#9582).
      schema = labelLocalShellSchema(schema);
    }
    return filterCredentialFields(
      schema,
      credentialStoreStatus?.mode,
      credentialStorageChoose,
      isPortableMode,
      autoLockMinutes
    );
  }, [
    agentSchema,
    isAgentTransportMode,
    currentTypeInfo?.schema,
    selectedType,
    runtimesLoading,
    dockerAvailable,
    podmanAvailable,
    credentialStoreStatus?.mode,
    credentialStorageChoose,
    isPortableMode,
    autoLockMinutes,
  ]);

  // The local Shell picker's list, its default and its saved shape (#9582).
  // An agent's shells keep the agent's own default.
  const detectedShells = useMemo(
    () => (localShellPicker ? detectedShellValues(currentSchema) : null),
    [localShellPicker, currentSchema]
  );
  detectedShellsRef.current = detectedShells;
  const localShellTarget = useMemo(
    () =>
      localShellPicker
        ? localShellDetectedTarget({
            schema: currentSchema,
            defaultValue: localShellDefault(
              currentSchema,
              isAgentDefinitionMode ? undefined : settings.defaultShell
            ),
            onRefresh: isAnyAgentMode ? undefined : () => rescanConnectionType("local"),
            host: isAnyAgentMode ? "agent" : "local",
          })
        : undefined,
    [
      localShellPicker,
      currentSchema,
      isAgentDefinitionMode,
      isAnyAgentMode,
      settings.defaultShell,
      rescanConnectionType,
    ]
  );
  shellTargetRef.current =
    selectedType === "docker" ? DOCKER_SHELL_TARGET : (localShellTarget ?? undefined);
  // A direct local shell the list lacks is checked as it is typed, the same
  // check as Settings ▸ Default shell ▸ Other shell… (#9502): a path, or a
  // shell kind that is not installed. One that cannot start blocks Save. An
  // agent's shell runs on the agent, so it cannot be checked here.
  const typedShell = localShellPicker ? localShellTypedValue(connSettings) : "";
  const checkedShellPath =
    detectedShells && !isAnyAgentMode && !detectedShells.includes(typedShell) ? typedShell : "";
  const shellPathProblem = useShellPathCheck(checkedShellPath);
  const fieldProblems = useMemo(
    () =>
      shellPathProblem
        ? {
            [LOCAL_SHELL_KEY]:
              isShellKind(checkedShellPath) && shellPathProblem === "notFound"
                ? shellNotInstalledText(checkedShellPath, "local")
                : shellPathProblemMessage(checkedShellPath, shellPathProblem),
          }
        : undefined,
    [checkedShellPath, shellPathProblem]
  );

  // A new connection's first focus (#9359): the Type at once; the first
  // still-needed field once the schema form has said what is missing.
  const initialFocusDoneRef = useRef(false);
  useEffect(() => {
    if (initialFocusDoneRef.current || !initialFocus || initialFocus === "name") return;
    if (initialFocus === "type") {
      initialFocusDoneRef.current = true;
      containerRef.current
        ?.querySelector<HTMLElement>('[data-testid="connection-editor-type-select"]')
        ?.focus();
      return;
    }
    if (currentSchema && !schemaValidityReported) return;
    initialFocusDoneRef.current = true;
    const first = stillNeeded[0];
    if (first) goToStillNeededField(first.key);
    else primaryButtonRef.current?.focus();
  }, [initialFocus, currentSchema, schemaValidityReported, stillNeeded, goToStillNeededField]);

  // Guided Git-for-Windows setup for the local-shell picker (#1692), mirroring
  // the Settings → Default Shell affordance (#1672). The local schema's `shell`
  // select lists the backend-detected shells, so we read the offer directly off
  // those options: on Windows with no Unix shell (bash/Git Bash/WSL) detected we
  // surface a "Git Bash — set up…" entry point beside the picker. Skipped in
  // agent-definition mode, where the schema reflects a remote machine's shells
  // rather than this Windows host's.
  const [gitBashSetupOpen, setGitBashSetupOpen] = useState(false);

  const localShellOptions = useMemo<ShellType[]>(
    () => (selectedType === "local" ? (detectedShellValues(currentSchema) as ShellType[]) : []),
    [selectedType, currentSchema]
  );

  const offerGitBashSetup =
    selectedType === "local" &&
    !isAgentDefinitionMode &&
    shouldOfferGitBashSetup(isWindows(), localShellOptions);

  // Auto-set the runtime value when only one option remains
  useEffect(() => {
    if (selectedType !== "docker" || runtimesLoading || !currentSchema) return;

    for (const group of currentSchema.groups) {
      for (const field of group.fields) {
        if (field.key !== "runtime" || field.fieldType.type !== "select") continue;
        const options = field.fieldType.options;
        if (options.length === 1 && connSettings.runtime !== options[0].value) {
          setConnSettings((prev) => ({ ...prev, runtime: options[0].value }));
        }
      }
    }
  }, [selectedType, runtimesLoading, currentSchema, connSettings.runtime]);

  // Description, Favorite and the rest of the optional block, when any shows.
  const showDetails =
    !isAgentDefinitionMode ||
    agentStoresDescription ||
    !!favoriteTarget ||
    !!existingConnection ||
    (!isAnyAgentMode && enabledExternalFiles.length > 0);

  // The SSH page reads in task order (#8890): Method's own helper right under
  // it, the route (Jump host, SSH tunnels) after Authentication, both
  // forwarding toggles together in Advanced, and Details last.

  /** "Set up SSH agent", right under Method while Method is SSH agent. */
  const sshAgentSetupSlot: FieldSlot | null = showSshAgentSetup
    ? {
        key: "authMethod",
        node: (
          <div className="settings-form__field" data-testid="ssh-agent-setup-section">
            <Button
              variant="secondary"
              size="sm"
              className="connection-editor__setup-agent"
              icon={<KeyRound size={ICON_SIZE.xs} aria-hidden />}
              onClick={handleSetupSshAgent}
              data-testid="ssh-setup-agent"
            >
              {SSH_AGENT_SETUP_LABEL}
            </Button>
            <p className="settings-form__hint">
              Opens a terminal that starts your SSH agent and adds your keys (<code>ssh-add</code>),
              so agent authentication can find them.
            </p>
          </div>
        ),
      }
    : null;

  /** The shared-credential picker after Method (or Key path) (#3557). */
  const credentialPickerSlot: FieldSlot | null =
    sharedCredentialsSupported && currentSchema
      ? {
          key: credentialPickerAnchor(connSettings.authMethod, currentSchema),
          node: (
            <NamedCredentialPicker
              authMethod={
                typeof connSettings.authMethod === "string" ? connSettings.authMethod : undefined
              }
              value={credentialRef}
              onChange={handleCredentialRefChange}
            />
          ),
        }
      : null;

  const afterFieldSlots = [sshAgentSetupSlot, credentialPickerSlot].filter(
    (slot): slot is FieldSlot => slot !== null
  );

  /**
   * "Forward SSH agent", just above X11 forwarding in Advanced, so both
   * forwarding toggles sit together. A schema without X11 forwarding gets it
   * as its own section after the route instead.
   */
  const agentForwardingField = showAgentForwarding ? (
    <div data-testid="ssh-agent-forwarding-section">
      <SettingsField
        label="Forward SSH agent"
        hint={
          <>
            Make your local <code>ssh-agent</code> keys available on the target — and through the
            jump-host chain — so onward SSH from the host works without copying private keys.
            <span
              className="settings-form__hint settings-form__hint--warning connection-editor__forward-agent-risk"
              data-testid="connection-editor-forward-agent-risk"
            >
              <MEANING_ICONS.warning
                className={MEANING_TONE_CLASS.warning}
                size={ICON_SIZE.xs}
                aria-hidden
              />{" "}
              Anyone with admin rights on this host can use your keys while you're connected. Only
              turn this on for hosts you trust.
            </span>
          </>
        }
      >
        <Toggle
          checked={(connSettings as SshEditorSettings).forwardAgent === true}
          onCheckedChange={handleForwardAgentChange}
          data-testid="connection-editor-forward-agent"
        />
      </SettingsField>
    </div>
  ) : null;
  const schemaHasX11Forwarding = !!currentSchema?.groups.some((g) =>
    g.fields.some((f) => f.key === SSH_X11_FORWARDING_KEY)
  );
  const forwardingSlots: FieldSlot[] =
    agentForwardingField && schemaHasX11Forwarding
      ? [{ key: SSH_X11_FORWARDING_KEY, node: agentForwardingField }]
      : [];

  /**
   * The SSH route — Jump host, then (SSH only) SSH tunnels — right after
   * Authentication. A schema without that group gets it after the form
   * instead. RDP and VNC get the same Jump host section (#9101).
   */
  const routeSections = showJumpHostSection ? (
    <>
      <JumpHostSection
        value={connSettings.proxyJump as JumpHostConfig[] | undefined}
        targetHost={connSettings.host as string | undefined}
        onChange={handleJumpHostChange}
        savedConnections={jumpHostOptions}
        sshSchema={sshTypeSchema}
        targetNote={routeTargetNote(selectedType)}
        errors={jumpHostChainErrors}
        fieldErrors={jumpHostFieldErrors}
        showAllErrors={saveAttempted}
        warnings={jumpHostValidation.warnings}
        storedHopSecrets={routeStoredHopSecrets}
      />
      {/* Per-connection port forwards: SSH only (non-agent). Bound tunnels
                  need a saved connection id. */}
      {showSshRouteExtras && (
        <ConnectionPortForwardingSection
          connectionId={existingConnection?.id}
          canSave={canSave}
          // Refused the same way as Save (#8888).
          onSaveAndAddTunnel={() =>
            saveUnlessRefused(canSave, focusFirstInvalidField, handleSaveAndAddTunnel)
          }
        />
      )}
      {agentForwardingField && !schemaHasX11Forwarding && (
        <div className="settings-panel__category">
          <h3 className="settings-panel__category-title">Forwarding</h3>
          {agentForwardingField}
        </div>
      )}
    </>
  ) : null;
  const schemaHasAuthGroup = !!currentSchema?.groups.some((g) => g.key === SSH_AUTH_GROUP_KEY);
  const routeSlots: GroupSlot[] =
    routeSections && schemaHasAuthGroup ? [{ key: SSH_AUTH_GROUP_KEY, node: routeSections }] : [];

  // A saved agent connection keeps its type (#9892).
  const typeLocked = isAgentDefinitionMode && !!existingAgentDef;
  const typeHintId = `${typeSelectId}-hint`;

  const renderConnectionContent = () => (
    <>
      <div className="settings-panel__category">
        <h3 className="settings-panel__category-title">General</h3>
        {/* Type first: it decides every field below (#5835). */}
        {!isAgentTransportMode && (
          <Field
            variant="settings"
            label="Type"
            htmlFor={typeSelectId}
            // A preview (experimental) type says what that means and its known
            // limits in one line, instead of an unexplained suffix (#5873).
            hintId={typeLocked ? typeHintId : undefined}
            hint={
              selectedTypeIsPreview || typeDropNote || agentDockerOff || typeLocked ? (
                <>
                  {/* A saved agent connection keeps its type: say so in place,
                      with the way to another type (#9892). */}
                  {typeLocked && existingAgent && (
                    <AgentTypeLockedNote
                      agentId={existingAgent.id}
                      agentName={existingAgent.name}
                      folderId={existingAgentDef?.folderId ?? null}
                    />
                  )}
                  {agentDockerOff && existingAgent && (
                    <AgentDockerOffNote agentId={existingAgent.id} />
                  )}
                  {selectedTypeIsPreview && (
                    <span data-testid="connection-editor-preview-note">
                      {previewTypeNote(selectedType)}
                    </span>
                  )}
                  {typeDropNote && (
                    <span
                      className="connection-editor__type-drop-note"
                      data-testid="connection-editor-type-drop-note"
                    >
                      {typeDropNote}
                    </span>
                  )}
                </>
              ) : undefined
            }
          >
            <Select
              id={typeSelectId}
              value={selectedType}
              onChange={handleTypeChange}
              disabled={typeLocked}
              aria-describedby={typeLocked ? typeHintId : undefined}
              aria-label="Type"
              data-testid="connection-editor-type-select"
            >
              {builtinTypeOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  <span className="connection-editor__type-option">
                    <ConnectionTypeIcon
                      type={opt.value}
                      size={ICON_SIZE.xs}
                      className="connection-editor__type-icon"
                      aria-hidden
                    />
                    {opt.label}
                    {opt.preview && (
                      <Badge data-testid="connection-type-preview-badge">
                        {PREVIEW_BADGE_LABEL}
                      </Badge>
                    )}
                  </span>
                </SelectItem>
              ))}
              {pluginTypes.length > 0 && (
                <SelectGroup data-testid="connection-type-plugins-group">
                  <SelectSeparator />
                  <SelectLabel>Plugins</SelectLabel>
                  {pluginTypes.map((type) => (
                    <SelectItem
                      key={type.typeId}
                      value={type.typeId}
                      data-testid={`connection-type-plugin-${type.typeId}`}
                    >
                      <span className="connection-editor__plugin-type">
                        {/* A plugin type's icon, in the type icon's slot and colour:
                            the group's "Plugins" label already names them (#9674). */}
                        <Puzzle
                          size={ICON_SIZE.xs}
                          className="connection-editor__type-icon"
                          aria-hidden="true"
                        />
                        {type.displayName}
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
            </Select>
          </Field>
        )}
        {/* Where it runs, as the Services editors show it (#10234). */}
        {isAgentDefinitionMode && existingAgent && (
          <AgentRunOnField agent={existingAgent} agents={remoteAgents} />
        )}
        <Controller
          name="name"
          control={topLevelControl}
          render={({ field }) => (
            <Field
              variant="settings"
              label="Name"
              htmlFor={nameInputId}
              required={!suggestedName}
              hint={
                nameIsDerived && suggestedName && !visibleNameError ? DERIVED_NAME_HINT : undefined
              }
              error={visibleNameError || undefined}
              errorTestId="connection-editor-name-error"
            >
              <Input
                ref={nameRef}
                id={nameInputId}
                type="text"
                value={field.value ?? ""}
                onChange={(e) => {
                  nameEditedRef.current = true;
                  field.onChange(e.target.value);
                }}
                onBlur={() => {
                  if (nameEditedRef.current) setNameTouched(true);
                  field.onBlur();
                }}
                placeholder={suggestedName || "Connection name"}
                aria-required={!suggestedName}
                error={!!visibleNameError}
                data-testid="connection-editor-name-input"
              />
            </Field>
          )}
        />
        {isAgentTransportMode && agentSource && <AgentSourceNote source={agentSource} />}
        {isAgentTunnelledGraphical && (
          <p className="settings-form__hint" data-testid="connection-editor-agent-tunnel-hint">
            Runs on this computer and connects through a tunnel on the agent — the host and port
            must be reachable from the agent host.
          </p>
        )}
      </div>

      {currentSchema && (
        <ConnectionSettingsForm
          // The settings form seeds itself once per type: a draft handed back
          // from the zoom overlay (#9250) mounts it afresh on those values, and
          // so does a type change, on the values it carried over (#9446), and an
          // ssh-config host import (#9470).
          key={`${selectedType}:${handBackCount}:${importCount}`}
          schema={currentSchema}
          settings={localShellPicker ? localShellFormValues(connSettings) : connSettings}
          onChange={handleSchemaSettingsChange}
          onValidityChange={handleFormValidityChange}
          showAllErrors={saveAttempted}
          fieldNote={
            // Workspace variables reach direct local shells only (#6995).
            selectedType === "local" && !isAnyAgentMode ? LOCAL_ENV_PRECEDENCE_NOTE : undefined
          }
          fieldProblems={fieldProblems}
          hiddenFieldKeys={usesSharedCredential ? SHARED_CREDENTIAL_HIDDEN_FIELDS : undefined}
          labelAction={
            // An editor helper, not an import (#5195): it fills in *this* form
            // from one ~/.ssh/config host and saves nothing on its own. Whole-
            // config imports live under Settings → Import & Migration. A
            // compact link beside Host, not a block above it (#5835).
            showSshConfigImport
              ? {
                  key: "host",
                  node: (
                    <Button
                      variant="ghost"
                      size="xs"
                      className="connection-editor__label-action"
                      tooltip={
                        isAgentTransportMode
                          ? "Copies host, user, port and key from one OpenSSH config entry. Review before saving."
                          : "Copies host, user, port, key and jump hosts from one OpenSSH config entry. Review before saving."
                      }
                      icon={<FileDown size={ICON_SIZE.xs} aria-hidden />}
                      onClick={(e) => {
                        e.preventDefault();
                        setImportOpen(true);
                      }}
                      data-testid="ssh-config-import-connection-open"
                    >
                      Fill from ~/.ssh/config…
                    </Button>
                  ),
                }
              : undefined
          }
          afterField={afterFieldSlots}
          beforeField={forwardingSlots}
          afterGroup={routeSlots}
          detectedTarget={
            // The distribution is picked from what WSL lists, its default
            // marked, with Refresh where this computer can re-detect (#9505);
            // the local and Docker shells from the same picker (#9582).
            selectedType === "wsl"
              ? wslDetectedTarget(isAnyAgentMode ? undefined : () => rescanConnectionType("wsl"))
              : selectedType === "docker"
                ? DOCKER_SHELL_TARGET
                : localShellTarget
          }
          leadNote={
            // Under the first connection section, where the fields that expand
            // ${VAR} live, not under the Type select (#5560).
            !isAgentTransportMode && (
              <p className="settings-form__hint" data-testid="connection-editor-env-var-hint">
                Use {"${VAR}"} for environment variables, e.g. {"${USER}"}
                {isAgentDefinitionMode && " (resolved on the remote machine)"}
              </p>
            )
          }
          storedConnectionSecrets={usesSharedCredential ? undefined : ownSecrets.control}
          savedWithSaveCredentials={savedWithSaveCredentials}
          credentialStorageOff={credentialStoreStatus?.mode === "none" && !credentialStorageChoose}
          credentialStorageChoose={credentialStorageChoose}
          storedFieldSecrets={routeStoredFieldSecrets}
          derivedValues={routeValues}
          availablePorts={
            isAgentDefinitionMode
              ? (existingAgent?.capabilities?.availableSerialPorts ?? [])
              : undefined
          }
          serialPortAgentId={
            isAgentDefinitionMode && existingAgent?.capabilities?.serialPortRescan
              ? existingAgent.id
              : undefined
          }
          localContainerListing={!isAgentDefinitionMode}
          containerListingAgentId={isAgentDefinitionMode ? existingAgent?.id : undefined}
          savedConnections={connections}
          connectionFolders={folders}
          onGeneratedKeyPassphrase={
            // A generated key's passphrase is kept for a direct connection
            // (#7075) and for a remote agent's SSH sign-in (#10069).
            isAgentDefinitionMode ? undefined : generatedKey.onGenerated
          }
          sshKeyInstall={
            // "Install on server…" for a direct SSH connection (#7076) and for
            // a remote agent's host, which it signs in to over SSH (#10055).
            isAgentTransportMode || (!isAnyAgentMode && selectedType === "ssh")
              ? { connectionName: name }
              : undefined
          }
        />
      )}

      {!schemaHasAuthGroup && routeSections}

      {/* The type's own fields come first, so a small window shows what the
          connection needs (host, user) rather than these optional ones (#7912). */}
      {showDetails && (
        <div className="settings-panel__category" data-testid="connection-editor-details">
          <h3 className="settings-panel__category-title">Details</h3>
          {/* A saved agent connection (definition) lives on the agent, whose
            store holds a description only when it advertises
            `connectionDescription` (#5769); the agent itself is saved here
            and always can (#5770). */}
          {(!isAgentDefinitionMode || agentStoresDescription) && (
            <Controller
              name="description"
              control={topLevelControl}
              render={({ field }) => (
                <Field
                  variant="settings"
                  label="Description (optional)"
                  htmlFor={descriptionInputId}
                  hint="One short line shown under the name in the sidebar."
                >
                  <Input
                    id={descriptionInputId}
                    type="text"
                    value={field.value ?? ""}
                    onChange={(e) => field.onChange(e.target.value)}
                    onBlur={field.onBlur}
                    maxLength={ITEM_DESCRIPTION_MAX_LENGTH}
                    placeholder={
                      isAgentTransportMode
                        ? "What this agent is for"
                        : "What this connection is for"
                    }
                    data-testid="connection-editor-description-input"
                  />
                </Field>
              )}
            />
          )}
          {favoriteTarget && <EditorFavoriteField target={favoriteTarget} />}
          {existingConnection && <ConnectionAutomationsLine connectionId={existingConnection.id} />}
          {!isAnyAgentMode && enabledExternalFiles.length > 0 && (
            <Controller
              name="sourceFile"
              control={topLevelControl}
              render={({ field }) => (
                <SettingsField label="Storage file">
                  <Select
                    value={field.value ?? DEFAULT_STORAGE_FILE}
                    onChange={(v) => field.onChange(v === DEFAULT_STORAGE_FILE ? null : v)}
                    options={[
                      { value: DEFAULT_STORAGE_FILE, label: "Default (connections.json)" },
                      ...enabledExternalFiles.map((f) => ({ value: f.path, label: f.path })),
                    ]}
                    data-testid="connection-editor-source-file"
                  />
                </SettingsField>
              )}
            />
          )}
        </div>
      )}

      {showSshConfigImport && (
        <SshConnectionImportDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          onImport={handleImportConnection}
          description={
            isAgentTransportMode
              ? "Pick a host from your OpenSSH client config to fill in this remote agent's connection. Jump hosts are not copied."
              : undefined
          }
        />
      )}

      {offerGitBashSetup && (
        <div className="settings-panel__category" data-testid="git-bash-setup-section">
          <Button
            variant="secondary"
            size="sm"
            icon={<MEANING_ICONS.terminal size={ICON_SIZE.xs} aria-hidden />}
            onClick={() => setGitBashSetupOpen(true)}
            data-testid="connection-editor-git-bash-setup"
          >
            Git Bash — set up…
          </Button>
          <p className="settings-form__hint">
            No Unix shell detected. Install Git for Windows to run bash, grep, curl and ssh from
            this local connection.
          </p>
        </div>
      )}

      {isAgentDefinitionMode && !isAgentTunnelledGraphical && (
        <div className="settings-panel__category">
          <h3 className="settings-panel__category-title">Session</h3>
          <Controller
            name="persistent"
            control={topLevelControl}
            render={({ field }) => (
              <SettingsField
                label="Background session"
                hint="Keep the session alive when the tab is closed"
              >
                <Toggle
                  checked={field.value ?? false}
                  onCheckedChange={field.onChange}
                  data-testid="connection-editor-persistent"
                />
              </SettingsField>
            )}
          />
        </div>
      )}

      {isAgentTransportMode && (
        <AgentExternalFilesSettings
          files={(connSettings.externalConnectionFiles as ExternalAgentFile[]) ?? []}
          onChange={(files) =>
            setConnSettings((prev) => ({ ...prev, externalConnectionFiles: files }))
          }
        />
      )}
    </>
  );

  const renderContent = () => {
    switch (shownCategory) {
      case "connection":
        return renderConnectionContent();
      case "terminal":
        return (
          <ConnectionTerminalSettings
            options={terminalOptions}
            onChange={terminalOptionsField.onChange}
          />
        );
      case "appearance":
        return (
          <ConnectionAppearanceSettings
            color={terminalOptions.color}
            onColorChange={(color) => terminalOptionsField.onChange({ ...terminalOptions, color })}
            icon={icon}
            onIconChange={(next) => iconField.onChange(next ?? null)}
            iconStyle={
              // An agent older than protocol 0.33.0 cannot store the icon
              // colour / emoji, so the controls are hidden for it (#5021).
              isAgentDefinitionMode && !existingAgent?.capabilities?.definitionIconStyle
                ? undefined
                : {
                    iconColor,
                    onIconColorChange: (next) => iconColorField.onChange(next ?? null),
                    iconEmoji,
                    onIconEmojiChange: (next) => iconEmojiField.onChange(next ?? null),
                    iconEmojiError,
                  }
            }
          />
        );
      case "agent":
        return (
          <AgentSettingsForm
            settings={agentSettings}
            onChange={agentSettingsField.onChange}
            capabilities={existingAgent?.capabilities}
            agent={existingAgent}
            onConnect={existingAgent ? () => void connectAgent(existingAgent.id) : undefined}
          />
        );
    }
  };

  const saveAndConnectButton = (
    <Button
      ref={saveAndConnectIsPrimary ? primaryButtonRef : undefined}
      variant={saveAndConnectIsPrimary ? "primary" : "secondary"}
      // A refused click returns no promise: no success flash (#8325).
      onClick={() => saveUnlessRefused(canSave, focusFirstInvalidField, handleSaveAndConnect)}
      errorToast={false}
      aria-disabled={!canSave}
      data-invalid={!canSave || undefined}
      data-testid="connection-editor-save-connect"
    >
      Save and connect
    </Button>
  );
  const saveButton = (
    <Button
      ref={saveAndConnectIsPrimary ? saveButtonRef : primaryButtonRef}
      variant={saveAndConnectIsPrimary ? "secondary" : "primary"}
      onClick={() => saveUnlessRefused(canSave, focusFirstInvalidField, handleSave)}
      aria-disabled={!canSave}
      data-invalid={!canSave || undefined}
      tooltip={saveShortcutTooltip("Save")}
      data-testid="connection-editor-save"
    >
      Save
    </Button>
  );

  // A type without a terminal (VNC, RDP, FTP) has no Terminal page (#5835).
  const hasTerminalPage = currentTypeInfo?.capabilities?.terminal !== false;
  const categories = isAgentTransportMode
    ? AGENT_TRANSPORT_CATEGORIES
    : (isAgentDefinitionMode ? AGENT_DEF_CATEGORIES : EDITOR_CATEGORIES).filter(
        (c) => hasTerminalPage || c.id !== "terminal"
      );
  // Switching to such a type while on the Terminal page shows Connection.
  const shownCategory: EditorCategory =
    activeCategory === "terminal" && !hasTerminalPage ? "connection" : activeCategory;

  return (
    <div
      ref={containerRef}
      className="connection-editor"
      style={{ display: isVisible ? undefined : "none" }}
      // Not a control: it catches the editor's shortcuts bubbling up from its fields.
      role="presentation"
      onKeyDown={handleKeyDown}
    >
      {/* The editor's title, for heading navigation (#6598). */}
      <h2 className="connection-editor__header" data-testid="connection-editor-title">
        {isAgentDefinitionMode
          ? existingAgentDef
            ? "Edit agent connection"
            : "New agent connection"
          : isAgentTransportMode
            ? existingAgent
              ? t("agent.action.edit")
              : "New remote agent"
            : existingConnection
              ? "Edit connection"
              : "New connection"}
      </h2>
      {/* The form keeps the toast stack off its fields (#5830). */}
      <div
        className={`connection-editor__body ${isCompact ? "connection-editor__body--compact" : ""}`}
        data-testid="connection-editor-body"
        ref={observeBody}
        {...TOAST_AVOID_FORM_PROPS}
      >
        <SettingsNav
          categories={categories}
          iconMap={EDITOR_ICONS}
          activeCategory={shownCategory}
          onCategoryChange={handleCategoryChange}
          isCompact={isCompact}
          panelId={panelId}
          ariaLabel="Connection editor pages"
        />
        <div
          id={panelId}
          role="tabpanel"
          aria-labelledby={settingsTabId(panelId, shownCategory)}
          className="connection-editor__content"
          data-testid="connection-editor-tabpanel"
        >
          {renderContent()}
        </div>
      </div>
      {/* One layout in create and edit (#5835): Test, its result and Cancel test
          on the left; Cancel and the two saves on the right, the primary
          right-most (#5755). The row never wraps or changes height, so nothing
          jumps while a test runs or its result appears. In a narrow pane a
          status line takes its own row above the buttons and reads in full
          (#6702); a failed test or a blocked save does so at any width
          (#8296). That row is the shared ModalFootStatus, the schedule and
          automation editors' row too (#9671). */}
      <div
        className={`connection-editor__actions${
          statusRow ? " connection-editor__actions--status-row" : ""
        }`}
        data-testid="connection-editor-actions"
        ref={observeActions}
        {...TOAST_AVOID_PROPS}
      >
        <div className="connection-editor__actions-test">
          {/* No agent-session test for a tunnelled VNC/RDP connection (#3241).
              A remote agent's Test checks its SSH transport (#9358). */}
          {!isAgentTunnelledGraphical && (
            // A bordered button (#6732): a ghost "Test" read as plain text.
            <Button
              variant="secondary"
              onClick={() => saveUnlessRefused(canSave, focusFirstInvalidField, handleTest)}
              errorToast={false}
              aria-disabled={!canSave}
              data-invalid={!canSave || undefined}
              pendingLabel="Testing…"
              data-test-outcome={testOutcome ?? undefined}
              data-testid="connection-editor-test"
            >
              Test
            </Button>
          )}
          {testConnectId && (
            <Button
              variant="ghost"
              onClick={handleCancelTest}
              data-testid="connection-editor-test-cancel"
            >
              Cancel test
            </Button>
          )}
          <ModalFootStatus
            ownRow={statusRow}
            className="connection-editor__status"
            data-testid="connection-editor-status"
          >
            {/* Why a click did not save (#6079), beside the actions. While fields
              are still needed it names every one, with its link, not just the
              first schema error (#8298). */}
            <InlineStatus
              kind="info"
              message={
                !blockedShown
                  ? saveStoppedReason
                  : renderSaveBlocker(
                      refusedSave.lead,
                      goToStillNeededField,
                      "connection-editor-still-needed-"
                    )
              }
              testId="connection-editor-blocked"
            />
            {/* What is still missing, before any click (#6321). */}
            <InlineStatus
              kind="info"
              message={
                !blockedShown && !saveStoppedReason && !testOutcome && stillNeeded.length > 0 ? (
                  <StillNeededMessage
                    fields={stillNeeded}
                    onGoToField={goToStillNeededField}
                    testIdPrefix="connection-editor-still-needed-"
                  />
                ) : null
              }
              testId="connection-editor-still-needed"
            />
            {/* The test's result shows beside its button, not in a toast (#5859),
              a failure included (#6645). */}
            <div className="connection-editor__test-outcome">
              <InlineStatus
                kind={testOutcome === "success" ? "success" : shownFailure ? "error" : "info"}
                message={
                  testOutcome === "success"
                    ? testReached
                    : testOutcome === "canceled"
                      ? "Test canceled"
                      : (shownFailure?.heading ?? null)
                }
                detail={
                  testOutcome === "success"
                    ? "Nothing was saved."
                    : testOutcome === "canceled"
                      ? testCanceledDetail
                      : (shownFailure?.hint ?? undefined)
                }
                testId="connection-editor-test-result"
              />
              {shownFailure && (
                <TestFailureActions
                  failure={shownFailure}
                  fieldLabel={failureFieldLabel}
                  onGoToField={() => focusFirstShownField(shownFailure.fields)}
                />
              )}
            </div>
          </ModalFootStatus>
        </div>
        <Button
          variant="secondary"
          className="connection-editor__actions-cancel"
          onClick={handleCancel}
          data-testid="connection-editor-cancel"
        >
          Cancel
        </Button>
        {/* One primary per footer, on the right (copy style guide). */}
        {!saveAndConnectIsPrimary && saveAndConnectButton}
        {saveButton}
        {saveAndConnectIsPrimary && saveAndConnectButton}
      </div>
      <UnsavedChangesDialog
        open={pendingCloseRequest?.tabId === tabId}
        subject="connection"
        name={name.trim() || undefined}
        onCancel={handleDialogCancel}
        onJustClose={handleDialogJustClose}
        onSaveAndClose={handleDialogSaveAndClose}
        saveBlocked={renderSaveBlocker(
          undefined,
          goToStillNeededFieldFromDialog,
          "unsaved-changes-still-needed-"
        )}
      />

      <RemoteDesktopCertPrompt
        prompt={testCertPrompt}
        connectionName={name}
        onDecision={handleTestCertDecision}
      />

      <GitBashSetupDialog
        open={gitBashSetupOpen}
        onOpenChange={(open) => {
          setGitBashSetupOpen(open);
          // Re-detect on close so a just-installed Git Bash appears in the
          // shell picker without reopening the editor (#1692). A rescan, not a
          // registry re-fetch: the registry caches each type's form (#7001).
          if (!open) void rescanConnectionType("local");
        }}
        onInstallGuided={() => void rescanConnectionType("local")}
      />
    </div>
  );
}

/**
 * Open the collapsed settings group that hides `field`, if one does, by its
 * toggle (#6589). Returns whether it clicked one, so the caller focuses the
 * field once the group shows it.
 */
function revealCollapsedGroup(field: HTMLElement): boolean {
  const content = field.closest<HTMLElement>(".settings-panel__category-content[hidden]");
  const toggle = content
    ?.closest(".settings-panel__category--collapsible")
    ?.querySelector<HTMLButtonElement>(".settings-panel__category-toggle");
  if (!toggle) return false;
  toggle.click();
  return true;
}
