import { t, tf } from "@/i18n/catalog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { Button, ConfirmDialog, ListEmptyState, toast } from "@/components/ui";
import { DeleteMenuItem, EditMenuItem } from "@/components/ui/RowMenuItems";
import type { AgentsView } from "@/store/agentsBridge";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useFlatRovingNav, type FlatRovingItemProps } from "@/hooks/useFlatRovingNav";
import { forgetSavedSecrets, listSavedSecretOwners } from "@/services/savedSecrets";
import type { SavedSecretKind } from "@/types/generated/SavedSecretKind";
import type { SavedSecretOwner } from "@/types/generated/SavedSecretOwner";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { ClearDataButton } from "./ClearDataButton";
import "./CredentialVault.css";
import { quoteName } from "@/utils/joinWords";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
import { CredentialListRow } from "./CredentialListRow";

const KIND_LABELS: Record<SavedSecretKind, string> = {
  password: "Password",
  keyPassphrase: "Key passphrase",
  sudoPassword: "Sudo password",
  field: "Other secrets",
};

/** "Password · Key passphrase" for one owner's saved kinds. */
export function savedKindsLabel(kinds: readonly SavedSecretKind[]): string {
  return kinds.map((k) => KIND_LABELS[k]).join(" · ");
}

/** "Saved for 1 connection" / "Saved for 3 connections". */
export function savedForLabel(count: number): string {
  return `Saved for ${count} connection${count === 1 ? "" : "s"}`;
}

/** Owner-id prefixes the backend stores secrets under (see `credential_scope.rs` & co.). */
const CONNECTION_FILE_PREFIX = "connection-file:";
const EMBEDDED_SERVER_PREFIX = "embedded-server:";
const AGENT_GRAPHICAL_PREFIX = "agent-graphical:";

/** What a row's "Edit connection…" opens. */
export type SavedSecretOpenTarget =
  | { kind: "connection"; id: string }
  | { kind: "agentDefinition"; agentId: string; id: string };

/** What termiHub knows of its connections and agents, to name and open owners. */
export interface SavedSecretOwnerLookup {
  connections: readonly { id: string; name: string }[];
  agents: AgentsView;
}

/**
 * One listed owner, resolved: a connection (or agent, server, …) still in use,
 * or a leftover that nothing termiHub knows owns any more (#9321).
 */
export type ResolvedSavedSecretOwner =
  | { kind: "inUse"; owner: SavedSecretOwner; name: string; open: SavedSecretOpenTarget | null }
  | { kind: "leftover"; owner: SavedSecretOwner; origin: string; shortId: string };

type InUseOwner = Extract<ResolvedSavedSecretOwner, { kind: "inUse" }>;
type LeftoverOwner = Extract<ResolvedSavedSecretOwner, { kind: "leftover" }>;

/** `"<a>:<b>"` → `["<a>", "<b>"]`, split at the first colon. */
function splitFirst(rest: string): [string, string] {
  const at = rest.indexOf(":");
  return at < 0 ? [rest, ""] : [rest.slice(0, at), rest.slice(at + 1)];
}

/** The readable tail of an owner id: its last part, cut to 8 characters. */
export function ownerShortId(ownerId: string): string {
  const tail = ownerId.slice(ownerId.lastIndexOf(":") + 1) || ownerId;
  return tail.slice(0, 8);
}

/** What a leftover owner id was, from its prefix: never from a secret. */
export function leftoverOrigin(ownerId: string): string {
  if (ownerId.startsWith(CONNECTION_FILE_PREFIX)) {
    return t("savedPasswords.connections.origin.connectionFile");
  }
  if (ownerId.startsWith(EMBEDDED_SERVER_PREFIX)) {
    return t("savedPasswords.connections.origin.embeddedServer");
  }
  return t("savedPasswords.connections.origin.deletedConnection");
}

/**
 * Name an owner and find what opens it (#9321). The backend's name wins; the
 * live connections and agents add the editor to open, and name an owner the
 * backend could not (a legacy bare id of a file connection, a remote desktop
 * saved under an agent). A remote desktop's secret under an agent this window
 * does not know is never called a leftover: the agent list may not be loaded,
 * and Forget all must not take a secret still in use.
 */
export function resolveSavedSecretOwner(
  owner: SavedSecretOwner,
  lookup: SavedSecretOwnerLookup
): ResolvedSavedSecretOwner {
  const { ownerId } = owner;
  const connection = (id: string) => lookup.connections.find((c) => c.id === id);
  const agent = (id: string) => lookup.agents.remoteAgents.find((a) => a.id === id);

  if (ownerId.startsWith(AGENT_GRAPHICAL_PREFIX)) {
    const [agentId, defId] = splitFirst(ownerId.slice(AGENT_GRAPHICAL_PREFIX.length));
    const host = agent(agentId);
    const def = host ? lookup.agents.agentDefinitions[agentId]?.find((d) => d.id === defId) : null;
    const name =
      owner.name ??
      (host && def
        ? `${def.name} (${host.name})`
        : t("savedPasswords.connections.origin.agentRemoteDesktop"));
    const open: SavedSecretOpenTarget | null =
      host && def ? { kind: "agentDefinition", agentId, id: defId } : null;
    return { kind: "inUse", owner, name, open };
  }

  let target: { id: string; name: string } | undefined;
  if (ownerId.startsWith(CONNECTION_FILE_PREFIX)) {
    const [, connectionId] = splitFirst(ownerId.slice(CONNECTION_FILE_PREFIX.length));
    target = connectionId ? connection(connectionId) : undefined;
  } else {
    target = connection(ownerId) ?? agent(ownerId);
  }
  if (target) {
    return {
      kind: "inUse",
      owner,
      name: owner.name ?? target.name,
      open: { kind: "connection", id: target.id },
    };
  }
  if (owner.name !== null) return { kind: "inUse", owner, name: owner.name, open: null };
  return {
    kind: "leftover",
    owner,
    origin: leftoverOrigin(ownerId),
    shortId: ownerShortId(ownerId),
  };
}

/** The row's name: an in-use owner's name, or what a leftover was. */
function rowName(resolved: ResolvedSavedSecretOwner): string {
  return resolved.kind === "inUse" ? resolved.name : resolved.origin;
}

/** The confirm title of Forget all, naming the count. */
export function forgetAllTitle(count: number): string {
  return count === 1
    ? t("savedPasswords.connections.leftovers.confirmTitle.one")
    : tf("savedPasswords.connections.leftovers.confirmTitle.many", { count });
}

/** Which of the two lists a row is in, and where. */
interface RowPlace {
  group: "inUse" | "leftovers";
  index: number;
}

/** The row whose Forget waits on its confirm, and where it was. */
interface PendingForget extends RowPlace {
  resolved: ResolvedSavedSecretOwner;
}

/** What the list shows: loading, the store refused to list (locked), or the owners. */
type ListState =
  | { kind: "loading" }
  | { kind: "locked" }
  | { kind: "ready"; owners: SavedSecretOwner[] };

/**
 * Settings ▸ Passwords list of every connection with a saved password, key
 * passphrase or other secret (#6965), each with Forget. It is built from the
 * store's key names, never from values, so showing it raises no OS keychain
 * prompt. Shared credentials have their own section and are not listed here.
 *
 * Owners nothing termiHub knows any more are grouped at the end under "Not
 * used by any connection (N)" with one Forget all (#9321); a row whose
 * connection exists opens it in the editor.
 */
export function SavedConnectionSecretsSettings() {
  const credentialStoreStatus = useAppStore((s) => s.credentialStoreStatus);
  const requestUnlock = useAppStore((s) => s.requestUnlock);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const openAgentDefinitionEditorTab = useAppStore((s) => s.openAgentDefinitionEditorTab);
  const { connections } = useProjectedConnections();
  const agents = useProjectedAgents();
  const [list, setList] = useState<ListState>({ kind: "loading" });
  const [pendingForget, setPendingForget] = useState<PendingForget | null>(null);
  // Where focus goes once a forgotten row has left its list (#9758).
  const refocusRef = useRef<(RowPlace & { listBefore: ListState }) | null>(null);
  const [pendingForgetAll, setPendingForgetAll] = useState(false);
  const [reload, setReload] = useState(0);

  const mode = credentialStoreStatus?.mode;
  const status = credentialStoreStatus?.status;
  const storageOff = mode === undefined || mode === "none";

  useEffect(() => {
    if (storageOff) return;
    let cancelled = false;
    listSavedSecretOwners()
      .then((owners) => {
        if (cancelled) return;
        setList(owners ? { kind: "ready", owners } : { kind: "locked" });
      })
      .catch((err: unknown) => {
        frontendLog("settings", `Saved secret list unavailable: ${errorMessage(err)}`);
        if (!cancelled) setList({ kind: "locked" });
      });
    return () => {
      cancelled = true;
    };
    // `status` re-reads after an unlock (or a lock).
  }, [storageOff, mode, status, reload]);

  const { inUse, leftovers } = useMemo(() => {
    const owners = list.kind === "ready" ? list.owners : [];
    const resolved = owners.map((o) => resolveSavedSecretOwner(o, { connections, agents }));
    return {
      inUse: resolved.filter((r): r is InUseOwner => r.kind === "inUse"),
      leftovers: resolved.filter((r): r is LeftoverOwner => r.kind === "leftover"),
    };
  }, [list, connections, agents]);

  const openOwner = useCallback(
    (target: SavedSecretOpenTarget) => {
      if (target.kind === "agentDefinition")
        openAgentDefinitionEditorTab(target.agentId, target.id);
      else openConnectionEditorTab(target.id);
    },
    [openConnectionEditorTab, openAgentDefinitionEditorTab]
  );

  // Each list is one Tab stop with the keys of every saved-item list (#9758),
  // as Shared credentials: arrows, Home/End, Enter opens, Delete forgets.
  const inUseNav = useFlatRovingNav<InUseOwner, HTMLLIElement>(
    inUse,
    (r) => r.name,
    (r) => r.open && openOwner(r.open),
    { onDelete: (r, index) => setPendingForget({ resolved: r, group: "inUse", index }) }
  );
  const leftoverNav = useFlatRovingNav<LeftoverOwner, HTMLLIElement>(
    leftovers,
    (r) => r.origin,
    // A leftover has nothing to open: Forget is all it offers.
    () => {},
    { onDelete: (r, index) => setPendingForget({ resolved: r, group: "leftovers", index }) }
  );

  // After a Forget the next row takes focus (the one before at the end), or
  // the other list's first row when its list emptied.
  useEffect(() => {
    const place = refocusRef.current;
    // Wait for the list read after the Forget, not the one it was on.
    if (!place || list === place.listBefore || list.kind !== "ready") return;
    refocusRef.current = null;
    const groups = { inUse: [inUse, inUseNav], leftovers: [leftovers, leftoverNav] } as const;
    const [rows, nav] = groups[place.group];
    const [otherRows, otherNav] = groups[place.group === "inUse" ? "leftovers" : "inUse"];
    if (rows.length > 0) nav.focusRow(Math.min(place.index, rows.length - 1));
    else if (otherRows.length > 0) otherNav.focusRow(0);
  }, [list, inUse, leftovers, inUseNav, leftoverNav]);

  const confirmForget = useCallback(async () => {
    if (!pendingForget) return;
    const { resolved, group, index } = pendingForget;
    setPendingForget(null);
    refocusRef.current = { group, index, listBefore: list };
    try {
      await forgetSavedSecrets(resolved.owner.ownerId);
    } catch (err) {
      toast.failure({
        title: `Couldn't forget the saved secrets of ${quoteName(rowName(resolved))}`,
        reason: err,
      });
    }
    // The row leaves the list: that is the feedback (#5859).
    setReload((n) => n + 1);
  }, [pendingForget, list]);

  const confirmForgetAll = useCallback(async () => {
    setPendingForgetAll(false);
    // Removing a secret cannot be undone (its value is never read back), so
    // the confirm says so instead of offering Undo.
    const failures: unknown[] = [];
    for (const leftover of leftovers) {
      try {
        await forgetSavedSecrets(leftover.owner.ownerId);
      } catch (err) {
        failures.push(err);
      }
    }
    if (failures.length > 0) {
      toast.failure({
        title: tf("savedPasswords.connections.leftovers.failed", { count: failures.length }),
        reason: failures[0],
      });
    }
    // The group leaves the list: that is the feedback (#5859).
    setReload((n) => n + 1);
  }, [leftovers]);

  if (storageOff) return null;

  const total = inUse.length + leftovers.length;

  return (
    <div
      {...settingAnchorProps(settingAnchor("savedConnectionSecrets"))}
      className="settings-panel__section"
      data-testid="saved-connection-secrets"
    >
      <SettingsSectionHeading>Saved connection passwords</SettingsSectionHeading>
      {list.kind === "locked" && (
        <div data-testid="saved-connection-secrets-locked">
          <p className="settings-panel__description">{t("savedPasswords.connections.locked")}</p>
          <Button variant="secondary" size="sm" onClick={() => void requestUnlock()}>
            Unlock…
          </Button>
        </div>
      )}
      {list.kind === "ready" && total === 0 && (
        <ListEmptyState
          title="No saved passwords yet"
          hint="Connections whose password or passphrase you save when connecting are listed here."
          data-testid="saved-connection-secrets-empty"
        />
      )}
      {inUse.length > 0 && (
        <>
          <p className="settings-panel__description" data-testid="saved-connection-secrets-count">
            {savedForLabel(inUse.length)}. Forget one to be asked for it again on the next connect.
          </p>
          <ul
            role="tree"
            aria-label="Saved connection passwords"
            className="shared-credentials__list"
            data-testid="saved-connection-secrets-list"
            onKeyDown={inUseNav.onKeyDown}
          >
            {inUse.map((resolved, index) => (
              <SavedSecretRow
                key={resolved.owner.ownerId}
                resolved={resolved}
                rowProps={inUseNav.getItemProps(index)}
                onOpen={openerOf(resolved.open, openOwner)}
                onForget={() => setPendingForget({ resolved, group: "inUse", index })}
              />
            ))}
          </ul>
        </>
      )}
      {leftovers.length > 0 && (
        <div className="settings-panel__field" data-testid="saved-connection-secrets-leftovers">
          {/* The same group header as Trusted hosts' per-host group (#8648):
              a sub-section title with its one clear action beside it. */}
          <div className="settings-panel__section-header">
            <h4
              className="settings-panel__subsection-title"
              data-testid="saved-connection-secrets-leftovers-title"
            >
              {tf("savedPasswords.connections.leftovers.title", { count: leftovers.length })}
            </h4>
            <ClearDataButton
              onClick={() => setPendingForgetAll(true)}
              aria-label={tf("savedPasswords.connections.leftovers.forgetAllLabel", {
                count: leftovers.length,
              })}
              data-testid="saved-connection-secrets-forget-all"
            >
              {t("savedPasswords.connections.leftovers.forgetAll")}
            </ClearDataButton>
          </div>
          <p className="settings-panel__description">
            {t("savedPasswords.connections.leftovers.description")}
          </p>
          <ul
            role="tree"
            aria-label="Not used by any connection"
            className="shared-credentials__list"
            data-testid="saved-connection-secrets-leftovers-list"
            onKeyDown={leftoverNav.onKeyDown}
          >
            {leftovers.map((resolved, index) => (
              <SavedSecretRow
                key={resolved.owner.ownerId}
                resolved={resolved}
                rowProps={leftoverNav.getItemProps(index)}
                onOpen={null}
                onForget={() => setPendingForget({ resolved, group: "leftovers", index })}
              />
            ))}
          </ul>
        </div>
      )}
      <ConfirmDialog
        confirmVariant="danger"
        open={pendingForget !== null}
        variant="danger"
        title={`Forget the saved secrets of ${quoteName(pendingForget ? rowName(pendingForget.resolved) : "")}?`}
        message={t("savedPasswords.connections.removeMessage")}
        confirmLabel="Forget"
        confirmErrorToast={false}
        onConfirm={confirmForget}
        onCancel={() => setPendingForget(null)}
        testIdBase="saved-connection-secret-forget"
      />
      <ConfirmDialog
        confirmVariant="danger"
        open={pendingForgetAll}
        variant="danger"
        title={forgetAllTitle(leftovers.length)}
        message={t("savedPasswords.connections.leftovers.confirmMessage")}
        confirmLabel={t("savedPasswords.connections.leftovers.forgetAll")}
        confirmErrorToast={false}
        onConfirm={confirmForgetAll}
        onCancel={() => setPendingForgetAll(false)}
        testIdBase="saved-connection-secrets-forget-all"
      />
    </div>
  );
}

/** The row's open action for `target`, or `null` without one. */
function openerOf(
  target: SavedSecretOpenTarget | null,
  open: (target: SavedSecretOpenTarget) => void
): (() => void) | null {
  return target ? () => open(target) : null;
}

interface SavedSecretRowProps {
  resolved: ResolvedSavedSecretOwner;
  /** The list's roving-focus props for this row (ref included). */
  rowProps: FlatRovingItemProps<HTMLLIElement>;
  /** Opens the owner's connection in the editor; `null` when there is none. */
  onOpen: (() => void) | null;
  onForget: () => void;
}

/**
 * One owner with saved secrets, on the shared Settings ▸ Passwords row
 * (#9758): its name (a click opens its connection's editor, as Enter on the
 * row does), the kinds saved, and the shared row menu with "Edit connection…"
 * and "Forget…" (also Delete on the row). A leftover's line also carries the
 * short owner id, so two leftovers of the same kind still tell apart.
 */
function SavedSecretRow({ resolved, rowProps, onOpen, onForget }: SavedSecretRowProps) {
  const { owner } = resolved;
  const name = rowName(resolved);
  const kinds = savedKindsLabel(owner.kinds);
  const meta = resolved.kind === "leftover" ? `${kinds} · ID ${resolved.shortId}` : kinds;
  const tid = `saved-connection-secret-${owner.ownerId}`;
  const items = (
    <>
      {onOpen && (
        <EditMenuItem
          onSelect={onOpen}
          label={t("savedPasswords.connections.editItem")}
          testId={`${tid}-menu-edit`}
        />
      )}
      <DeleteMenuItem
        onSelect={onForget}
        label={t("savedPasswords.connections.forgetItem")}
        testId={`saved-connection-secret-forget-${owner.ownerId}`}
      />
    </>
  );
  return (
    <CredentialListRow
      rowProps={rowProps}
      testId={tid}
      name={name}
      meta={meta}
      items={items}
      open={
        onOpen
          ? {
              onOpen,
              label: tf("savedPasswords.connections.openLabel", { name }),
              testId: `${tid}-open`,
            }
          : undefined
      }
    />
  );
}
