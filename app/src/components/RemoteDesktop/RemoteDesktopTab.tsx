import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent } from "react";
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { isMac } from "@/utils/platform";
import { activeTreeTabs } from "@/store/layoutSelectors";
import { useRemoteDesktopSession } from "@/hooks/useRemoteDesktopSession";
import { useLocalClipboardSync } from "@/hooks/useLocalClipboardSync";
import { useWindowEviction } from "@/hooks/useWindowEviction";
import { useOsFileDrop } from "@/hooks/useOsFileDrop";
import { useRemoteDesktopBrowse } from "@/hooks/useRemoteDesktopBrowse";
import {
  useRemoteDesktopFiles,
  type RemoteDesktopFilesStatus,
} from "@/hooks/useRemoteDesktopFiles";
import { TerminalWindowEvictedOverlay } from "@/components/Terminal/TerminalEvictedOverlay";
import { remoteDesktopGetClipboard, remoteDesktopMonitorLayout } from "@/services/api";
import { fireAndForget, frontendWarn } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { readConfigBoolean, readConfigString } from "@/utils/connectionConfigFields";
import type { MonitorRect, RemoteClipboardFile, ScaleMode } from "@/types/remoteDesktop";
import { effectiveScaleMode, scaleModesFor } from "@/types/remoteDesktop";
import { RemoteDesktopCanvas } from "./RemoteDesktopCanvas";
import { RemoteDesktopToolbar, type FilesButtonState } from "./RemoteDesktopToolbar";
import { RemoteDesktopDropOverlay } from "./RemoteDesktopDropOverlay";
import { RemoteDesktopFiles } from "./RemoteDesktopFiles";
import { PopoverRevealProvider, usePopoverReveal } from "./RemoteDesktopPopover";
import { usePublishRemoteDesktopFileRoute } from "@/store/remoteDesktopFileRouteStore";
import { dropSubject, unavailableCopy } from "./fileTransfer";
import { RemoteDesktopOverlay } from "./RemoteDesktopOverlay";
import { useRemoteDesktopFailureActions } from "./useRemoteDesktopFailureActions";
import { useTabMenuSessionControls } from "./useTabMenuSessionControls";
import type { RemoteDesktopToolbarActions } from "@/services/paneSessionControls";
import { RemoteDesktopCertPrompt } from "./RemoteDesktopCertPrompt";
import { RemoteDesktopClipboard } from "./RemoteDesktopClipboard";
import { RemoteDesktopFirstFrameOverlay } from "./RemoteDesktopFirstFrameOverlay";
import { sshTunnelVia } from "./graphicalStages";
import { viewportsFor } from "./monitorLayout";
import { commandSendsControl } from "./keyboardInput";
import "./RemoteDesktopTab.css";
import { clock } from "@/utils/clock";

/**
 * Whether the connection type has no side-channel file transfer at all
 * (#4348, e.g. RDP): the tab then shows no Files button, no drop overlay and
 * no drop toast, instead of pointing to a setting the type does not have.
 */
function notOffered(files: RemoteDesktopFilesStatus): boolean {
  return files.status === "unavailable" && files.reason === "notOffered";
}

/**
 * Why a drop cannot upload on a route that is not ready, as a toast heading
 * and hint — or `null` when the type has no file transfer to explain (#4348).
 */
function dropRefusal(files: RemoteDesktopFilesStatus): { title: string; hint: string } | null {
  switch (files.status) {
    case "unavailable":
      return notOffered(files) ? null : unavailableCopy(files.reason);
    case "resolving":
      return {
        title: "File transfer isn't ready yet",
        hint: "Checking the file route — try again.",
      };
    case "degraded":
    case "error":
      return { title: "File transfer isn't available right now", hint: files.message };
    default:
      return null;
  }
}

/** The toolbar Files button's state and tooltip for a channel state (#4192). */
function filesButtonFor(
  files: RemoteDesktopFilesStatus,
  viewOnly: boolean
): { state: FilesButtonState; title: string } {
  if (
    viewOnly ||
    notOffered(files) ||
    (files.status === "unavailable" && files.reason === "viewOnly")
  ) {
    return { state: "hidden", title: "Files" };
  }
  switch (files.status) {
    case "unavailable":
      return { state: "disabled", title: unavailableCopy(files.reason).hint };
    case "degraded":
    case "error":
      return { state: "warning", title: files.message };
    default:
      return { state: "active", title: "Files" };
  }
}

/**
 * How long a connected session may show no picture before the tab rests on the
 * "No picture from the remote desktop" error with Retry (#5626).
 */
export const FIRST_FRAME_TIMEOUT_MS = 20_000;

/**
 * How long the toolbar stays shown on its own once a session's desktop first
 * paints (#5836), so its actions are seen before it hides behind hover.
 */
export const TOOLBAR_REVEAL_MS = 4_000;

interface RemoteDesktopTabProps {
  tabId: string;
  isVisible: boolean;
}

/**
 * Tab body for a graphical remote-desktop connection (`Capabilities.graphical`,
 * e.g. VNC/RDP) (#1680). Protocol-blind: it owns one graphical session via
 * {@link useRemoteDesktopSession} and composes the shared canvas, hover toolbar,
 * connection overlays, and clipboard panel. A VNC and an RDP session render
 * through exactly this component — only the backend differs.
 */
export function RemoteDesktopTab({ tabId, isVisible }: RemoteDesktopTabProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [resolution, setResolution] = useState<{ width: number; height: number } | null>(null);
  const [clipboardOpen, setClipboardOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  // Whether a toolbar popover (Files, Clipboard) is open: the toolbar stays
  // shown above it (#6936, #9292).
  const { popoverOpen, notePopover } = usePopoverReveal();
  const filesButtonRef = useRef<HTMLButtonElement>(null);
  const clipboardButtonRef = useRef<HTMLButtonElement>(null);
  const [clipboardDraft, setClipboardDraft] = useState("");
  // The user edited the draft since it last matched the remote (#4836): a
  // remote change then waits behind a notice instead of overwriting the draft.
  const draftEditedRef = useRef(false);
  const clipboardDraftRef = useRef(clipboardDraft);
  useEffect(() => {
    clipboardDraftRef.current = clipboardDraft;
  }, [clipboardDraft]);
  // A remote clipboard change that arrived while the user was typing (#4836).
  const [pendingRemoteClipboard, setPendingRemoteClipboard] = useState<string | null>(null);
  // Files the remote copied to its clipboard, surfaced for a local paste (#1804).
  // Empty where the host has no delayed-render binding (non-macOS today).
  const [clipboardFiles, setClipboardFiles] = useState<RemoteClipboardFile[]>([]);
  // The scale mode can be changed at runtime via the toolbar, overriding the
  // configured default.
  const [scaleModeOverride, setScaleModeOverride] = useState<ScaleMode | null>(null);
  // Multi-monitor sessions (#3696) render as one combined framebuffer; the
  // toolbar shows either all of it (`null`) or one monitor's region.
  const [monitors, setMonitors] = useState<MonitorRect[]>([]);
  const [viewportIndex, setViewportIndex] = useState<number | null>(null);

  const session = useRemoteDesktopSession(tabId);
  const failureActions = useRemoteDesktopFailureActions(
    tabId,
    session.errorKind,
    session.reconnect,
    // The overlay's rejected-sign-in screen is showing (#8465).
    session.state === "authFailed" ||
      (session.errorKind === "auth" &&
        (session.state === "connectFailed" || (session.state === "closed" && session.aborted)))
  );
  // A fixed-resolution session only offers Fit and 1:1: it scales
  // locally and never asks the remote to resize.
  const scaleModes = scaleModesFor(session.fixedResolution);
  // A server that refused to resize (#9768) keeps its size: the tab then
  // scales it as Fit does and says so, and Match window is off with the reason
  // until a reconnect clears the refusal.
  const resizeRefusedReason = session.resizeRefused?.reason ?? null;
  const scaleMode = effectiveScaleMode(
    scaleModeOverride ?? session.scaleMode,
    session.fixedResolution || resizeRefusedReason !== null
  );
  const scaleOffReasons = useMemo<Partial<Record<ScaleMode, string>>>(
    () => (resizeRefusedReason ? { match: resizeRefusedReason } : {}),
    [resizeRefusedReason]
  );
  // #3388 (single-attach for windows): another window of this app has
  // taken this graphical session over. The canvas stays mounted but frozen on
  // its last frame (frames now go only to the controlling window), dimmed under
  // the shared "Taken over by another window" overlay. Input, resize and
  // clipboard are dropped (here and in the backend) until an explicit Reclaim.
  //
  // Precedence: the evicted overlay supersedes every other surface on this tab —
  // the connection-state overlays (incl. "Reconnecting…" with its Cancel), the
  // cert prompt, the cross-window "reconnecting view" placeholder, the toolbar
  // and the clipboard panel — because their actions (Cancel / Reconnect /
  // Disconnect / cert verdict) would drive a session this window no longer
  // controls. After Reclaim the tab shows whatever state the session is in
  // (lifecycle state events are still broadcast to every window).
  const windowEviction = useWindowEviction(tabId);
  const evicted = windowEviction !== null && session.sessionId !== null;

  // File transfer over the connection's side channel (#4192): OS files
  // dragged over the surface show the drop overlay; a drop uploads only when
  // the route is ready (the backend enforces the same rules).
  const sessionLive = session.state === "active" || session.state === "resizing";
  // "Browse remote files" opens the File Browser on the same side channel; an
  // upload's Reveal opens it at the destination (#4193).
  const browseRemote = useRemoteDesktopBrowse(tabId, session.sessionId, sessionLive);
  const remoteFiles = useRemoteDesktopFiles(session.sessionId, session.state, (dir) => {
    void browseRemote(dir);
  });
  // The File browser sidebar's empty state reads the same route (#9288).
  usePublishRemoteDesktopFileRoute(tabId, session.sessionId, remoteFiles.files);
  const handleOsDrop = useCallback(
    (paths: string[]) => {
      if (!sessionLive || evicted || session.viewOnly) return;
      const { files } = remoteFiles;
      if (files.status === "ready") {
        void remoteFiles.uploadPaths(paths);
        return;
      }
      // A linked SSH route waiting for its password (#4265): the drop is the
      // user's action — ask, then upload once the route is ready.
      // Every outcome is visible (#4348): a cancel or a failure says why the
      // dropped files were not uploaded.
      if (files.status === "degraded" && files.needsSecret) {
        void remoteFiles.refresh().then((next) => {
          // The tab closed or the session changed meanwhile: nothing to say.
          if (!next) return;
          if (next.files.status === "ready") {
            void remoteFiles.uploadPaths(paths);
            return;
          }
          if (next.canceled) {
            // toast-policy: explains-outcome — nothing uploads, and this says why
            toast.info("Upload canceled", {
              description: "The linked SSH password is needed to upload files.",
            });
            return;
          }
          const why = dropRefusal(next.files);
          // toast-policy: explains-outcome — the drop is refused, and this says why
          if (why) toast.info(why.title, { description: why.hint });
        });
        return;
      }
      const why = dropRefusal(files);
      // toast-policy: explains-outcome — the drop is refused, and this says why
      if (why) toast.info(why.title, { description: why.hint });
    },
    [sessionLive, evicted, session.viewOnly, remoteFiles]
  );
  const { isDragOver, dragPaths } = useOsFileDrop(surfaceRef, handleOsDrop);
  const filesButton = filesButtonFor(remoteFiles.files, session.viewOnly);

  const setRemoteDesktopResolution = useAppStore((s) => s.setRemoteDesktopResolution);
  const clearRemoteDesktopResolution = useAppStore((s) => s.clearRemoteDesktopResolution);

  // The session whose canvas has painted a frame (#5626). Until then the tab
  // shows the "waiting for the first frame" overlay, not a blank pane, and the
  // status bar gets no resolution — nothing claims a healthy session early.
  const [paintedSessionId, setPaintedSessionId] = useState<string | null>(null);
  const paintedSessionRef = useRef<string | null>(null);
  // A framebuffer size reported before the first frame painted, held back.
  const pendingDimsRef = useRef<{ width: number; height: number } | null>(null);
  // The session that hit the first-frame timeout.
  const [frameTimedOutFor, setFrameTimedOutFor] = useState<string | null>(null);
  const awaitingFrame =
    !evicted &&
    sessionLive &&
    session.sessionId !== null &&
    paintedSessionId !== session.sessionId &&
    // A cross-window adoption shows its own "Showing <host>…" wait.
    !session.awaitingFirstFrame;
  const frameTimedOut = awaitingFrame && frameTimedOutFor === session.sessionId;
  useEffect(() => {
    const id = session.sessionId;
    if (!awaitingFrame || !id) return;
    const timer = clock.setTimeout(() => setFrameTimedOutFor(id), FIRST_FRAME_TIMEOUT_MS);
    return () => clock.clearTimeout(timer);
  }, [awaitingFrame, session.sessionId]);
  // A tab moved here from another window waits for its picture (#9289), with
  // the same timeout. Each "Request the picture again" restarts the wait.
  const awaitingMovedFrame =
    !evicted && sessionLive && session.sessionId !== null && session.awaitingFirstFrame;
  const movedWaitKey = `${session.sessionId}#${session.fullFrameRequests}`;
  const [movedTimedOutFor, setMovedTimedOutFor] = useState<string | null>(null);
  const movedTimedOut = awaitingMovedFrame && movedTimedOutFor === movedWaitKey;
  useEffect(() => {
    if (!awaitingMovedFrame) return;
    const timer = clock.setTimeout(() => setMovedTimedOutFor(movedWaitKey), FIRST_FRAME_TIMEOUT_MS);
    return () => clock.clearTimeout(timer);
  }, [awaitingMovedFrame, movedWaitKey]);
  const movedNoFrame = awaitingMovedFrame && (movedTimedOut || session.fullFrameError !== null);
  // Report the timeout to the session, so the state the tab strip and status
  // bar show says "failed" like this tab's overlay, not "connected" (#8261).
  const { noteFirstFrameTimedOut } = session;
  const noFrame = frameTimedOut || movedNoFrame;
  useEffect(() => {
    noteFirstFrameTimedOut(noFrame ? session.sessionId : null);
  }, [noFrame, session.sessionId, noteFirstFrameTimedOut]);

  const handleDimensions = (width: number, height: number) => {
    setResolution({ width, height });
    const id = session.sessionId;
    if (!id) return;
    if (paintedSessionRef.current === id) {
      setRemoteDesktopResolution(id, width, height);
    } else {
      pendingDimsRef.current = { width, height };
    }
  };

  // The session whose canvas holds the keyboard (#5836), for the toolbar's
  // state; keyed by session so a replaced canvas never inherits it.
  const [capturedFor, setCapturedFor] = useState<string | null>(null);
  const captured = capturedFor !== null && capturedFor === session.sessionId;
  const handleCaptureChange = useCallback(
    (held: boolean) => setCapturedFor(held ? session.sessionId : null),
    [session.sessionId]
  );
  // The session whose toolbar is shown on its own after the first paint.
  const [revealedFor, setRevealedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!revealedFor) return;
    const timer = clock.setTimeout(() => setRevealedFor(null), TOOLBAR_REVEAL_MS);
    return () => clock.clearTimeout(timer);
  }, [revealedFor]);

  const handleFirstFrame = () => {
    session.noteFirstFrame();
    const id = session.sessionId;
    if (!id) return;
    paintedSessionRef.current = id;
    setPaintedSessionId(id);
    setRevealedFor(id);
    const dims = pendingDimsRef.current;
    pendingDimsRef.current = null;
    if (dims) setRemoteDesktopResolution(id, dims.width, dims.height);
  };

  // Surface the live framebuffer resolution to the store (keyed by session id)
  // for the shared status-bar segment (#1709); drop it when the session ends.
  useEffect(() => {
    const id = session.sessionId;
    if (!id) return;
    return () => clearRemoteDesktopResolution(id);
  }, [session.sessionId, clearRemoteDesktopResolution]);

  // Read the session's monitors whenever the framebuffer size (or, at runtime,
  // the layout) changes; only monitors inside the framebuffer are offered.
  useEffect(() => {
    const id = session.sessionId;
    if (!id || !resolution) {
      setMonitors([]);
      return;
    }
    let stale = false;
    remoteDesktopMonitorLayout(id)
      .then((reported) => {
        if (!stale) setMonitors(viewportsFor(reported, resolution.width, resolution.height));
      })
      .catch(() => {
        if (!stale) setMonitors([]);
      });
    return () => {
      stale = true;
    };
  }, [session.sessionId, resolution, session.monitorLayoutVersion]);

  const shownIndex =
    viewportIndex !== null && viewportIndex < monitors.length ? viewportIndex : null;
  // Stable per selection, so the canvas does not re-subscribe on every render.
  const viewport = useMemo(() => {
    const m = shownIndex === null ? null : monitors[shownIndex];
    return m ? { x: m.x, y: m.y, width: m.width, height: m.height } : null;
  }, [monitors, shownIndex]);

  const handleCycleViewport = useCallback(() => {
    const next = shownIndex === null ? 0 : shownIndex + 1 < monitors.length ? shownIndex + 1 : null;
    setViewportIndex(next);
  }, [shownIndex, monitors]);

  const title = useAppStore((s) => activeTreeTabs(s).find((t) => t.id === tabId)?.title ?? "");
  const host = useAppStore((s) => {
    const tab = activeTreeTabs(s).find((t) => t.id === tabId);
    return readConfigString(tab?.config, "host") ?? title ?? "remote";
  });
  // "rdp" / "vnc", for the connect overlay's type chip (#5068).
  const protocol = useAppStore(
    (s) => activeTreeTabs(s).find((t) => t.id === tabId)?.config.type ?? "rdp"
  );
  // An RDP connection's Security setting: a refused security negotiation says
  // what to set instead (#7108).
  const securityMode = useAppStore((s) =>
    readConfigString(activeTreeTabs(s).find((t) => t.id === tabId)?.config, "securityMode")
  );
  // The SSH gateway of a tunnelled session, for the connect stages (#5626).
  const via = useAppStore((s) =>
    sshTunnelVia(activeTreeTabs(s).find((t) => t.id === tabId)?.config)
  );

  // ⌘ goes to the remote as Ctrl on macOS unless the user chose the Windows
  // key (#6930); the toolbar then offers the Windows key as an action.
  const commandKeySetting = useProjectedSettings().remoteDesktopCommandKey;
  const mac = isMac();
  const commandAsControl = commandSendsControl(commandKeySetting, mac);
  const commandKey = mac ? (commandAsControl ? "ctrl" : "meta") : null;
  const handleSendWindowsKey = useCallback(() => {
    session.sendInput({ kind: "key", code: "MetaLeft", pressed: true });
    session.sendInput({ kind: "key", code: "MetaLeft", pressed: false });
  }, [session]);

  // "Clipboard sync" (#4836, default on): the backend writes remote copies to
  // the local clipboard; the local clipboard goes to the remote when the
  // canvas takes focus (#6927). Never read while this window cannot send.
  const clipboardSync = useAppStore(
    (s) =>
      readConfigBoolean(activeTreeTabs(s).find((t) => t.id === tabId)?.config, "clipboardSync") !==
      false
  );
  const pushLocalClipboard = useLocalClipboardSync({
    sessionId: session.sessionId,
    enabled: clipboardSync && sessionLive && !session.viewOnly && !evicted,
    remoteClipboard: session.remoteClipboard,
    send: session.sendClipboard,
  });
  const handleSurfaceFocus = useCallback(
    (e: FocusEvent<HTMLDivElement>) => {
      if (e.target instanceof Element && e.target.matches(".rd-canvas__surface")) {
        pushLocalClipboard();
      }
    },
    [pushLocalClipboard]
  );

  const handleCtrlAltDel = useCallback(() => {
    // Press then release Ctrl, Alt, Delete.
    const codes = ["ControlLeft", "AltLeft", "Delete"];
    codes.forEach((code) => session.sendInput({ kind: "key", code, pressed: true }));
    codes
      .slice()
      .reverse()
      .forEach((code) => session.sendInput({ kind: "key", code, pressed: false }));
  }, [session]);

  // Whether this tab's desktop fills the screen, so its toolbar offers Exit
  // full screen (#8477). Escape or the OS can leave full screen too, so it
  // follows the document's fullscreenchange rather than the button.
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const sync = () =>
      setFullscreen(
        document.fullscreenElement != null && document.fullscreenElement === surfaceRef.current
      );
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  const handleFullscreen = useCallback(() => {
    const el = surfaceRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      fireAndForget(document.exitFullscreen(), "exit remote-desktop fullscreen");
    } else {
      fireAndForget(el.requestFullscreen(), "enter remote-desktop fullscreen");
    }
  }, []);

  // Show remote clipboard text in the panel: straight into the draft, or —
  // while the user has unsent edits that differ — as a pending change they can
  // apply (#4836).
  const offerRemoteClipboard = useCallback((text: string) => {
    if (draftEditedRef.current && text !== clipboardDraftRef.current) {
      setPendingRemoteClipboard(text);
      return;
    }
    draftEditedRef.current = false;
    setPendingRemoteClipboard(null);
    setClipboardDraft(text);
  }, []);

  // One toolbar popover at a time (#9767): Files and Clipboard are separate
  // dialogs that overlap in a narrow tab, so opening one closes the other. The
  // clipboard draft lives in tab state and survives.
  const handleToggleClipboard = useCallback(() => {
    const next = !clipboardOpen;
    // Pull the current remote clipboard text + surfaced files when opening.
    if (next) {
      setFilesOpen(false);
      if (session.sessionId) {
        draftEditedRef.current = false;
        setPendingRemoteClipboard(null);
        void remoteDesktopGetClipboard(session.sessionId)
          .then((text) => {
            if (text) offerRemoteClipboard(text);
          })
          .catch((err: unknown) => {
            // The panel still opens with the last draft; tell the user it is stale.
            frontendWarn("remote_desktop", `get remote clipboard failed: ${errorMessage(err)}`);
            toast.failure({ title: "Couldn't read the remote clipboard", reason: err });
          });
        void session.remoteClipboardFiles().then(setClipboardFiles);
      }
    }
    setClipboardOpen(next);
  }, [clipboardOpen, session, offerRemoteClipboard]);

  const handleToggleFiles = useCallback(() => {
    const next = !filesOpen;
    if (next) {
      setClipboardOpen(false);
      // Opening re-resolves the route, so a degraded one can recover (and a
      // linked SSH route asks for its missing password, #4265).
      void remoteFiles.refresh();
    }
    setFilesOpen(next);
  }, [filesOpen, remoteFiles]);

  const handleCopyFilesToHost = useCallback(async () => {
    const count = await session.bindClipboardFiles();
    if (count > 0) {
      // toast-policy: no-in-place-surface — the files are on the local clipboard
      toast.success(
        `${count} file${count === 1 ? "" : "s"} copied to this computer — paste into any app`
      );
    } else {
      // toast-policy: explains-outcome — nothing was copied, and this says why
      toast.info("No remote files to paste");
    }
  }, [session]);

  // Reflect an incoming remote clipboard into the draft while the panel is open
  // — pushed live by the backend for server-side copies (#4836). Never
  // clobbers a draft the user is typing: that change waits behind a notice.
  useEffect(() => {
    if (clipboardOpen && session.remoteClipboard !== null) {
      offerRemoteClipboard(session.remoteClipboard);
    }
  }, [clipboardOpen, session.remoteClipboard, offerRemoteClipboard]);

  const handleClipboardDraftChange = useCallback((text: string) => {
    draftEditedRef.current = true;
    setClipboardDraft(text);
  }, []);

  const handleApplyRemoteClipboard = useCallback(() => {
    if (pendingRemoteClipboard === null) return;
    draftEditedRef.current = false;
    setClipboardDraft(pendingRemoteClipboard);
    setPendingRemoteClipboard(null);
  }, [pendingRemoteClipboard]);

  const handleSendClipboard = useCallback(async () => {
    const outcome = await session.sendClipboard(clipboardDraft);
    if (!outcome.sent) {
      toast.failure({ title: "Couldn't send the text to remote", reason: outcome.reason });
      return;
    }
    // The remote now holds the draft, so it is in sync again.
    draftEditedRef.current = false;
    setPendingRemoteClipboard(null);
    // toast-policy: no-in-place-surface — the text is on the remote clipboard
    toast.success("Text sent to remote");
  }, [session, clipboardDraft]);

  // What the shown toolbar runs, for the palette and bound keys (#9545).
  const toolbarShown = !evicted && sessionLive;
  const toolbarActions: RemoteDesktopToolbarActions | null = toolbarShown
    ? {
        sendCtrlAltDel: session.viewOnly ? undefined : handleCtrlAltDel,
        sendWindowsKey:
          !session.viewOnly && commandKey === "ctrl" ? handleSendWindowsKey : undefined,
        toggleClipboard: handleToggleClipboard,
        toggleFiles: filesButton.state === "hidden" ? undefined : handleToggleFiles,
        filesUnavailableReason: filesButton.state === "disabled" ? filesButton.title : null,
        scaleModes,
        scaleOffReasons,
        setScaleMode: setScaleModeOverride,
        toggleFullscreen: handleFullscreen,
      }
    : null;
  useTabMenuSessionControls(tabId, session, evicted, toolbarActions);

  // The popovers tell the tab they are open, so it keeps the toolbar shown.
  const surface = (
    <div
      ref={surfaceRef}
      className={`rd-surface${isVisible ? "" : " rd-surface--hidden"}`}
      data-testid="remote-desktop-tab"
      data-window-evicted={evicted ? "true" : undefined}
      onFocus={handleSurfaceFocus}
    >
      {session.sessionId && (
        <RemoteDesktopCanvas
          sessionId={session.sessionId}
          scaleMode={scaleMode}
          viewOnly={session.viewOnly || evicted}
          onInput={session.sendInput}
          onReleaseAll={session.releaseInput}
          onResize={session.resize}
          onDimensions={handleDimensions}
          onFirstFrame={handleFirstFrame}
          viewport={viewport}
          label={title || host}
          onCaptureChange={handleCaptureChange}
          commandSendsControl={commandAsControl}
        />
      )}

      {evicted && session.sessionId && windowEviction && (
        <TerminalWindowEvictedOverlay
          tabId={tabId}
          sessionId={session.sessionId}
          controllingWindowName={windowEviction.name}
          isActive={isVisible}
        />
      )}

      {awaitingMovedFrame && (
        <RemoteDesktopFirstFrameOverlay
          host={host}
          protocol={protocol}
          via={via}
          timedOut={movedTimedOut}
          onRetry={session.reconnect}
          onCloseTab={failureActions.onCloseTab}
          onAbort={session.cancelReconnect}
          isActive={isVisible}
          moved={{
            requestError: session.fullFrameError,
            onRequestFrame: session.requestFullFrameAgain,
          }}
        />
      )}

      {!evicted && (session.state === "active" || session.state === "resizing") && (
        <RemoteDesktopToolbar
          host={host}
          protocol={protocol}
          resolution={resolution}
          viewOnly={session.viewOnly}
          scaleMode={scaleMode}
          scaleModes={scaleModes}
          resizeRefused={resizeRefusedReason}
          fullscreen={fullscreen}
          captured={captured}
          // While a popover (Files, Clipboard) is open the toolbar stays shown
          // above it, so its toggle and Disconnect stay in reach (#6936, #9292).
          revealed={popoverOpen || (revealedFor !== null && revealedFor === session.sessionId)}
          onSendCtrlAltDel={handleCtrlAltDel}
          commandKey={commandKey}
          onSendWindowsKey={handleSendWindowsKey}
          onToggleClipboard={handleToggleClipboard}
          onScaleModeChange={setScaleModeOverride}
          onToggleFullscreen={handleFullscreen}
          onDisconnect={session.disconnect}
          monitors={monitors}
          viewport={shownIndex}
          onCycleViewport={handleCycleViewport}
          filesButton={filesButton.state}
          filesTitle={filesButton.title}
          filesOpen={filesOpen}
          onToggleFiles={handleToggleFiles}
          filesButtonRef={filesButtonRef}
          clipboardOpen={clipboardOpen}
          clipboardButtonRef={clipboardButtonRef}
        />
      )}

      {!evicted && (
        <RemoteDesktopOverlay
          tabId={tabId}
          state={session.state}
          host={host}
          protocol={protocol}
          via={via}
          reconnectAttempt={session.reconnectAttempt}
          nextAttemptAt={session.nextAttemptAt}
          message={session.message}
          onCancel={session.cancelReconnect}
          onRetryNow={session.retryReconnectNow}
          onCancelConnect={session.cancelConnect}
          onReconnect={session.reconnect}
          errorKind={session.errorKind}
          securityMode={securityMode}
          aborted={session.aborted}
          {...failureActions}
          isActive={isVisible}
        />
      )}

      {awaitingFrame && (
        <RemoteDesktopFirstFrameOverlay
          host={host}
          protocol={protocol}
          via={via}
          timedOut={frameTimedOut}
          onRetry={session.reconnect}
          onEditConnection={failureActions.onEditConnection}
          onCloseTab={failureActions.onCloseTab}
          // Abort tears the waiting session down and rests on "Connection
          // aborted" with Retry, like an aborted reconnect (#5836).
          onAbort={session.cancelReconnect}
          isActive={isVisible}
        />
      )}

      {!evicted && sessionLive && isDragOver && !notOffered(remoteFiles.files) && (
        <RemoteDesktopDropOverlay
          files={
            session.viewOnly ? { status: "unavailable", reason: "viewOnly" } : remoteFiles.files
          }
          subject={dropSubject(dragPaths)}
          destDir={remoteFiles.destDir}
        />
      )}

      {!evicted &&
        sessionLive &&
        filesOpen &&
        session.sessionId &&
        filesButton.state !== "hidden" && (
          <RemoteDesktopFiles
            sessionId={session.sessionId}
            files={remoteFiles.files}
            destDir={remoteFiles.destDir}
            onUpload={remoteFiles.pickAndUpload}
            onBrowse={() => {
              setFilesOpen(false);
              void browseRemote(remoteFiles.destDir ?? undefined);
            }}
            onRetry={() => void remoteFiles.refresh()}
            onClose={() => setFilesOpen(false)}
            returnFocusRef={filesButtonRef}
          />
        )}

      {!evicted && (
        <RemoteDesktopCertPrompt
          prompt={session.certPrompt}
          connectionName={title}
          onDecision={session.respondCert}
        />
      )}

      {!evicted && clipboardOpen && (
        <RemoteDesktopClipboard
          sessionId={session.sessionId}
          viewOnly={session.viewOnly}
          draft={clipboardDraft}
          onDraftChange={handleClipboardDraftChange}
          pendingRemoteText={pendingRemoteClipboard}
          onUsePending={handleApplyRemoteClipboard}
          onSend={handleSendClipboard}
          files={clipboardFiles}
          onCopyFiles={handleCopyFilesToHost}
          onClose={() => setClipboardOpen(false)}
          returnFocusRef={clipboardButtonRef}
        />
      )}
    </div>
  );
  return <PopoverRevealProvider value={notePopover}>{surface}</PopoverRevealProvider>;
}
