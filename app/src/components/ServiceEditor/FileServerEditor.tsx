import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ServiceActivityView } from "@/components/ServiceActivity";
import { useEditorView, useEditorViews } from "@/components/ServiceEditor/editorView";
import { PasswordInput } from "@/components/PasswordInput/PasswordInput";
import { RunLocationSelect } from "@/components/RunLocationSelect";
import {
  BreakableToken,
  Button,
  Checkbox,
  ConfirmDialog,
  Field,
  InlineStatus,
  Input,
  NumberInput,
  RadioGroup,
  UnsavedChangesDialog,
} from "@/components/ui";
import { useEditorKeyboard } from "@/hooks/useEditorKeyboard";
import { saveShortcutTooltip } from "@/hooks/useSaveShortcut";
import { told } from "@/hooks/useServiceNextStep";
import { useServiceLifecycleConfirm } from "@/hooks/useServiceLifecycleConfirm";
import { useCarriedFormDraft, useFormDraftProvider } from "@/hooks/useFormDraftHandoff";
import { useRevealOnSave } from "@/hooks/useRevealedErrors";
import { useServiceContext } from "@/hooks/useServiceContext";
import { useZodEditorForm } from "@/hooks/useZodEditorForm";
import { DERIVED_NAME_FOLDER_HINT, takenNameSet, useDerivedName } from "@/hooks/useDerivedName";
import { StillNeededMessage } from "@/components/ui/StillNeededMessage";
import { leaveUnsavedDialog, unsavedSaveBlocked } from "@/components/ui/unsavedSaveBlocked";
import { saveUnlessRefused, useRefusedSave } from "@/components/ui/useRefusedSave";
import { t, tf } from "@/i18n/catalog";
import { open as openFolderDialog } from "@/services/nativeDialog";
import { newId } from "@/services/transport/ids";
import { useAppStore } from "@/store/appStore";
import { markRowSaved, serviceItemKey } from "@/store/savedRows";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import type { ServerType } from "@/types/embeddedServer";
import type { ServerEditorMeta } from "@/types/terminal";
import { draftKey } from "@/utils/draftKey";
import { errorMessage } from "@/utils/errorMessage";
import { prepareDraftSecrets } from "@/utils/formDraftSecrets";
import { frontendLog } from "@/utils/frontendLog";
import { hostChoice, sameHost } from "@/utils/hostChoice";
import { ITEM_DESCRIPTION_MAX_LENGTH, normalizeItemDescription } from "@/utils/itemDescription";
import { isAgentHost } from "@/utils/runLocation";
import { isWideBind } from "@/utils/serviceAddress";
import { fileServerModel } from "@/utils/serviceModel";
import { isServiceActive, serverServiceState } from "@/utils/serviceState";
import { SHARE_TYPE_KINDS, shareTypeHelp } from "@/utils/shareTypeHelp";
import {
  configOf,
  fileServerSchema,
  folderName,
  formOf,
  hasSignIn,
  hasUploads,
  missingFields,
  newForm,
  serverName,
  shareForm,
  openWarning,
  savedSignIn,
  withType,
  type FileServerForm,
} from "./fileServerForm";
import {
  editorSubtitle,
  footerNote,
  goToServiceField,
  useServiceFieldFocus,
  runningFooter,
  ServiceEditorShell,
  ServiceEditorWarning,
  startModeNote,
} from "./ServiceEditorShell";
import {
  freePort,
  portTaken,
  PortTakenNote,
  portTakenShort,
  PrivilegedPortNote,
  tftpPortNote,
} from "./PortNote";
import { StartCheck, StartGroup } from "./StartOptions";
import { WhoCanOpen } from "./WhoCanOpen";
import { useAgentAddresses } from "./useAgentAddresses";
import { useEditorTab } from "./useEditorTab";
import { useEditorSave } from "@/hooks/useEditorSave";
import { SAVE_NEEDS_FIELDS } from "@/utils/editorSave";

interface FileServerEditorProps {
  tabId: string;
  meta: ServerEditorMeta;
  isVisible: boolean;
}

/** Where a "Still needed" link goes, by the error's key (#8418). */
const FIELD_SELECTORS: Readonly<Record<string, string>> = {
  rootDirectory: '[data-testid="server-dialog-root"]',
  port: '[data-testid="server-dialog-port"]',
  bindHost: '[data-testid="server-dialog-bind-host"]',
  username: '[data-testid="server-dialog-username"]',
  password: '[data-testid="server-dialog-password"]',
  name: '[data-testid="server-dialog-name"]',
};

/** The parts a step opens the editor at (#10161). */
const PART_SELECTORS = { who: '[data-testid="server-dialog-bind-host"]' } as const;

/** The server of which a preview tells the address. */
const PREVIEW = {
  serverId: "",
  status: "running",
  stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
} as const;

/**
 * The editor of a file server (#6028, slice 7), as a tab: what one came for first
 * (the folder, who can open it, the port), in words. A new one starts with the safer
 * defaults; saved ones keep what they have.
 */
export function FileServerEditor({ tabId, meta, isVisible }: FileServerEditorProps) {
  const servers = useAppStore((s) => s.embeddedServers);
  const tunnels = useAppStore((s) => s.tunnels);
  const states = useAppStore((s) => s.embeddedServerStates);
  const saveEmbeddedServer = useAppStore((s) => s.saveEmbeddedServer);
  const startEmbeddedServer = useAppStore((s) => s.startEmbeddedServer);
  const restartEmbeddedServer = useAppStore((s) => s.restartEmbeddedServer);
  const { remoteAgents } = useProjectedAgents();

  const existing = meta.serverId ? servers.find(({ id }) => id === meta.serverId) : undefined;
  // A copy of one with a password, which it has to be given (#6028, F-4).
  const original = meta.copyOf ? servers.find(({ id }) => id === meta.copyOf) : undefined;
  const saved = savedSignIn(existing);
  const schema = useMemo(() => fileServerSchema(saved), [saved]);
  // The ports the services of this computer are set to.
  const { usedPorts } = useServiceContext(false);
  const free = (port: number) => freePort(port, { usedPorts });
  /** What it starts with, before anything is typed. */
  const untouched = (): FileServerForm => {
    if (existing) return formOf(existing);
    return original
      ? {
          ...formOf(original),
          name: tf("server.editor.copyName", { name: original.name }),
          autoStart: false,
        }
      : meta.folder
        ? shareForm(meta.serverType ?? "http", meta.folder, free)
        : newForm(meta.serverType ?? "http", free);
  };
  // Unsaved values carried in from another window by "Move tabs" (#4500).
  const carried = useCarriedFormDraft<FileServerForm>(tabId, "server-editor");
  const {
    form: { getValues, setValue, reset },
    draft: form,
    errors: allErrors,
    canSave,
  } = useZodEditorForm<FileServerForm>({
    schema,
    defaultValues: (meta.serverId && !existing ? null : carried) ?? untouched(),
  });
  // Errors show once the user edited a field and left it, or tried to save (#5917).
  const { shown: errors, rootProps, revealAndFocus } = useRevealOnSave(allErrors, form);

  const [baseline, setBaseline] = useState(() => draftKey(untouched()));
  // A server that is published again (its state, its traffic) must not reset what
  // the user typed: it is loaded once, when it is there.
  const loadedId = useRef(existing?.id);
  useEffect(() => {
    if (!existing || loadedId.current === existing.id) return;
    loadedId.current = existing.id;
    const loaded = formOf(existing);
    reset(carried ?? loaded);
    setBaseline(draftKey(loaded));
  }, [existing, carried, reset]);

  // Named after its folder while Name is blank, unique among the other services,
  // as a connection is named after its target (#6646, #10150).
  const existingId = existing?.id;
  const takenNames = useMemo(
    () =>
      takenNameSet([
        ...servers.filter((other) => other.id !== existingId).map((other) => other.name),
        ...tunnels.map((tunnel) => tunnel.name),
      ]),
    [servers, tunnels, existingId]
  );
  const { suggestedName, nameIsDerived, name } = useDerivedName(
    form.name,
    folderName(form.rootDirectory),
    takenNames
  );

  const isDirty = draftKey(form) !== baseline;
  const tab = useEditorTab(tabId, isDirty);
  // A typed password is kept only within this window (#9250). The zoom overlay
  // closing hands its draft back to this editor.
  useFormDraftProvider<FileServerForm>(
    tabId,
    ({ keepSecrets }) => {
      if (!isDirty) return null;
      const { values, cleared } = prepareDraftSecrets(getValues(), keepSecrets);
      return {
        kind: "server-editor",
        values: values as unknown as Record<string, unknown>,
        ...(cleared.length > 0 ? { clearedSecrets: cleared } : {}),
      };
    },
    { kind: "server-editor", apply: (values) => reset(values) }
  );

  const agentName = isAgentHost(form.host)
    ? remoteAgents.find((agent) => agent.id === (isAgentHost(form.host) ? form.host.agentId : ""))
        ?.name
    : undefined;
  const onAgent = isAgentHost(form.host);
  const active = isServiceActive(serverServiceState(existing && states[existing.id]?.status));
  // Saved changes it does not run with yet (#6774).
  const restartPending = !!existing && !!states[existing.id]?.restartPending;
  const moves = existing !== undefined && !sameHost(form.host, hostChoice(existing.host));
  // While it runs, an unchanged draft never restarts it (#7873).
  // Moved to another machine, it is stopped: then the start mode is the note.
  const whileRunning = runningFooter(active && !moves, isDirty, restartPending);

  // ── What it is for ─────────────────────────────────────────────────────────
  const [choosing, setChoosing] = useState(false);
  // Whether who can open it is still what a new server of this kind starts with.
  // A share asks who from the start: no preset to follow the kind.
  const [presetWho, setPresetWho] = useState(!existing && !original && !meta.folder);
  const changeType = (type: ServerType) => {
    const next = withType(getValues(), type, presetWho, free);
    for (const [key, value] of Object.entries(next)) {
      setValue(key as keyof FileServerForm, value as never);
    }
  };

  // ── The folder ─────────────────────────────────────────────────────────────
  const chooseFolder = async () => {
    const picked = await openFolderDialog({ directory: true, multiple: false });
    if (typeof picked !== "string") return;
    setValue("rootDirectory", picked);
  };
  const folderRef = useRef<HTMLInputElement>(null);
  useEffect(() => folderRef.current?.focus(), []);
  // A step that opened it at one part goes there instead (#10161).
  useServiceFieldFocus(existing?.id, rootProps.ref, PART_SELECTORS);

  // ── Who can open it ────────────────────────────────────────────────────────
  const whoLabels = onAgent
    ? {
        here: t("server.editor.who.there"),
        network: t("server.editor.who.anyoneThere"),
        address: t("server.editor.who.one.there"),
      }
    : {
        here: t("server.editor.who.here"),
        network: t(
          form.serverType === "tftp" ? "server.editor.who.devices" : "server.editor.who.network"
        ),
        address: t("server.editor.who.one.here"),
      };
  const warning = openWarning(form);

  // The agent machine's own addresses (#6086): chosen from, and the preview's.
  const hostAgent = isAgentHost(form.host)
    ? remoteAgents.find((agent) => agent.id === (isAgentHost(form.host) ? form.host.agentId : ""))
    : undefined;
  const agentAddresses = useAgentAddresses(hostAgent);
  const there = {
    addresses: agentAddresses?.known ? agentAddresses.addresses : undefined,
    note:
      agentAddresses && !agentAddresses.known
        ? tf(`server.editor.address.${agentAddresses.why}`, { agent: agentName ?? "" })
        : undefined,
  };
  const ownContext = useServiceContext(isWideBind(form.bindHost));
  const context = useMemo(
    () =>
      hostAgent && agentAddresses?.known && agentAddresses.addresses[0]
        ? {
            ...ownContext,
            agentNetworks: { [hostAgent.id]: agentAddresses.addresses[0].addr },
          }
        : ownContext,
    [ownContext, hostAgent, agentAddresses]
  );
  const taken = onAgent ? undefined : portTaken(form.port, existing?.id, context);
  // One address was chosen before it is known which: the footer asks for it (#8418).
  const [wantsAddress, setWantsAddress] = useState(false);
  const stillNeeded = canSave ? [] : missingFields(allErrors, wantsAddress);
  /** A "Still needed" link: show the errors, then go to that field. */
  const goToField = (key: string) =>
    goToServiceField(
      rootProps.ref.current,
      key === "bindHost" && wantsAddress
        ? '[data-testid="server-dialog-address"]'
        : FIELD_SELECTORS[key],
      revealAndFocus
    );
  const preview =
    form.bindHost.trim() !== "" && form.port !== ""
      ? fileServerModel(configOf(form, "", existing, true), PREVIEW, context).address
      : undefined;

  // ── Save ───────────────────────────────────────────────────────────────────
  // A restart cuts off who is connected: asked as the row's Restart asks (#7873).
  const lifecycle = useServiceLifecycleConfirm();
  // A refused Save says "Not saved." before the line, as in every editor (#8327).
  const refusedSave = useRefusedSave(canSave);
  const refuse = () => {
    refusedSave.markRefused();
    revealAndFocus();
  };
  // A refused click returns no promise: no success flash (#8325). Nor does a
  // click while it runs unchanged, which never restarts it (#7873, #8418).
  const save = (then: "close" | "run") => {
    if (canSave && whileRunning && !(then === "run" ? whileRunning.canRun : whileRunning.canSave))
      return undefined;
    return saveUnlessRefused(canSave, refuse, () => saveNow(then));
  };
  const saveNow = async (then: "close" | "run") => {
    if (then === "run" && existing && active) {
      const model = fileServerModel(existing, states[existing.id], context);
      return lifecycle.request("restart", model, () =>
        whileRunning?.onlyRestart ? restartAndClose(existing) : store(then)
      );
    }
    return store(then);
  };
  /** Restart with the saved changes it does not run with yet: nothing new to save. */
  const restartAndClose = (server: { id: string; name: string }) => {
    told("start", server.name, restartEmbeddedServer(server.id), {
      kind: "fileServer",
      id: server.id,
    }).catch((err: unknown) => {
      frontendLog("embedded_server", `Failed to restart: ${errorMessage(err)}`);
    });
    tab.close();
  };
  const store = async (then: "close" | "run") => {
    const values = getValues();
    const config = configOf(
      values,
      existing?.id ?? newId("srv"),
      existing ?? original,
      !existing || moves
    );
    config.description = normalizeItemDescription(values.description);
    // Blank, it is the folder's name, made unique (#10150).
    if (values.name.trim() === "" && suggestedName) config.name = suggestedName;
    // A new one goes into the folder whose menu made it (#9823).
    if (!existing && meta.folderId) config.folderId = meta.folderId;
    try {
      await saveEmbeddedServer(config);
      // Its row in the sidebar shows the shared just-saved mark (#8029).
      markRowSaved("services", serviceItemKey("fileServer", config.id));
    } catch (err) {
      frontendLog("embedded_server", `Failed to save file server: ${errorMessage(err)}`);
      throw err instanceof Error ? err : new Error(t("server.editor.saveFailed"));
    }
    if (then === "run") {
      // Its row says why it did not start; the toast is for a closed sidebar,
      // keyed to the server so it ends once the server runs (#6248).
      const start = (active ? restartEmbeddedServer : startEmbeddedServer)(config.id);
      told("start", config.name, start, { kind: "fileServer", id: config.id }).catch(
        (err: unknown) => {
          frontendLog("embedded_server", `Failed to start after save: ${errorMessage(err)}`);
        }
      );
    }
    tab.close();
  };
  // The bulk close dialogs save this editor as its own "Save and close" does
  // (#9148): the plain save, which closes the tab once written.
  useEditorSave(tabId, async () => {
    if (!canSave) return { saved: false, reason: SAVE_NEEDS_FIELDS };
    await store("close");
    return { saved: true };
  });

  const primaryRef = useRef<HTMLButtonElement | null>(null);
  // Save (not Save and start): Cmd/Ctrl+S clicks it (#10061).
  const saveRef = useRef<HTMLButtonElement | null>(null);
  const onKeyDown = useEditorKeyboard({
    onSubmit: () => primaryRef.current?.click(),
    onCancel: tab.cancel,
    onSave: () => saveRef.current?.click(),
  });
  // A new one is made to be used (#5810).
  const runFirst = !existing;
  const saves = whileRunning?.canSave ?? true;
  const runs = whileRunning?.canRun ?? true;
  const button = (then: "close" | "run", label: string, testId: string) => {
    const primary = (then === "run") === runFirst;
    return (
      <Button
        ref={(node: HTMLButtonElement | null) => {
          if (primary) primaryRef.current = node;
          if (then === "close") saveRef.current = node;
        }}
        variant={primary ? "primary" : "secondary"}
        onClick={() => save(then)}
        aria-disabled={!canSave || !(then === "run" ? runs : saves)}
        data-invalid={!canSave || undefined}
        tooltip={then === "close" ? saveShortcutTooltip(label) : undefined}
        data-testid={testId}
      >
        {label}
      </Button>
    );
  };
  const saveButton = button(
    "close",
    t(active ? "service.editor.saveLater" : "service.editor.save"),
    "server-dialog-save"
  );
  const runButton = button(
    "run",
    t(
      whileRunning?.onlyRestart
        ? "service.action.restart"
        : active
          ? "service.editor.saveAndRestart"
          : "service.editor.saveAndStart"
    ),
    "server-dialog-save-start"
  );

  const signIn = hasSignIn(form.serverType) && form.signIn;
  const text = (
    name: "name" | "description" | "username",
    label: string,
    more: { placeholder?: string; maxLength?: number; hint?: string } = {}
  ): ReactNode => {
    const { hint, ...input } = more;
    return (
      <Field label={label} htmlFor={`server-${name}-${tabId}`} error={errors[name]} hint={hint}>
        <Input
          id={`server-${name}-${tabId}`}
          value={form[name]}
          onChange={(e) => setValue(name, e.target.value)}
          error={Boolean(errors[name])}
          data-testid={`server-dialog-${name}`}
          {...input}
        />
      </Field>
    );
  };

  // Settings or Activity (#6028, slice 9).
  const view = useEditorView(existing?.id);
  const showIn = useEditorViews((s) => s.show);

  return (
    <ServiceEditorShell
      testId="server-editor"
      isVisible={isVisible}
      activity={
        existing ? (
          <ServiceActivityView
            kind="fileServer"
            id={existing.id}
            onEdit={(field) => showIn(existing.id, "settings", field)}
          />
        ) : undefined
      }
      view={view}
      onView={(next) => existing && showIn(existing.id, next)}
      title={
        existing
          ? existing.name
          : meta.folder
            ? tf("server.editor.share.title", { name: serverName(form) || "this folder" })
            : t(`service.new.${form.serverType}`)
      }
      subtitle={editorSubtitle(
        !existing,
        t(`service.new.${form.serverType}.technical`),
        // The hint is about the fields: Settings only, never Activity (#6259).
        active && !moves && view === "settings",
        restartPending
      )}
      onChangeType={choosing ? undefined : () => setChoosing(true)}
      rootProps={rootProps}
      onKeyDown={onKeyDown}
      note={
        // What is still needed is an info line with its icon, as in every
        // editor (#9713); a port taken is not a blocker, but not to be missed
        // beside Save either (#8418).
        stillNeeded.length > 0 ? (
          <InlineStatus
            kind="info"
            testId="server-editor-still-needed"
            message={footerNote([
              <StillNeededMessage
                key="still-needed"
                lead={refusedSave.lead}
                fields={stillNeeded}
                onGoToField={goToField}
                testIdPrefix="server-editor-still-needed-"
              />,
              portTakenShort(taken),
            ])}
          />
        ) : (
          footerNote([
            whileRunning?.note ?? startModeNote(form.autoStart && !form.temporary),
            portTakenShort(taken),
          ])
        )
      }
      actions={
        <>
          <Button variant="secondary" onClick={tab.cancel} data-testid="server-dialog-cancel">
            {t("service.action.cancel")}
          </Button>
          {runFirst ? saveButton : runButton}
          {runFirst ? runButton : saveButton}
        </>
      }
    >
      {original && (
        <p className="service-editor__hint" data-testid="server-dialog-copy-hint">
          {t("server.editor.copyHint")}
        </p>
      )}
      {choosing && (
        <div className="service-editor__group">
          <span className="service-editor__label" id={`server-type-${tabId}`}>
            {t("share.type.label")}
          </span>
          <RadioGroup
            variant="cards"
            orientation="horizontal"
            value={form.serverType}
            onValueChange={(type) => changeType(type as ServerType)}
            aria-labelledby={`server-type-${tabId}`}
            options={SHARE_TYPE_KINDS.map((type) => {
              const card = shareTypeHelp(type, form.host, agentName);
              return {
                value: type,
                label: t(`service.new.${type}`),
                description: `${t(`service.new.${type}.technical`)}. ${card.fact}`,
                help: card.lines,
                "data-testid": `server-dialog-proto-${type}`,
              };
            })}
          />
        </div>
      )}

      <Field
        label={t("server.editor.folder")}
        htmlFor={`server-folder-${tabId}`}
        error={errors.rootDirectory}
        hint={onAgent ? t("server.editor.folder.there") : undefined}
      >
        {/* A fragment: the input is wired here, not the box around it. */}
        <>
          <div className="service-editor__folder">
            <Input
              ref={folderRef}
              id={`server-folder-${tabId}`}
              value={form.rootDirectory}
              onChange={(e) => setValue("rootDirectory", e.target.value)}
              error={Boolean(errors.rootDirectory)}
              aria-invalid={Boolean(errors.rootDirectory)}
              aria-describedby={errors.rootDirectory ? `server-folder-${tabId}-error` : undefined}
              data-testid="server-dialog-root"
            />
            {!onAgent && (
              <Button
                variant="secondary"
                onClick={chooseFolder}
                data-testid="server-dialog-root-choose"
              >
                {t("server.editor.folder.choose")}
              </Button>
            )}
          </div>
        </>
      </Field>

      <div className="service-editor__row">
        <Field
          label={t("server.editor.runOn")}
          hint={active && moves ? t("service.host.moveHint") : undefined}
          data-testid="server-dialog-runloc-field"
        >
          <RunLocationSelect
            value={form.host}
            agents={remoteAgents}
            onChange={(host) => setValue("host", host)}
            aria-label={t("server.editor.runOn")}
            data-testid="server-dialog-runloc"
          />
        </Field>
        <Field
          label={t("server.editor.port")}
          htmlFor={`server-port-${tabId}`}
          error={errors.port}
          className="service-editor__port"
        >
          <NumberInput
            id={`server-port-${tabId}`}
            min={1}
            max={65535}
            value={form.port}
            onValueChange={(port) => setValue("port", port)}
            error={Boolean(errors.port)}
            data-testid="server-dialog-port"
          />
        </Field>
      </div>

      {taken && (
        <PortTakenNote
          testId="server-dialog"
          taken={taken}
          onUse={(port) => setValue("port", port)}
        />
      )}
      <PrivilegedPortNote testId="server-dialog" port={form.port} onThisComputer={!onAgent} />
      {form.serverType === "tftp" && (
        <p className="service-editor__hint" data-testid="server-dialog-tftp-port">
          {tftpPortNote(form.port, onAgent)}
        </p>
      )}

      <WhoCanOpen
        testId="server-dialog"
        id={`server-${tabId}`}
        bind={form.bindHost}
        onBind={(bind) => {
          setPresetWho(false);
          setValue("bindHost", bind);
        }}
        labels={whoLabels}
        here="127.0.0.1"
        onThisComputer={!onAgent}
        there={onAgent ? there : undefined}
        error={errors.bindHost}
        onWantsAddress={setWantsAddress}
      />
      {warning.length > 0 && (
        <ServiceEditorWarning testId="server-dialog-warning">
          {warning.join(" ")}
        </ServiceEditorWarning>
      )}
      {preview && (
        <p className="service-editor__sentence" data-testid="server-dialog-address-preview">
          {preview.copy ? (
            <>
              {t("server.editor.address")}{" "}
              <code>
                <BreakableToken text={preview.copy} />
              </code>{" "}
              · <BreakableToken text={preview.reach} />
            </>
          ) : (
            preview.reach
          )}
        </p>
      )}

      <div className="service-editor__group">
        <span className="service-editor__label" id={`server-can-${tabId}`}>
          {t("server.editor.can")}
        </span>
        {hasUploads(form.serverType) ? (
          <RadioGroup
            value={form.readOnly ? "download" : "upload"}
            onValueChange={(can) => setValue("readOnly", can === "download")}
            aria-labelledby={`server-can-${tabId}`}
            options={[
              {
                value: "download",
                label: t("server.editor.can.download"),
                "data-testid": "server-dialog-can-download",
              },
              {
                value: "upload",
                label: t("server.editor.can.upload"),
                "data-testid": "server-dialog-can-upload",
              },
            ]}
          />
        ) : (
          <label className="service-editor__check">
            <Checkbox
              checked={form.directoryListing}
              onCheckedChange={(checked) => setValue("directoryListing", checked === true)}
              aria-label={t("server.editor.listing")}
              data-testid="server-dialog-dirlisting"
            />
            <span>{t("server.editor.listing")}</span>
          </label>
        )}
        {hasSignIn(form.serverType) && (
          <label className="service-editor__check">
            <Checkbox
              checked={form.signIn}
              onCheckedChange={(checked) => setValue("signIn", checked === true)}
              aria-label={t("server.editor.askPassword")}
              data-testid="server-dialog-signin"
            />
            <span>{t("server.editor.askPassword")}</span>
          </label>
        )}
        {signIn && (
          <div className="service-editor__row service-editor__indent">
            {text("username", t("server.editor.username"))}
            <Field
              label={t("server.editor.password")}
              htmlFor={`server-password-${tabId}`}
              error={errors.password}
            >
              <PasswordInput
                id={`server-password-${tabId}`}
                value={form.password}
                placeholder={
                  saved === form.serverType ? t("server.editor.password.saved") : undefined
                }
                onChange={(e) => setValue("password", e.target.value)}
                aria-invalid={Boolean(errors.password)}
                data-testid="server-dialog-password"
              />
            </Field>
          </div>
        )}
      </div>

      {text("name", t("server.editor.name"), {
        placeholder: suggestedName || t("server.editor.name.placeholder"),
        hint: nameIsDerived && suggestedName && !errors.name ? DERIVED_NAME_FOLDER_HINT : undefined,
      })}
      {text("description", t("server.editor.description"), {
        placeholder: t("server.editor.description.placeholder"),
        maxLength: ITEM_DESCRIPTION_MAX_LENGTH,
      })}

      {/* One "Start" group, the tunnel editor's (#8790). */}
      <StartGroup testId="server-dialog-start">
        {(form.temporary || !existing) && (
          <StartCheck
            label={t("server.editor.temporary")}
            checked={form.temporary}
            onChange={(checked) => setValue("temporary", checked)}
            testId="server-dialog-temporary"
          />
        )}
        {!form.temporary && (
          <StartCheck
            label={t("server.editor.autoStart")}
            checked={form.autoStart}
            onChange={(checked) => setValue("autoStart", checked)}
            testId="server-dialog-autostart"
          />
        )}
      </StartGroup>

      <ConfirmDialog
        {...lifecycle.dialogProps}
        variant="danger"
        confirmVariant="danger"
        testIdBase="confirm-service-lifecycle"
        data-testid="confirm-service-lifecycle-dialog"
      />
      <UnsavedChangesDialog
        open={tab.asking}
        subject="file server"
        name={name.trim() || undefined}
        note={active ? t("service.editor.unsavedRunning") : undefined}
        onCancel={tab.stopAsking}
        onJustClose={() => {
          tab.stopAsking();
          tab.close();
        }}
        onSaveAndClose={async () => {
          // Nothing can be saved yet (#8893): leave the prompt and go to the
          // problem, as the connection editor does (#8886).
          if (!canSave) return leaveUnsavedDialog(tab.stopAsking, refuse);
          await save("close");
          tab.stopAsking();
        }}
        saveBlocked={unsavedSaveBlocked(stillNeeded, (key) =>
          leaveUnsavedDialog(tab.stopAsking, () => {
            refusedSave.markRefused();
            goToField(key);
          })
        )}
      />
    </ServiceEditorShell>
  );
}
