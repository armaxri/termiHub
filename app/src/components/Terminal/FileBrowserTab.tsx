import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Columns2, FolderOpen } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useAppStore } from "@/store/appStore";
import { activeTreeTabs } from "@/store/layoutSelectors";
import { Button, ContentOverlay } from "@/components/ui";
import { ConnectProgress } from "@/components/ui/ConnectProgress";
import {
  buildStages,
  connectOverlayIdentity,
  connectTypeLabel,
  stepsFor,
} from "@/utils/connectStages";
import { cancelConnecting, createTerminal, closeTerminal } from "@/services/api";
import { fireAndForget, frontendLog } from "@/utils/frontendLog";
import { backendErrorMessage, parseBackendError } from "@/utils/backendErrorCode";
import {
  backendFamilyFromSessionType,
  connectionErrorHint,
  connectionErrorKindFromCode,
  isNetworkErrorKind,
  isRetryableErrorKind,
  isSelfExplainingErrorKind,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";
import { CONNECTING_TIMEOUT_MS, connectTimeoutMessage } from "@/utils/connectTimeout";
import { ABORTED_CONNECT_MESSAGE } from "@/store/reconnectHelpers";
import {
  closeTabById,
  editActionLabel,
  editConnectionForFailure,
  editSessionAsConnection,
  offersEditAsConnection,
} from "@/utils/connectFailureActions";
import { openTransferViewOfTab, showFilesOfTab } from "@/utils/connectionFileActions";
import { passwordReentryTarget, setTabPassword } from "@/utils/passwordReentry";
import {
  graphicalConnectFailed,
  graphicalConnectSucceeded,
} from "@/utils/graphicalSecretOnceConnected";
import type { CredentialReentryInput, CredentialReentryTarget } from "@/utils/credentialReentry";
import { formatElapsed } from "@/utils/formatters";
import { getPlatform } from "@/utils/platform";
import { useCredentialReentry, type CredentialReentryParts } from "./CredentialReentry";
import {
  ConnectErrorDetails,
  ConnectFailureActions,
  ConnectFailureHint,
  restingConnectHeading,
  restingConnectPhase,
} from "./ConnectFailure";
import { RefusedHostKeyFacts } from "./RefusedHostKeyFacts";
import type { RefusedHostKey } from "@/types/generated/RefusedHostKey";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./FileBrowserTab.css";
import { connectionStateHeading, connectionVerb } from "@/utils/connectionStateCopy";
import type { FileBrowserTabState } from "@/types/terminal";
import { FileBrowserEndedScreen } from "./FileBrowserEndedScreen";
import { useFileBrowserPaneSession } from "./useFileBrowserPaneSession";
import { clock, type TimerHandle } from "@/utils/clock";

interface FileBrowserTabProps {
  tabId: string;
  isVisible: boolean;
}

/** Why the last connect ended without a session (#5377). */
interface ConnectFailure {
  kind: ConnectionErrorKind;
  message: string;
  aborted: boolean;
  /** The host key refused because known_hosts marks it revoked (#7859). */
  refusedHostKey?: RefusedHostKey;
}

/** One connect attempt: its backend `connectId` and whether it was given up. */
interface ConnectAttempt {
  connectId: string;
  abandoned: boolean;
}

/**
 * Tab body for a terminal-less connection (`Capabilities.terminal === false`,
 * e.g. FTP). Instead of mounting an xterm terminal, it mints and owns the
 * connection's session directly — its own session-creation entry that does not
 * go through the `<Terminal>` component — so the sidebar file browser can route
 * to `tab.sessionId`. The actual browsing happens in the sidebar file browser
 * (#1335); once connected, the body offers it as the next step — Browse files
 * (focused) and Open transfer view (#9597).
 *
 * The connect behaves like a terminal tab's (#5377): Abort while connecting,
 * the same client-side deadline ({@link CONNECTING_TIMEOUT_MS}), and a failure
 * screen with a humanised reason, Retry, Edit connection and Close tab.
 *
 * Session lifecycle mirrors `Terminal.tsx`: a session already present on the tab
 * (e.g. pre-minted during credential validation) is adopted rather than
 * re-created, and the owned session is closed on unmount with a short deferral
 * so React StrictMode's mount→unmount→mount does not tear down a live session.
 *
 * Like a remote desktop's pane (#9542), it reports its state to the store
 * (`fileBrowserTabStates`), so the tab session rules cover it (#9550): its
 * tab mark, the close confirms, and the tab menus' Disconnect and Reconnect,
 * which reach the pane through `paneSessionControls`. Disconnect closes the
 * session and rests on a "Session ended" screen offering Reconnect.
 */
export function FileBrowserTab({ tabId, isVisible }: FileBrowserTabProps) {
  const [phase, setPhase] = useState<FileBrowserTabState>("connecting");
  const [failure, setFailure] = useState<ConnectFailure | null>(null);
  // Bumped by the retry button to re-run the connect effect.
  const [retryNonce, setRetryNonce] = useState(0);

  const sessionIdRef = useRef<string | null>(null);
  const pendingCloseRef = useRef<TimerHandle | null>(null);
  const attemptRef = useRef<ConnectAttempt | null>(null);

  const setTabSessionId = useAppStore((s) => s.setTabSessionId);
  // Title is reactive so a rename shows through; the config is read once in the
  // effect since it is stable for the tab's lifetime.
  const title = useAppStore((s) => activeTreeTabs(s).find((t) => t.id === tabId)?.title ?? "");
  const config = useAppStore((s) => activeTreeTabs(s).find((t) => t.id === tabId)?.config);
  const connectionId = useAppStore(
    (s) => activeTreeTabs(s).find((t) => t.id === tabId)?.connectionId
  );
  const identity = connectOverlayIdentity(config ?? { type: "" });
  // The connect ring's elapsed readout counts from the attempt's start.
  const [startedAt, setStartedAt] = useState(() => clock.now());

  /** Give up the in-flight attempt (abort or deadline) and rest on `next`. */
  const abandonAttempt = useCallback((next: ConnectFailure) => {
    const attempt = attemptRef.current;
    if (!attempt) return;
    attempt.abandoned = true;
    attemptRef.current = null;
    fireAndForget(
      cancelConnecting(attempt.connectId),
      `cancel file-browser connect ${attempt.connectId}`
    );
    setFailure(next);
    setPhase("failed");
  }, []);

  useEffect(() => {
    let canceled = false;

    // A pending close from a StrictMode unmount would destroy the session we are
    // about to reuse — cancel it so the remount adopts the same session.
    if (pendingCloseRef.current !== null) {
      clock.clearTimeout(pendingCloseRef.current);
      pendingCloseRef.current = null;
    }

    const connect = async () => {
      const tab = activeTreeTabs(useAppStore.getState()).find((t) => t.id === tabId);
      if (!tab) return;

      // Adopt a session already attached to the tab (e.g. pre-minted while
      // validating a stored credential in useConnectSavedConnection).
      if (tab.sessionId) {
        sessionIdRef.current = tab.sessionId;
        setPhase("connected");
        return;
      }

      const attempt: ConnectAttempt = {
        connectId: `${tabId}:fb:${crypto.randomUUID()}`,
        abandoned: false,
      };
      attemptRef.current = attempt;
      setPhase("connecting");
      setStartedAt(clock.now());
      setFailure(null);
      try {
        // Name the saved connection (#3876) so a transfer on this session can
        // be resumed after the session is gone.
        const sessionId = await createTerminal(
          tab.config,
          attempt.connectId,
          undefined,
          undefined,
          undefined,
          tab.connectionId
        );
        if (attemptRef.current === attempt) attemptRef.current = null;
        if (canceled || attempt.abandoned) {
          // Superseded by a StrictMode remount, aborted or timed out — tear
          // down the orphan session.
          fireAndForget(
            closeTerminal(sessionId),
            `close orphaned file-browser session ${sessionId}`
          );
          return;
        }
        sessionIdRef.current = sessionId;
        setTabSessionId(tabId, sessionId);
        setPhase("connected");
        // A password typed at connect with Save ticked is written only now (#10054).
        graphicalConnectSucceeded(tabId);
        frontendLog("file_browser_tab", `session ${sessionId} opened for tab ${tabId}`);
      } catch (err) {
        if (attemptRef.current === attempt) attemptRef.current = null;
        if (canceled || attempt.abandoned) return;
        // A typo never replaces the saved password (#10054).
        graphicalConnectFailed(tabId);
        // The backend rejects with a structured `{ code, message }` envelope,
        // not an Error — String() rendered it as "[object Object]" (#4017).
        const parsed = parseBackendError(err);
        setFailure({
          kind: connectionErrorKindFromCode(parsed.code),
          message: backendErrorMessage(err),
          aborted: false,
          refusedHostKey: parsed.refusedHostKey,
        });
        setPhase("failed");
      }
    };

    void connect();

    return () => {
      canceled = true;
      // Closing the tab while connecting aborts the backend connect instead of
      // letting it run on to its timeout.
      const attempt = attemptRef.current;
      if (attempt) {
        attempt.abandoned = true;
        attemptRef.current = null;
        fireAndForget(
          cancelConnecting(attempt.connectId),
          `cancel file-browser connect ${attempt.connectId} on tab close`
        );
      }
      const sid = sessionIdRef.current;
      if (sid) {
        // Defer the close so a StrictMode remount can cancel it (above) before
        // the backend session is destroyed. On a real tab close the timer fires.
        sessionIdRef.current = null;
        pendingCloseRef.current = clock.setTimeout(() => {
          pendingCloseRef.current = null;
          fireAndForget(closeTerminal(sid), `close file-browser session ${sid} on tab close`);
          setTabSessionId(tabId, null);
        }, 50);
      }
    };
  }, [tabId, setTabSessionId, retryNonce]);

  // Client-side deadline, the same as a terminal tab's (#1129, #5377): a host
  // that never answers cannot park the tab on the spinner forever.
  useEffect(() => {
    if (phase !== "connecting") return;
    const id = clock.setTimeout(
      () =>
        abandonAttempt({
          kind: "timeout",
          message: connectTimeoutMessage("connecting"),
          aborted: false,
        }),
      Math.max(0, startedAt + CONNECTING_TIMEOUT_MS - clock.now())
    );
    return () => clock.clearTimeout(id);
  }, [phase, startedAt, abandonAttempt]);

  const handleAbort = useCallback(() => {
    abandonAttempt({ kind: "other", message: ABORTED_CONNECT_MESSAGE, aborted: true });
  }, [abandonAttempt]);

  const handleRetry = useCallback(() => {
    setRetryNonce((n) => n + 1);
  }, []);

  // The tab menus' Disconnect (#9550): close the session and keep the tab,
  // resting on "Session ended"; while the connect runs it is the Abort.
  const handleDisconnect = useCallback(() => {
    if (attemptRef.current) {
      handleAbort();
      return;
    }
    const sid = sessionIdRef.current;
    if (!sid) return;
    sessionIdRef.current = null;
    fireAndForget(closeTerminal(sid), `close file-browser session ${sid} on disconnect`);
    setTabSessionId(tabId, null);
    setFailure(null);
    setPhase("ended");
    frontendLog("file_browser_tab", `session ${sid} disconnected for tab ${tabId}`);
  }, [handleAbort, setTabSessionId, tabId]);

  // The session rules and the tab menus reach this pane (#9550).
  useFileBrowserPaneSession(tabId, phase, handleDisconnect, handleRetry);

  const handleClose = useCallback(() => closeTabById(tabId), [tabId]);
  const handleBrowseFiles = useCallback(() => showFilesOfTab(tabId), [tabId]);
  const handleOpenTransferView = useCallback(() => openTransferViewOfTab(tabId), [tabId]);

  const failureKind = failure?.kind ?? "other";
  // A session never saved opens a new connection's editor, prefilled (#10235).
  const editAsConnection = offersEditAsConnection({ viaAgent: false, connectionId, config });
  const handleEdit = useCallback(() => {
    if (connectionId) {
      editConnectionForFailure(
        connectionId,
        failureKind,
        backendFamilyFromSessionType(identity.sessionType)
      );
    } else if (config) {
      editSessionAsConnection(config, failureKind);
    }
  }, [connectionId, failureKind, identity.sessionType, config]);

  // A rejected password is re-entered inline, for this attempt only (#5377).
  const reentryTarget = useMemo(
    () => passwordReentryTarget(config, connectionId, false),
    [config, connectionId]
  );
  const handleReenter = useCallback(
    async (_target: CredentialReentryTarget, input: CredentialReentryInput) => {
      setTabPassword(tabId, input.secret);
      setRetryNonce((n) => n + 1);
      return true;
    },
    [tabId]
  );
  // Its button leads the failure screen's action row, the form sits in the
  // body (#8465); a new connect attempt closes the form.
  const reentry = useCredentialReentry({
    tabId,
    target: reentryTarget,
    onSubmit: handleReenter,
    primary: true,
    shown: phase === "failed" && failure?.kind === "auth",
  });

  const connectingTarget = title || "the connection";
  const typeLabel = connectTypeLabel(identity.sessionType, identity.containerRuntime);
  const typeIcon = <FolderOpen size={ICON_SIZE.lg} aria-hidden />;
  const target = identity.target || connectingTarget;

  return (
    <div
      className={`file-browser-tab${isVisible ? "" : " file-browser-tab--hidden"}`}
      data-testid="file-browser-tab"
    >
      {phase === "connecting" && (
        // The shared connect surface (#5068); file-only types report no stages.
        <ConnectProgress
          phase="connecting"
          heading={connectionStateHeading("connecting")}
          target={target}
          typeLabel={typeLabel}
          typeIcon={typeIcon}
          details={identity.details}
          stages={buildStages(stepsFor(identity.sessionType), undefined)}
          status={`Opening ${connectingTarget}.`}
          announcement={`${connectionStateHeading("connecting")} Opening ${connectingTarget}.`}
          startedAt={startedAt}
          deadlineAt={startedAt + CONNECTING_TIMEOUT_MS}
          actions={
            <Button
              size="sm"
              variant="secondary"
              icon={<MEANING_ICONS.stop size={ICON_SIZE.sm} />}
              onClick={handleAbort}
              data-testid="file-browser-tab-abort"
            >
              {connectionVerb("abort")}
            </Button>
          }
          data-testid="file-browser-tab-connecting"
        />
      )}

      {phase === "connected" && (
        // The tab's next step (#9597): its files live in the File browser and
        // the transfer view, so the tab offers both, Browse files focused.
        <ContentOverlay
          icon={<FolderOpen size={ICON_SIZE.hero} className="file-browser-tab__icon" aria-hidden />}
          heading="No terminal for this connection"
          subheading={`${title || "This connection"} browses files instead of running a shell. Browse them in the File browser, or open the transfer view to copy files to and from this computer.`}
          // A state change, announced once (#4514), as a files-only SSH tab's.
          announce="polite"
          autoFocusPrimaryAction={isVisible}
          actions={
            <>
              <Button
                variant="primary"
                size="sm"
                icon={<FolderOpen size={ICON_SIZE.sm} />}
                onClick={handleBrowseFiles}
                data-testid="file-browser-tab-browse-files"
              >
                Browse files
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<Columns2 size={ICON_SIZE.sm} />}
                onClick={handleOpenTransferView}
                data-testid="file-browser-tab-transfer-view"
              >
                Open transfer view
              </Button>
            </>
          }
          data-testid="file-browser-tab-connected"
        />
      )}

      {phase === "ended" && (
        <FileBrowserEndedScreen
          target={target}
          typeLabel={typeLabel}
          typeIcon={typeIcon}
          startedAt={startedAt}
          isVisible={isVisible}
          onReconnect={handleRetry}
          onClose={handleClose}
        />
      )}

      {phase === "failed" && failure && (
        <FailureScreen
          failure={failure}
          target={target}
          title={connectingTarget}
          typeLabel={typeLabel}
          typeIcon={typeIcon}
          sessionType={identity.sessionType}
          startedAt={startedAt}
          isVisible={isVisible}
          onRetry={handleRetry}
          onEdit={connectionId || editAsConnection ? handleEdit : undefined}
          editLabel={editActionLabel(!!connectionId)}
          onClose={handleClose}
          reentry={reentry}
        />
      )}
    </div>
  );
}

/** Props for {@link FailureScreen}. */
interface FailureScreenProps {
  failure: ConnectFailure;
  target: string;
  title: string;
  typeLabel: string;
  typeIcon: React.ReactNode;
  sessionType: string;
  startedAt: number;
  isVisible: boolean;
  onRetry: () => void;
  onEdit?: () => void;
  /** The edit action's words: Edit connection, or Edit as connection… (#10235). */
  editLabel: string;
  onClose: () => void;
  /**
   * Inline password re-entry after a rejected sign-in: its button is the
   * screen's primary action (#6485), leading the action row (#8465), and its
   * opened form replaces Retry. Both parts are null when there is nothing to
   * re-enter.
   */
  reentry: CredentialReentryParts;
}

/** The resting failed / timed-out / aborted screen, worded like a terminal tab's. */
function FailureScreen({
  failure,
  target,
  title,
  typeLabel,
  typeIcon,
  sessionType,
  startedAt,
  isVisible,
  onRetry,
  onEdit,
  editLabel,
  onClose,
  reentry,
}: FailureScreenProps) {
  const phase = restingConnectPhase(failure.aborted, failure.kind);
  const heading = restingConnectHeading(phase, failure.kind);
  const hint = failure.aborted
    ? null
    : connectionErrorHint(backendFamilyFromSessionType(sessionType), failure.kind, getPlatform());
  // A rejected sign-in says its reason once, in the hint (#6485, as #6481 for
  // remote desktops); like a network failure's OS detail (#5183), the
  // server's own words go behind "Details".
  const authFailure = phase === "failed" && failure.kind === "auth";
  // A host key revoked in known_hosts is refused on every attempt (#7818):
  // the hint says why and Retry is gone. The refused key, with its copy
  // button, leads; Edit connection stays secondary (#7859).
  const hostKeyRevoked = phase === "failed" && failure.kind === "host-key-revoked";
  const detailsOnly =
    phase === "failed" &&
    failure.message !== "" &&
    (isNetworkErrorKind(failure.kind) ||
      (authFailure && hint !== null) ||
      (hostKeyRevoked && hint !== null));
  // After a rejected sign-in the fix is a new password, so "Update
  // credentials" is the primary, focused action and Retry is secondary; once
  // the form is open its Reconnect is the one retry (#8465).
  const authReentry = authFailure ? reentry : null;
  const reentryFormOpen = authReentry?.form != null;
  const reentryShown = authReentry?.openButton != null || reentryFormOpen;
  const selfExplaining = phase === "failed" && isSelfExplainingErrorKind(failure.kind);
  return (
    <ConnectProgress
      phase={phase}
      heading={heading}
      target={target}
      typeLabel={typeLabel}
      typeIcon={typeIcon}
      startedAt={startedAt}
      // A rejected host key is said once, by the heading and its hint (#5662).
      // An abort is the user's choice, not an error: the heading says it
      // once, with no error box or announcement repeating it (#8041).
      error={phase === "aborted" || detailsOnly || selfExplaining ? undefined : failure.message}
      announcement={[
        `${heading}.`,
        `${title}:`,
        // The reason is announced in the words it is shown in.
        phase === "aborted"
          ? ""
          : selfExplaining || (authFailure && detailsOnly)
            ? (hint?.text ?? failure.message)
            : failure.message,
      ]
        .join(" ")
        .trim()}
      autoFocusPrimaryAction={isVisible}
      // Only the client's own deadline knows how long it waited.
      timeText={
        failure.message === connectTimeoutMessage("connecting")
          ? `Gave up after ${formatElapsed(Math.round(CONNECTING_TIMEOUT_MS / 1000))}`
          : ""
      }
      actions={
        <ConnectFailureActions
          onRetry={isRetryableErrorKind(failure.kind) && !reentryFormOpen ? onRetry : undefined}
          onEdit={phase === "aborted" ? undefined : onEdit}
          editLabel={editLabel}
          onClose={onClose}
          lead={authReentry?.openButton}
          retrySecondary={reentryShown}
          testIds={{
            retry: "file-browser-tab-retry",
            edit: "file-browser-tab-edit",
            close: "file-browser-tab-close",
          }}
        />
      }
      data-testid="file-browser-tab-error"
    >
      <ConnectFailureHint hint={hint} />
      {hostKeyRevoked && failure.refusedHostKey && (
        <RefusedHostKeyFacts refusedKey={failure.refusedHostKey} testIdPrefix="file-browser-tab" />
      )}
      {authReentry?.form}
      {detailsOnly && <ConnectErrorDetails error={failure.message} />}
    </ConnectProgress>
  );
}
