import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DndContext } from "@dnd-kit/core";
import { DND_KEYBOARD_ROUTE, useDndSetup } from "@/components/ui/dndSetup";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui";
import { FileMoveConflictDialog } from "@/components/Sidebar/FileMoveConflictDialog";
import { useFileMoveTransfer, type FileWriteRequest } from "@/hooks/useFileMoveTransfer";
import { copyBatchWords, TransferBatch } from "@/hooks/transferBatch";
import { localStat, sessionSupportsTransferQueue } from "@/services/api";
import {
  copyBetweenPanes,
  probeKeepsRawNames,
  type PaneCopyRequest,
  type PaneSide,
} from "@/services/paneTransfer";
import { useAppStore } from "@/store/appStore";
import { openEditorFile } from "@/utils/showTabInWindow";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { useGuardedConnect } from "@/hooks/useGuardedConnect";
import { useLocalFileSystem } from "@/hooks/useLocalFileSystem";
import type { FileEntry, SavedConnection } from "@/types/connection";
import type { TransferViewMeta } from "@/types/terminal";
import { caseVariantNames, describeEntries, localNamesIgnoreCase } from "@/utils/fileDragMove";
import { fileBookmarkScope, LOCAL_BOOKMARK_SCOPE } from "@/utils/fileBookmarkScope";
import { frontendLog } from "@/utils/frontendLog";
import { fileBrowserHost, remoteHostLabel } from "@/utils/fileBrowserHost";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { osDropWriteRequest } from "@/utils/osFileDrop";
import { getBasename } from "@/utils/paths";
import { displayAddress } from "@/utils/rawPath";
import { transferRemoteOptions } from "@/utils/transferViewRemotes";
import { TransferConnectActions, useTransferConnectChoices } from "./TransferConnectActions";
import {
  copyDisabledReason,
  TransferCopyButton,
  type CopyAction,
  type CopyBlocker,
} from "./TransferCopyButton";
import { TransferPane } from "./TransferPane";
import { TransferRemotePicker } from "./TransferRemotePicker";
import { useDesktopFileRoutes, useRemotePaneSession } from "./useDesktopFileRoutes";
import type { TransferPaneOsDrop } from "./useTransferPaneOsDrop";
import {
  FileDragSourceProvider,
  asFileDragData,
  fileListCollisionDetection,
} from "@/components/FileList";
import { otherPaneOnly } from "./paneDrop";
import { useTransferDrag } from "./useTransferDrag";
import { usePaneListing } from "./usePaneListing";
import { useRestoredTransferRemote } from "./useRestoredTransferRemote";
import { useRemotePaneLink } from "./useRemotePaneLink";
import { refuseAgentChangeWhileReconnecting } from "@/utils/agentReconnectingGate";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./TransferView.css";

/** Props for {@link TransferView}. */
export interface TransferViewProps {
  /** The view's own tab, so a chosen remote is recorded for saving (#7071). */
  tabId?: string;
  meta: TransferViewMeta;
  isVisible: boolean;
}

/**
 * The transfer view only writes through the shared conflict engine's write
 * path (#8039); it never pastes a clipboard.
 */
const NO_PASTE = async () => {};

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

/** Why the remote pane refuses a Finder / Explorer drop while it has no session (#8999). */
const NO_REMOTE_DROP = "Choose a remote connection to upload to it.";

/**
 * A dropped local path as a pane entry (#8999), from its stat; an unreadable
 * path counts as a file of unknown size, as an upload in the File browser does.
 */
async function droppedEntry(path: string): Promise<FileEntry> {
  const fallback: FileEntry = {
    name: getBasename(path) || "upload",
    path,
    isDirectory: false,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
  };
  return withLoggedFallback(
    localStat(path),
    fallback,
    "transfer_view",
    `stat of ${path} before upload`,
    "debug"
  );
}

/** The pointer sensor's options, one object for every render: dnd-kit memoises a sensor on its
 * options' identity, so inline options re-render every draggable (#6623). */
const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 4 } };

/**
 * The dual-pane local ↔ remote transfer view (#3558). The local disk
 * on the left, one remote session on the right; copy between them with the
 * arrow buttons, F5 in a focused list, or by dragging rows onto the other pane.
 * Copies run through the transfer queue and refresh the destination when they
 * finish. Their progress, pause, cancel and retry show in the docked Transfers
 * panel, the one place transfers are listed (#8806): the view keeps no strip
 * of its own, which listed the same rows a second time in another layout.
 */
export function TransferView({ tabId, meta, isVisible }: TransferViewProps) {
  const tabContent = useAppStore((s) => s.tabContent);
  const connectionTypes = useAppStore((s) => s.connectionTypes);
  const setTransferViewRemote = useAppStore((s) => s.setTransferViewRemote);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const { remoteAgents } = useProjectedAgents();

  const tabs = useMemo(() => Object.values(tabContent), [tabContent]);
  const desktopRoutes = useDesktopFileRoutes(tabs);
  const options = useMemo(
    () => transferRemoteOptions(tabs, connectionTypes, remoteAgents, desktopRoutes),
    [tabs, connectionTypes, remoteAgents, desktopRoutes]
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
  // The picker's Saved group (#9744): every saved connection the pane can
  // browse, less the ones already open, which the Open group lists.
  const allChoices = useTransferConnectChoices(Infinity);
  const savedChoices = useMemo(() => {
    const open = new Set(options.map((o) => tabContent[o.tabId]?.connectionId).filter(Boolean));
    return allChoices.filter((c) => !open.has(c.id));
  }, [allChoices, options, tabContent]);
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
  // From the picker the pane may be paired already (#9744): it lets go of
  // that remote only once the new connection opened, so a cancelled prompt
  // leaves the pairing as it was.
  const connectAndPair = useCallback(
    (connection: SavedConnection) =>
      void connect(connection, () => {
        setConnectingId(connection.id);
        chooseRemote(null);
      }),
    [connect, chooseRemote]
  );
  // A remote desktop lists through its file side channel once it is open (#9290).
  const sessionId = useRemotePaneSession(remote);
  // The remote pane's bookmarks are the remote tab's list — the same scope the
  // sidebar file browser uses for that tab (#3562).
  const remoteTab = remote ? tabContent[remote.tabId] : null;
  const remoteConnectionType = remoteTab?.connectionType ?? null;
  // A file opens in the editor as from the sidebar File browser (#9598): a
  // local one from disk, a remote one through its session.
  const openLocalFile = useCallback((entry: FileEntry) => {
    void openEditorFile(entry.path, false);
  }, []);
  const openRemoteFile = useCallback(
    (entry: FileEntry) => {
      if (!sessionId) return;
      void openEditorFile(entry.path, true, entry.permissions, {
        sessionId,
        connectionType: remoteConnectionType ?? "remote-session",
      });
    },
    [sessionId, remoteConnectionType]
  );
  const remoteBookmarkScope = useMemo(() => fileBookmarkScope("session", remoteTab), [remoteTab]);
  const queueCapable = useQueueCapable(sessionId);

  const local = usePaneListing("local", null, meta.localPath);
  const remoteListing = usePaneListing(
    "remote",
    sessionId,
    meta.remotePath ?? remote?.route?.defaultDir
  );
  // The remote tab's session link (#8938): a dropped or reconnecting session
  // says so in the remote pane with Reconnect, stops copies and changes, and
  // lists the pane again once it is back.
  const remoteLink = useRemotePaneLink(remoteTab, remoteListing.refresh);
  const linkBlocked = remoteLink.changesUnavailable;
  const [localSelected, setLocalSelected] = useState<ReadonlySet<string>>(new Set());
  const [remoteSelected, setRemoteSelected] = useState<ReadonlySet<string>>(new Set());
  const [running, setRunning] = useState(0);
  // The file browser's conflict engine, one per destination side, so a copy
  // asks the same question as an upload there: Replace, Keep both or Skip,
  // and per item for several files (#8039).
  const toRemote = useFileMoveTransfer({
    mode: sessionId ? "session" : "none",
    sessionId,
    pasteEntry: NO_PASTE,
  });
  const toLocal = useFileMoveTransfer({ mode: "local", sessionId: null, pasteEntry: NO_PASTE });
  const asking = toRemote.pendingConflict ? toRemote : toLocal;
  const writeToRemote = toRemote.requestWriteBatch;
  const writeToLocal = toLocal.requestWriteBatch;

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
   * folder by default, or a folder row dropped on, #6643). Names that clash
   * there are asked about in the file browser's shared conflict dialog
   * (#8039): replace, keep both or skip, for all of them or per item.
   * The entries copy as one batch (#9134): a failure stops it, and its
   * Continue copies the rest through here again, in the same `batch`. The
   * summary's Try again (#10182) copies the failed and untried entries
   * through here again too, in a new batch, with the conflict questions.
   */
  const requestCopy = useCallback(
    async (from: PaneSide, entries: FileEntry[], destDir?: string, continued?: TransferBatch) => {
      if (!sessionId || entries.length === 0) return;
      // A key or drag that reaches a copy while the link is down says why.
      if (refuseAgentChangeWhileReconnecting(linkBlocked)) return;
      const dest = from === "local" ? remoteListing : local;
      const target = destDir ?? dest.path;
      if (!target) return;
      // An upload keeps a name that is not valid UTF-8 onto a session that
      // holds names as bytes (an agent host, #7853).
      const rawNames = from === "local" && (await probeKeepsRawNames(sessionId));
      const batch =
        continued ??
        new TransferBatch(copyBatchWords(displayAddress(target)), (names) => {
          const again = entries.filter((e) => names.includes(e.name));
          void requestCopyRef.current(from, again, target);
        });
      const base: PaneCopyRequest = {
        from,
        entries,
        destDir: target,
        remote: { sessionId, queueCapable, rawNames },
        batch,
      };
      frontendLog(
        "transfer_view",
        `copy ${describeEntries(entries)} ${from} → ${target} (queue: ${queueCapable})`
      );
      // This computer's folders may compare names without case (#7728):
      // Readme.md would replace README.md there, so it is asked about under
      // the spelling that is there.
      let caseNames: Record<string, string> = {};
      if (from === "remote" && localNamesIgnoreCase()) {
        try {
          const existing = target === dest.path ? dest.entries : await dest.ops.list(target);
          caseNames = caseVariantNames(
            entries,
            existing.map((e) => e.name)
          );
        } catch {
          // Unlisted: the conflict engine lists it again and asks before
          // writing into a folder it could not check.
        }
      }
      const requests: FileWriteRequest[] = entries.map((entry) => ({
        verb: "Copy",
        destDir: target,
        name: caseNames[entry.path] ?? entry.name,
        isDirectory: entry.isDirectory,
        allowKeepBoth: true,
        incoming: entry.isDirectory ? null : { size: entry.size, modified: entry.modified || null },
        // Lets a merge count the files it replaces (#9154).
        ...(entry.isDirectory && {
          source: { path: entry.path, sessionId: from === "local" ? null : sessionId },
        }),
        // Only a confirmed Replace may write over a file (#7734).
        run: (name, overwrite) =>
          run({
            ...base,
            entries: [entry],
            ...(name !== entry.name && { destNames: { [entry.path]: name } }),
            ...(overwrite && { overwrite: true }),
          }),
      }));
      await (from === "local" ? writeToRemote : writeToLocal)(requests);
      // Continue copies what was not tried, with the view as it is then.
      batch.finish((rest) => {
        const left = entries.filter((e) => rest.includes(e.name));
        void requestCopyRef.current(from, left, target, batch);
      });
    },
    [sessionId, linkBlocked, queueCapable, local, remoteListing, run, writeToRemote, writeToLocal]
  );
  const requestCopyRef = useRef(requestCopy);
  useEffect(() => {
    requestCopyRef.current = requestCopy;
  }, [requestCopy]);

  // Files dropped from Finder or Explorer (#8999), as on the File browser:
  // onto the remote pane they upload through the copy path above (so they
  // show in the Transfers panel and wait for a down link), onto the local
  // pane they are copied into its folder by the File browser's upload hook.
  const remoteHost = useMemo(
    () =>
      remote?.route
        ? (remote.hint ?? remote.title)
        : remoteHostLabel(fileBrowserHost("session", remoteTab)),
    [remote, remoteTab]
  );
  const remoteOsDrop = useMemo<TransferPaneOsDrop>(
    () => ({
      refusal: sessionId ? linkBlocked : NO_REMOTE_DROP,
      host: remoteHost,
      onDrop: (paths, destDir) =>
        void Promise.all(paths.map(droppedEntry)).then((entries) =>
          requestCopy("local", entries, destDir)
        ),
    }),
    [sessionId, linkBlocked, remoteHost, requestCopy]
  );
  const { uploadFileFromPath: copyIntoLocal } = useLocalFileSystem();
  const refreshLocal = local.refresh;
  const localOsDrop = useMemo<TransferPaneOsDrop>(
    () => ({
      refusal: null,
      host: null,
      onDrop: (paths, destDir) =>
        void Promise.all(
          paths.map((path) =>
            osDropWriteRequest(path, destDir, true, async (destName, overwrite) => {
              await copyIntoLocal(path, { destName, overwrite, destDir });
              void refreshLocal();
            })
          )
        ).then((requests) =>
          writeToLocal(requests.filter((r): r is FileWriteRequest => r !== null))
        ),
    }),
    [copyIntoLocal, refreshLocal, writeToLocal]
  );

  const selectionOf = (side: PaneSide): FileEntry[] => {
    const listing = side === "local" ? local : remoteListing;
    const selected = side === "local" ? localSelected : remoteSelected;
    return listing.entries.filter((e) => selected.has(e.path));
  };

  // A file is copied across from the keyboard with F5 (#8589).
  const dnd = useDndSetup({
    pointer: POINTER_SENSOR_OPTIONS,
    keyboardRoute: DND_KEYBOARD_ROUTE.transferCopy,
    nameOf: (item) => {
      const drag = asFileDragData(item.data.current);
      return drag ? describeEntries(drag.entries) : undefined;
    },
  });
  // Dragging rows onto the other pane, a folder in it or a terminal (#8932).
  const drag = useTransferDrag(
    sessionId,
    useCallback(
      (from: PaneSide, entries: FileEntry[], destDir?: string) =>
        void requestCopy(from, entries, destDir),
      [requestCopy]
    ),
    linkBlocked
  );

  const connected = sessionId !== null;
  const localToRemote = selectionOf("local");
  const remoteToLocal = selectionOf("remote");
  // Why the arrows are off while the remote pane has no target (#7547).
  const blocker: CopyBlocker = connected
    ? linkBlocked
      ? { kind: "link-down", reason: linkBlocked }
      : { kind: "none" }
    : waitingFor
      ? { kind: "waiting", name: waitingConnection?.name ?? "its connection" }
      : options.length > 0
        ? { kind: "choose-remote" }
        : { kind: "no-remote-open" };
  // What each arrow would copy and where to, for its name (#9291).
  const actionOf = (from: PaneSide, entries: FileEntry[]): CopyAction => {
    const destPath = from === "local" ? (connected ? remoteListing.path : null) : local.path;
    return {
      names: entries.map((e) => e.name),
      destination: destPath ? displayAddress(destPath) : null,
    };
  };

  const remotePicker = (
    <TransferRemotePicker
      options={options}
      saved={savedChoices}
      value={remote ? remote.tabId : null}
      onChange={chooseRemote}
      onConnect={connectAndPair}
      tabContent={tabContent}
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
        {...dnd}
        collisionDetection={fileListCollisionDetection}
        onDragStart={drag.onDragStart}
        onDragOver={drag.onDragOver}
        onDragEnd={drag.onDragEnd}
        onDragCancel={drag.onDragCancel}
      >
        <FileDragSourceProvider judge={otherPaneOnly} blocked={linkBlocked}>
          <div className="transfer-view__panes">
            <TransferPane
              side="local"
              title="Local"
              listing={local}
              onSelectionChange={setLocalSelected}
              onCopy={(entries) => void requestCopy("local", entries)}
              otherTitle={remote?.title ?? "Remote"}
              onOpenFile={openLocalFile}
              copyBlocker={blocker}
              bookmarkScope={LOCAL_BOOKMARK_SCOPE}
              osDrop={localOsDrop}
            />
            <div className="transfer-view__actions" role="group" aria-label="Copy between panes">
              <TransferCopyButton
                from="local"
                action={actionOf("local", localToRemote)}
                disabledReason={copyDisabledReason("local", blocker, localToRemote.length)}
                onCopy={() => void requestCopy("local", localToRemote)}
              />
              <TransferCopyButton
                from="remote"
                action={actionOf("remote", remoteToLocal)}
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
              otherTitle="Local"
              onOpenFile={openRemoteFile}
              copyBlocker={blocker}
              headerControls={remotePicker}
              bookmarkScope={remoteBookmarkScope}
              sessionLink={connected ? remoteLink : undefined}
              osDrop={remoteOsDrop}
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
        {drag.overlay}
      </DndContext>
      <FileMoveConflictDialog
        pending={asking.pendingConflict}
        onConfirm={asking.confirmConflict}
        onKeepBoth={asking.keepBothConflict}
        onCancel={asking.cancelConflict}
        onBatchAnswer={asking.answerBatch}
      />
      {connectDialog}
    </div>
  );
}
