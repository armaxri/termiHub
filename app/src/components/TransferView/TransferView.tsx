import { useCallback, useEffect, useMemo, useState } from "react";
import { DndContext, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { ReleaseScopedPointerSensor } from "@/utils/releaseScopedPointerSensor";
import { Plus } from "lucide-react";
import { Button, ConfirmDialog, Select, TOAST_AVOID_PROPS, toast } from "@/components/ui";
import { TransferEntryRow } from "@/components/TransferQueue";
import { useTransferControls } from "@/hooks/useTransferControls";
import { sessionSupportsTransferQueue } from "@/services/api";
import {
  copyBetweenPanes,
  probeKeepsRawNames,
  type PaneCopyRequest,
  type PaneSide,
} from "@/services/paneTransfer";
import { useAppStore } from "@/store/appStore";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { useGuardedConnect } from "@/hooks/useGuardedConnect";
import { useProjectedTransfers } from "@/store/useProjectedTransfers";
import type { FileEntry, SavedConnection } from "@/types/connection";
import type { TransferViewMeta } from "@/types/terminal";
import {
  caseVariantNames,
  describeEntries,
  findNameConflicts,
  localNamesIgnoreCase,
} from "@/utils/fileDragMove";
import { fileBookmarkScope, LOCAL_BOOKMARK_SCOPE } from "@/utils/fileBookmarkScope";
import { frontendLog } from "@/utils/frontendLog";
import { transferRemoteOptions } from "@/utils/transferViewRemotes";
import { TransferConnectActions, useTransferConnectChoices } from "./TransferConnectActions";
import { copyDisabledReason, TransferCopyButton, type CopyBlocker } from "./TransferCopyButton";
import { TransferPane } from "./TransferPane";
import {
  FileDragSourceProvider,
  asFileDragData,
  asFileDropData,
  fileListCollisionDetection,
} from "@/components/FileList";
import { otherPaneOnly, paneSideOf } from "./paneDrop";
import { usePaneListing } from "./usePaneListing";
import { useRestoredTransferRemote } from "./useRestoredTransferRemote";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./TransferView.css";

/** Props for {@link TransferView}. */
export interface TransferViewProps {
  /** The view's own tab, so a chosen remote is recorded for saving (#7071). */
  tabId?: string;
  meta: TransferViewMeta;
  isVisible: boolean;
}

/** A copy waiting for the user to confirm replacing existing items. */
interface PendingCopy {
  request: PaneCopyRequest;
  conflicts: string[];
}

/** Whether `sessionId` drives the transfer queue; `false` until the probe resolves. */
function useQueueCapable(sessionId: string | null): boolean {
  const [capable, setCapable] = useState(false);
  useEffect(() => {
    setCapable(false);
    if (!sessionId) return;
    let cancelled = false;
    sessionSupportsTransferQueue(sessionId)
      .then((supported) => {
        if (!cancelled) setCapable(supported);
      })
      .catch(() => {
        if (!cancelled) setCapable(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);
  return capable;
}

/** The pointer sensor's options, one object for every render: dnd-kit memoises a sensor on its
 * options' identity, so inline options re-render every draggable (#6623). */
const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 4 } };

/**
 * The dual-pane local ↔ remote transfer view (#3558). The local disk
 * on the left, one remote session on the right; copy between them with the
 * arrow buttons, F5 in a focused list, or by dragging rows onto the other pane.
 * Copies run through the transfer queue (progress, pause, cancel, retry shown
 * below the panes) and refresh the destination when they finish.
 */
export function TransferView({ tabId, meta, isVisible }: TransferViewProps) {
  const tabContent = useAppStore((s) => s.tabContent);
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  const removeTransfer = useAppStore((s) => s.removeTransfer);
  const setTransferViewRemote = useAppStore((s) => s.setTransferViewRemote);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const { remoteAgents } = useProjectedAgents();
  const { queue } = useProjectedTransfers();
  const { handlePause, handleResume, handleCancel, handleRetry } = useTransferControls();

  const options = useMemo(
    () => transferRemoteOptions(Object.values(tabContent), connectionTypes, remoteAgents),
    [tabContent, connectionTypes, remoteAgents]
  );
  const [remoteTabId, setRemoteTabId] = useState<string | null>(meta.remoteTabId);
  const remote = options.find((o) => o.tabId === remoteTabId) ?? null;
  // Pair with a remote, and record it so the pairing is saved by its saved
  // connection (#7071).
  const chooseRemote = useCallback(
    (next: string | null) => {
      setRemoteTabId(next);
      if (tabId) setTransferViewRemote(tabId, next);
    },
    [tabId, setTransferViewRemote]
  );
  // The saved connection the user connected from the empty remote pane
  // (#7328): the pane waits for it like a restored view for its own.
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const connectChoices = useTransferConnectChoices();
  // A restored view waits for its saved connection and pairs with a connected
  // session of it once one is up (#7071); it never opens a connection itself.
  const waitingFor = remote ? null : (connectingId ?? meta.remoteConnectionId ?? null);
  const pairWith = useRestoredTransferRemote(waitingFor, options, tabContent);
  useEffect(() => {
    if (pairWith) chooseRemote(pairWith);
  }, [pairWith, chooseRemote]);
  const waitingConnection = waitingFor
    ? currentConnectionsView().connections.find((c) => c.id === waitingFor)
    : undefined;
  // The sidebar's guarded connect, so the insecure-FTP warning still shows.
  const { connect, dialog: connectDialog } = useGuardedConnect();
  // Connect from the empty pane. Only a connect that opened a tab is waited
  // for: backing out of a prompt leaves the choices in place.
  const connectAndPair = useCallback(
    (connection: SavedConnection) => void connect(connection, () => setConnectingId(connection.id)),
    [connect]
  );
  const sessionId = remote?.sessionId ?? null;
  // The remote pane's bookmarks are the remote tab's list — the same scope the
  // sidebar file browser uses for that tab (#3562).
  const remoteTab = remote ? tabContent[remote.tabId] : null;
  const remoteBookmarkScope = useMemo(() => fileBookmarkScope("session", remoteTab), [remoteTab]);
  const queueCapable = useQueueCapable(sessionId);

  const local = usePaneListing("local", null, meta.localPath);
  const remoteListing = usePaneListing("remote", sessionId, meta.remotePath);
  const [localSelected, setLocalSelected] = useState<ReadonlySet<string>>(new Set());
  const [remoteSelected, setRemoteSelected] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<PendingCopy | null>(null);
  const [running, setRunning] = useState(0);

  const run = useCallback(
    async (request: PaneCopyRequest) => {
      const dest = request.from === "local" ? remoteListing : local;
      setRunning((n) => n + 1);
      try {
        await copyBetweenPanes(request);
      } finally {
        setRunning((n) => n - 1);
        void dest.refresh();
      }
    },
    [local, remoteListing]
  );

  /**
   * Copy `entries` out of the `from` pane into `destDir` (the other pane's
   * folder by default, or a folder row dropped on, #6643), asking first when
   * names clash there.
   */
  const requestCopy = useCallback(
    async (from: PaneSide, entries: FileEntry[], destDir?: string) => {
      if (!sessionId || entries.length === 0) return;
      const dest = from === "local" ? remoteListing : local;
      const target = destDir ?? dest.path;
      if (!target) return;
      // An upload keeps a name that is not valid UTF-8 onto a session that
      // holds names as bytes (an agent host, #7853).
      const rawNames = from === "local" && (await probeKeepsRawNames(sessionId));
      let request: PaneCopyRequest = {
        from,
        entries,
        destDir: target,
        remote: { sessionId, queueCapable, rawNames },
      };
      frontendLog(
        "transfer_view",
        `copy ${describeEntries(entries)} ${from} → ${target} (queue: ${queueCapable})`
      );
      let existing: FileEntry[];
      try {
        existing = target === dest.path ? dest.entries : await dest.ops.list(target);
      } catch (err) {
        toast.failure({ title: `Couldn't open ${target}`, reason: err });
        return;
      }
      const existingNames = existing.map((e) => e.name);
      // This computer's folders may compare names without case (#7728):
      // Readme.md would replace README.md there.
      const ignoreCase = from === "remote" && localNamesIgnoreCase();
      const conflicts = findNameConflicts(entries, existingNames, ignoreCase);
      if (conflicts.length > 0) {
        const destNames = ignoreCase ? caseVariantNames(entries, existingNames) : {};
        if (Object.keys(destNames).length > 0) request = { ...request, destNames };
        setPending({ request, conflicts });
        return;
      }
      void run(request);
    },
    [sessionId, queueCapable, local, remoteListing, run]
  );

  const selectionOf = (side: PaneSide): FileEntry[] => {
    const listing = side === "local" ? local : remoteListing;
    const selected = side === "local" ? localSelected : remoteSelected;
    return listing.entries.filter((e) => selected.has(e.path));
  };

  const sensors = useSensors(useSensor(ReleaseScopedPointerSensor, POINTER_SENSOR_OPTIONS));
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const drag = asFileDragData(event.active.data.current);
      const drop = asFileDropData(event.over?.data.current);
      const from = paneSideOf(drag?.origin);
      if (!drag || !drop || !from || drag.origin === drop.origin) return;
      void requestCopy(from, drag.entries, drop.destDir || undefined);
    },
    [requestCopy]
  );

  const connected = sessionId !== null;
  const transfers = sessionId ? Object.values(queue).filter((t) => t.sessionId === sessionId) : [];
  const localToRemote = selectionOf("local");
  const remoteToLocal = selectionOf("remote");
  // Why the arrows are off while the remote pane has no target (#7547).
  const blocker: CopyBlocker = connected
    ? { kind: "none" }
    : waitingFor
      ? { kind: "waiting", name: waitingConnection?.name ?? "its connection" }
      : options.length > 0
        ? { kind: "choose-remote" }
        : { kind: "no-remote-open" };

  const remotePicker = (
    <Select
      value={remote ? remote.tabId : undefined}
      onChange={chooseRemote}
      options={options.map((o) => ({ value: o.tabId, label: o.title }))}
      placeholder={options.length > 0 ? "Choose a connection" : "No remote connection open"}
      disabled={options.length === 0}
      aria-label="Remote connection"
      data-testid="transfer-view-remote-picker"
    />
  );

  return (
    <div
      className="transfer-view"
      hidden={!isVisible}
      aria-busy={running > 0}
      data-testid="transfer-view"
    >
      <DndContext
        sensors={sensors}
        collisionDetection={fileListCollisionDetection}
        onDragEnd={handleDragEnd}
      >
        <FileDragSourceProvider judge={otherPaneOnly}>
          <div className="transfer-view__panes">
            <TransferPane
              side="local"
              title="Local"
              listing={local}
              onSelectionChange={setLocalSelected}
              onCopy={(entries) => void requestCopy("local", entries)}
              canCopy={connected}
              bookmarkScope={LOCAL_BOOKMARK_SCOPE}
            />
            <div className="transfer-view__actions" role="group" aria-label="Copy between panes">
              <TransferCopyButton
                from="local"
                disabledReason={copyDisabledReason("local", blocker, localToRemote.length)}
                onCopy={() => void requestCopy("local", localToRemote)}
              />
              <TransferCopyButton
                from="remote"
                disabledReason={copyDisabledReason("remote", blocker, remoteToLocal.length)}
                onCopy={() => void requestCopy("remote", remoteToLocal)}
              />
            </div>
            <TransferPane
              side="remote"
              title={remote?.title ?? "Remote"}
              listing={remoteListing}
              onSelectionChange={setRemoteSelected}
              onCopy={(entries) => void requestCopy("remote", entries)}
              canCopy={connected}
              headerControls={remotePicker}
              bookmarkScope={remoteBookmarkScope}
              placeholder={
                connected ? undefined : waitingFor ? (
                  <span data-testid="transfer-view-waiting-remote">
                    {`Waiting for ${waitingConnection?.name ?? "its connection"} to connect.`}
                  </span>
                ) : (
                  <span data-testid="transfer-view-no-remote">
                    {options.length > 0
                      ? "Choose a remote connection to browse."
                      : connectChoices.length > 0
                        ? "Connect a saved connection to browse it here."
                        : "Open an SSH, SFTP, FTP, Docker or agent connection to browse it here."}
                  </span>
                )
              }
              placeholderAction={
                !connected && waitingConnection ? (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void connect(waitingConnection)}
                    data-testid="transfer-view-connect-remote"
                  >
                    Connect
                  </Button>
                ) : !connected &&
                  !waitingFor &&
                  options.length === 0 &&
                  connectChoices.length > 0 ? (
                  <TransferConnectActions choices={connectChoices} onConnect={connectAndPair} />
                ) : !connected && !waitingFor && options.length === 0 ? (
                  // Nothing open and nothing saved to browse: start one (#7547).
                  // Secondary: the sidebar's empty state holds the window's primary.
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Plus size={ICON_SIZE.sm} />}
                    onClick={() => openConnectionEditorTab("new")}
                    data-testid="transfer-view-new-connection"
                  >
                    New connection…
                  </Button>
                ) : undefined
              }
            />
          </div>
        </FileDragSourceProvider>
      </DndContext>
      {transfers.length > 0 && (
        // A toast keep-clear zone like the Transfers panel (#6277): the stack
        // lifted above that panel otherwise lands on these rows' Cancel buttons.
        <div
          className="transfer-view__transfers"
          data-testid="transfer-view-transfers"
          {...TOAST_AVOID_PROPS}
        >
          {transfers.map((t) => (
            <TransferEntryRow
              key={t.id}
              entry={t}
              compact
              onPause={handlePause}
              onResume={handleResume}
              onCancel={handleCancel}
              onRetry={handleRetry}
              onRemove={removeTransfer}
            />
          ))}
        </div>
      )}
      <ConfirmDialog
        open={pending !== null}
        variant="warn"
        title="Replace existing items?"
        message={
          pending
            ? `${pending.conflicts.join(", ")} already exist${
                pending.conflicts.length === 1 ? "s" : ""
              } in ${pending.request.destDir}. Copying replaces ${
                pending.conflicts.length === 1 ? "it" : "them"
              }.`
            : null
        }
        confirmLabel="Replace"
        onConfirm={() => {
          const request = pending?.request;
          setPending(null);
          // Only a confirmed Replace may write over a file (#7734).
          if (request) void run({ ...request, overwrite: true });
        }}
        onCancel={() => setPending(null)}
        testIdBase="transfer-view-replace"
        data-testid="transfer-view-replace-dialog"
      />
      {connectDialog}
    </div>
  );
}
