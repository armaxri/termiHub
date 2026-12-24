import { useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowRight,
  CircleDot,
  FileWarning,
  KeyRound,
  LoaderCircle,
  Power,
  Trash2,
} from "lucide-react";
import { ConnectionTypeIcon } from "@/utils/connectionIcons";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { BLOCKED_GLYPH } from "@/components/Sidebar/wordMark";
import { BreakableToken, Button, Modal, Select, toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { getAllLeaves } from "@/utils/panelTree";
import { cancelQuit, quitWindowReady } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendError } from "@/utils/frontendLog";
import { destroyWindowSafely } from "@/utils/destroyWindow";
import { windowDisplayName } from "@/types/window";
import type {
  WindowCloseDirtyEditor,
  WindowCloseRequest,
  WindowCloseOtherTab,
  WindowCloseSessionRow,
} from "@/types/window";
import "./CloseWindowDecisionDialog.css";
import { joinWords, quoteName } from "@/utils/joinWords";
import {
  windowCloseActivityLabel,
  windowCloseActivitySentence,
  windowCloseEndLabel,
  windowCloseOutcomeSentence,
  windowCloseRowOutcome,
} from "@/utils/windowClose";
import { servicesAtQuitSentence } from "@/utils/servicesAtQuit";
import { CutName } from "@/components/ui/TruncatedText";

/**
 * The close-with-live-tabs decision surface (#1903, epic #1899).
 *
 * When the OS requests a window's close and that window still owns a
 * non-persistent live session, {@link AppState.prepareWindowClose} raises this
 * dialog instead of silently killing sessions. It lists each owned session with
 * its outcome — persistent/agent sessions **detach** (keep going in the background),
 * non-persistent ones **would be terminated** — and offers three choices:
 *
 * - **Move tabs to another window** (safe primary) — re-parents every owned live
 *   tab so nothing is lost, then closes the now-empty window. Shown only when
 *   another window exists.
 * - **Close & end sessions** (destructive, red) — detaches persistent sessions,
 *   terminates non-persistent ones, then closes.
 * - **Cancel** — keep the window open.
 *
 * All-persistent and empty windows never reach this dialog; they close with a
 * toast (or silently) from {@link AppState.prepareWindowClose}.
 *
 * A window holding an editor with unsaved changes always reaches it,
 * so the close is never silent. "Move tabs" carries dirty file editors with
 * their unsaved buffer (#4412), and unsaved connection, tunnel and workspace
 * editors and an unsaved Settings panel with their form values (#4500, #4758),
 * so no editor kind blocks the move any more. A secret typed into one (a
 * password, a key passphrase) is never copied to another window: the dialog
 * names the typed secrets that do not move. Only an editor whose unsaved state
 * cannot be read at all (it is not mounted) still blocks the move, until the
 * user explicitly discards it here or opens it to save or discard. Without a
 * window to move to, unsaved editors are listed as discarded and the choices are
 * Cancel or "Discard & close".
 *
 * The window's other tabs (saved file editors, Settings, the log viewer, the
 * transfer view and so on) move too when the destination can reopen them
 * (#4501, #4751); the dialog names which ones move and which close with the
 * window, and says when a transfer view reopens unpaired because the terminal
 * it was paired with does not move.
 *
 * The same dialog answers an app quit (Cmd+Q / menu Quit, #4296) when the
 * request's `mode` is `"quit"`. Then "Quit" tells the backend this window
 * agrees (the backend exits the app once every window has), "Cancel" cancels
 * the whole quit, and moving tabs is not offered since every window is going.
 */
export function CloseWindowDecisionDialog() {
  const request = useAppStore((s) => s.pendingWindowClose);
  const setRequest = useAppStore((s) => s.setPendingWindowClose);
  const endWindowSessions = useAppStore((s) => s.endWindowSessions);
  const endStartingConnects = useAppStore((s) => s.endStartingConnects);
  const moveWindowSessionsToWindow = useAppStore((s) => s.moveWindowSessionsToWindow);
  const [targetLabel, setTargetLabel] = useState<string | undefined>(undefined);
  // Move is the safe, primary action: the dialog
  // starts on it, so Enter keeps the sessions. Without it, the Modal starts on
  // the first control of the body, never on the destructive one.
  const moveRef = useRef<HTMLButtonElement>(null);
  const endRef = useRef<HTMLButtonElement>(null);
  // The action the rows describe (#6474): the one the user is about to take,
  // so the focused or hovered button. It belongs to one request, so a new
  // close starts on the default again.
  const [preview, setPreview] = useState<{ request: WindowCloseRequest; action: RowAction }>();

  if (!request) return null;

  const others = request.otherWindows;
  const selected = targetLabel ?? others[0]?.label;
  const canMove = others.length > 0 && Boolean(selected);

  const isQuit = request.mode === "quit";
  const runs = request.runs ?? [];
  const services = request.services ?? [];

  const answerQuit = async (answer: () => Promise<void>) => {
    try {
      await answer();
    } catch (err) {
      frontendError("multi_window", `Answering the app quit failed: ${errorMessage(err)}`);
    }
  };

  const handleCancel = async () => {
    setRequest(null);
    if (isQuit) await answerQuit(cancelQuit);
  };

  const handleEnd = async () => {
    if (isQuit) {
      // The app exit ends the sessions; ending them here would leave this
      // window broken if another window cancels the quit.
      setRequest(null);
      await answerQuit(quitWindowReady);
      return;
    }
    await endWindowSessions();
    setRequest(null);
    await destroyWindowSafely(getCurrentWindow());
  };

  const count = request.sessions.length;
  // Connections still starting (#5112) are listed apart from the live sessions.
  const startingCount = request.sessions.filter((session) => session.starting).length;
  const liveCount = count - startingCount;
  // Running programs apart from idle prompts, as a tab or group close counts them (#6805).
  const activitySentence = windowCloseActivitySentence(request.sessions);
  const dirtyEditors = request.dirtyEditors ?? [];
  const dirtyCount = dirtyEditors.length;
  const { recording } = request;
  const movableCount = dirtyEditors.filter((editor) => editor.movable).length;
  const blockedEditors = dirtyEditors.filter((editor) => !editor.movable);
  // Move is offered when there is somewhere to go and something to carry; it
  // stays disabled while an editor would otherwise be discarded silently.
  const showMove = canMove && (count > 0 || movableCount > 0);
  const moveBlocked = blockedEditors.length > 0 || recording !== undefined;
  const otherTabs = request.otherTabs ?? [];
  // Movable form editors whose typed secrets stay behind (#4500).
  const secretEditors = dirtyEditors.filter(
    (editor) => editor.movable && (editor.clearedSecrets?.length ?? 0) > 0
  );

  const handleMove = async () => {
    if (!selected || moveBlocked) return;
    try {
      await moveWindowSessionsToWindow({ kind: "existing", label: selected });
    } catch (err) {
      // Nothing was handed off for good: keep the window and the dialog open so
      // the user can retry or choose another outcome.
      frontendError("multi_window", `Moving this window's tabs failed: ${errorMessage(err)}`);
      toast.failure({ title: `Couldn't move the tabs`, reason: err });
      return;
    }
    // A connection still starting does not move: end it before the window goes
    // so it is not left running once it finishes starting (#5112).
    await endStartingConnects();
    setRequest(null);
    await destroyWindowSafely(getCurrentWindow());
  };

  /** Leave the close (or the quit) and save the recording first (#5818). */
  const handleSaveRecording = async () => {
    setRequest(null);
    if (isQuit) await answerQuit(cancelQuit);
    const store = useAppStore.getState();
    if (store.recording) store.stopRecording();
    else store.setRecordingSaveOpen(true);
  };

  /** Explicit Discard of one blocked editor: close its tab without saving. */
  const handleDiscardEditor = async (editor: WindowCloseDirtyEditor) => {
    const store = useAppStore.getState();
    const located = locateTab(editor.tabId);
    if (located) {
      store.setEditorDirty(editor.tabId, false);
      store.setActiveTabGroup(located.groupId);
      store.closeTab(editor.tabId, located.panelId);
    }
    const remaining = dirtyEditors.filter((e) => e.tabId !== editor.tabId);
    if (
      count === 0 &&
      remaining.length === 0 &&
      !recording &&
      runs.length === 0 &&
      services.length === 0
    ) {
      // Nothing is left that closing would lose, so close as asked.
      setRequest(null);
      await destroyWindowSafely(getCurrentWindow());
      return;
    }
    setRequest({ ...request, dirtyEditors: remaining });
  };

  /**
   * Leave the close and open the blocked editor with its own unsaved-changes
   * prompt, where the user saves or discards it explicitly.
   */
  const handleReviewEditor = (editor: WindowCloseDirtyEditor) => {
    setRequest(null);
    const located = locateTab(editor.tabId);
    if (!located) return;
    const store = useAppStore.getState();
    store.setActiveTabGroup(located.groupId);
    store.setActiveTab(editor.tabId, located.panelId);
    store.setPendingCloseRequest({ tabId: editor.tabId, panelId: located.panelId });
  };
  const moveLabel =
    others.length === 1 && selected ? `Move tabs to ${windowDisplayName(selected)}` : "Move tabs";
  const destination = selected ? windowDisplayName(selected) : "";

  // The rows follow the focused or hovered button: Move by default (Enter
  // moves), the close outcome while the destructive button is focused or
  // hovered, and always when there is nowhere to move to.
  const rowAction: RowAction = !showMove
    ? "close"
    : preview?.request === request
      ? preview.action
      : "move";
  const previewAction = (action: RowAction) => setPreview({ request, action });
  /** On mouse leave, the rows go back to the focused button's outcome. */
  const previewFocused = () =>
    previewAction(document.activeElement === endRef.current ? "close" : "move");
  // Sessions the destructive button ends: every non-persistent one and every
  // connection still starting. Persistent ones only detach (#6474).
  const endedCount = request.sessions.filter(
    (session) => session.starting || session.outcome !== "detach"
  ).length;
  // The destructive button names everything it destroys (#6889): the sessions
  // it ends and the unsaved editors it discards.
  const endLabel = windowCloseEndLabel(isQuit, endedCount, dirtyCount);

  return (
    <Modal
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) void handleCancel();
      }}
      title={isQuit ? "Quit termiHub?" : "Close this window?"}
      description={
        count === 0 && dirtyCount === 0 && services.length > 0
          ? `What ${isQuit ? "quitting" : "closing"} does to the services.`
          : count > 0
            ? `What ${isQuit ? "quitting" : "closing"} does to this window's live sessions.`
            : `This window has unsaved ${dirtyCount > 0 ? "editors" : "input"} that ${
                isQuit ? "quitting" : "closing it"
              } would discard.`
      }
      moreBelowRows=".close-window-decision__row"
      data-testid="close-window-decision-dialog"
      initialFocusRef={showMove && !moveBlocked ? moveRef : undefined}
      footer={
        <>
          <Button
            variant="secondary"
            onClick={handleCancel}
            data-testid="close-window-decision-cancel"
          >
            Cancel
          </Button>
          <Button
            ref={endRef}
            variant="danger"
            onClick={handleEnd}
            onFocus={() => previewAction("close")}
            onMouseEnter={() => previewAction("close")}
            onMouseLeave={previewFocused}
            data-testid="close-window-decision-end"
          >
            {recording ? (
              <>
                <Trash2 className="li close-window-decision__button-icon" aria-hidden="true" />{" "}
                {isQuit ? "Quit" : "Close"} without saving
              </>
            ) : count === 0 && dirtyCount === 0 && services.length > 0 ? (
              <>
                <Power className="li close-window-decision__button-icon" aria-hidden="true" />{" "}
                {isQuit ? "Quit" : "Close"} &amp; stop services
              </>
            ) : endedCount > 0 ? (
              <>
                <Power className="li close-window-decision__button-icon" aria-hidden="true" />{" "}
                {endLabel}
              </>
            ) : (
              <>
                {dirtyCount > 0 ? (
                  <Trash2 className="li close-window-decision__button-icon" aria-hidden="true" />
                ) : (
                  <Power className="li close-window-decision__button-icon" aria-hidden="true" />
                )}{" "}
                {endLabel ??
                  (runs.length > 0
                    ? `${isQuit ? "Quit" : "Close"} and stop ${automationCount(runs.length)}`
                    : isQuit
                      ? "Quit"
                      : "Close window")}
              </>
            )}
          </Button>
          {showMove && (
            <Button
              ref={moveRef}
              variant="primary"
              onClick={handleMove}
              disabled={moveBlocked}
              onFocus={() => previewAction("move")}
              onMouseEnter={() => previewAction("move")}
              onMouseLeave={previewFocused}
              data-testid="close-window-decision-move"
            >
              <ArrowRight className="li" aria-hidden="true" /> {moveLabel}
            </Button>
          )}
        </>
      }
    >
      <div className="close-window-decision__lead">
        <MEANING_ICONS.warning
          className={`li close-window-decision__lead-icon ${MEANING_TONE_CLASS.warning}`}
          aria-hidden="true"
        />
        <div className="close-window-decision__lead-lines">
          {count > 0 && (
            <p data-testid="close-window-decision-lead-sessions">
              This window owns {sessionCountPhrase(liveCount, startingCount)}.
            </p>
          )}
          {activitySentence && (
            <p data-testid="close-window-decision-lead-activity">{activitySentence}</p>
          )}
          {count > 0 && showMove && (
            <p data-testid="close-window-decision-lead-move">
              {moveSentence(liveCount, startingCount)}
            </p>
          )}
          {count > 0 && (
            <p data-testid="close-window-decision-lead-close">
              {windowCloseOutcomeSentence(request.sessions, showMove ? 0 : runs.length, isQuit)}
            </p>
          )}
          {dirtyCount > 0 && (
            <p data-testid="close-window-decision-lead-editors">
              {showMove ? (
                <>
                  {dirtyCount} unsaved editor{dirtyCount === 1 ? "" : "s"}: moving keeps{" "}
                  {dirtyCount === 1 ? "it" : "them"}, closing discards{" "}
                  {dirtyCount === 1 ? "it" : "them"}.
                </>
              ) : (
                <>
                  {dirtyCount} unsaved editor{dirtyCount === 1 ? "" : "s"} will be discarded.
                </>
              )}
            </p>
          )}
          {recording && <p>The recording is not saved and will be lost.</p>}
          {runs.length > 0 && (count === 0 || showMove) && (
            <p>
              {automationCount(runs.length)} will be stopped
              {showMove ? ", also when the tabs move" : ""}.
            </p>
          )}
          {services.length > 0 && (
            <p data-testid="close-window-decision-services">{servicesAtQuitSentence(services)}</p>
          )}
        </div>
      </div>

      {showMove && moveBlocked && (
        <p
          className="close-window-decision__blocked"
          data-testid="close-window-decision-move-blocked"
        >
          {blockedEditors.length === 0 ? (
            "Save the recording to move the tabs."
          ) : (
            <>
              {blockedEditors.map((editor) => quoteName(editor.title)).join(", ")} can&apos;t be
              moved with unsaved changes. Save or discard{" "}
              {blockedEditors.length === 1 ? "it" : "them"} to move the tabs.
            </>
          )}
        </p>
      )}

      {showMove && secretEditors.length > 0 && <SecretsNote editors={secretEditors} />}

      {showMove && otherTabs.length > 0 && <MoveSummary otherTabs={otherTabs} />}

      {others.length > 1 && showMove && (
        <div className="close-window-decision__target">
          <span className="close-window-decision__target-label">Move to</span>
          <Select
            value={selected}
            onChange={setTargetLabel}
            options={others.map((w) => ({ value: w.label, label: windowDisplayName(w.label) }))}
            aria-label="Destination window"
            data-testid="close-window-decision-target"
          />
        </div>
      )}

      <div className="close-window-decision__rows">
        {(count > 0 || dirtyCount > 0) && (
          <p
            className="close-window-decision__rows-caption"
            data-testid="close-window-decision-rows-caption"
            aria-live="polite"
          >
            {rowAction === "move"
              ? `If you move the tabs to ${destination}:`
              : isQuit
                ? "If you quit:"
                : "If you close the window:"}
          </p>
        )}
        {request.sessions.map((session) => (
          <SessionRow
            key={session.tabId}
            session={session}
            action={rowAction}
            destination={destination}
          />
        ))}
        {recording && (
          <div className="close-window-decision__row" data-testid="close-window-decision-recording">
            <CircleDot className="li close-window-decision__row-icon" aria-hidden="true" />
            <span className="close-window-decision__row-name close-window-decision__row-name--wrap">
              Recording in <BreakableToken text={recording.tabTitle} />
            </span>
            <span className="close-window-decision__pill close-window-decision__pill--terminate">
              <Trash2 className="li" aria-hidden="true" /> Will be lost
            </span>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => void handleSaveRecording()}
              data-testid="close-window-decision-save-recording"
            >
              Save recording…
            </Button>
          </div>
        )}
        {runs.map((run) => (
          <div
            key={run.key}
            className="close-window-decision__row"
            data-testid={`close-window-decision-run-${run.key}`}
          >
            <MEANING_ICONS.automation
              className="li close-window-decision__row-icon"
              aria-hidden="true"
            />
            <span className="close-window-decision__row-name close-window-decision__row-name--wrap">
              <BreakableToken text={`“${run.name}”`} />{" "}
              {run.waiting ? "waits for you" : "is running"} in{" "}
              <BreakableToken text={run.tabTitle} />
            </span>
            <span className="close-window-decision__pill close-window-decision__pill--terminate">
              <MEANING_ICONS.stop className="li" aria-hidden="true" /> Will be stopped
            </span>
          </div>
        ))}
        {services.map((service) => (
          <div
            key={service.key}
            className="close-window-decision__row"
            data-testid={`close-window-decision-service-${service.key}`}
          >
            <MEANING_ICONS.service
              className="li close-window-decision__row-icon"
              aria-hidden="true"
            />
            <span className="close-window-decision__row-name close-window-decision__row-name--wrap">
              <BreakableToken
                text={`“${service.name}”${service.agent ? ` on agent ${service.agent}` : ""}`}
              />
              {service.open > 0
                ? ` · ${service.open} open connection${service.open === 1 ? "" : "s"}`
                : ""}
            </span>
            <span className="close-window-decision__pill close-window-decision__pill--terminate">
              <MEANING_ICONS.stop className="li" aria-hidden="true" /> Will be stopped
            </span>
          </div>
        ))}
        {dirtyEditors.map((editor) => (
          <div
            key={editor.tabId}
            className="close-window-decision__row"
            data-testid="close-window-decision-dirty-row"
          >
            <FileWarning className="li close-window-decision__row-icon" aria-hidden="true" />
            <span className="close-window-decision__row-name">
              <CutName text={editor.title} tooltip />
            </span>
            <span className="close-window-decision__row-type">editor</span>
            {rowAction === "close" ? (
              <span
                className="close-window-decision__pill close-window-decision__pill--terminate"
                data-testid="close-window-decision-outcome-discard"
              >
                <Trash2 className="li" aria-hidden="true" /> Unsaved — discarded
              </span>
            ) : editor.movable ? (
              <span
                className="close-window-decision__pill close-window-decision__pill--detach"
                data-testid="close-window-decision-outcome-move"
              >
                <ArrowRight className="li" aria-hidden="true" /> Unsaved — moves with tabs
              </span>
            ) : (
              <>
                <span
                  className="close-window-decision__pill close-window-decision__pill--terminate"
                  data-testid="close-window-decision-outcome-blocked"
                >
                  <BLOCKED_GLYPH className="li" aria-hidden="true" /> Can&apos;t be moved
                </span>
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => handleReviewEditor(editor)}
                  data-testid="close-window-decision-review-editor"
                >
                  Save or discard…
                </Button>
                <Button
                  variant="danger"
                  size="xs"
                  onClick={() => void handleDiscardEditor(editor)}
                  data-testid="close-window-decision-discard-editor"
                >
                  Discard changes
                </Button>
              </>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}

/** Which button's outcome the rows show (#6474). */
type RowAction = "move" | "close";

/** What moving does to the sessions: they move, a connection still starting ends (#5112). */
function moveSentence(liveCount: number, startingCount: number): string {
  if (startingCount === 0) return `Moving the tabs keeps ${liveCount === 1 ? "it" : "them"}.`;
  const starting = startingCount === 1 ? "the one still starting" : "the ones still starting";
  if (liveCount === 0) return `Moving the tabs ends ${startingCount === 1 ? "it" : "them"}.`;
  return `Moving the tabs keeps the open ${liveCount === 1 ? "session" : "sessions"} and ends ${starting}.`;
}

/** `1 automation` / `2 automations`. */
function automationCount(count: number): string {
  return `${count} automation${count === 1 ? "" : "s"}`;
}

/**
 * `2 open sessions`, `1 connection that is still starting`, or both joined:
 * what the window owns, for the lead sentence (#5112).
 */
function sessionCountPhrase(liveCount: number, startingCount: number): string {
  const parts: string[] = [];
  if (liveCount > 0) parts.push(`${liveCount} open session${liveCount === 1 ? "" : "s"}`);
  if (startingCount > 0) {
    parts.push(
      startingCount === 1
        ? "1 connection that is still starting"
        : `${startingCount} connections that are still starting`
    );
  }
  return joinWords(parts);
}

/** `"A"`, `"A" and "B"`, `"A", "B" and "C"`: quoted tab titles for prose. */
function quotedTitles(tabs: ReadonlyArray<{ title: string }>): string {
  return joinWords(tabs.map((tab) => quoteName(tab.title)));
}

/**
 * Says which secrets typed into a moving form editor stay behind (#4500,
 * #4758): a password or key passphrase is never copied out of its editor, so a
 * form editor reopens in the destination window with that field empty and the
 * Settings panel with its saved value, and the user types it again there.
 */
function SecretsNote({ editors }: { editors: ReadonlyArray<WindowCloseDirtyEditor> }) {
  return (
    <div
      className="close-window-decision__secrets"
      data-testid="close-window-decision-secrets-note"
    >
      <KeyRound className="li close-window-decision__secrets-icon" aria-hidden="true" />
      <div>
        {editors.map((editor) => {
          const secrets = editor.clearedSecrets ?? [];
          return (
            <p key={editor.tabId} data-testid="close-window-decision-secrets-row">
              {quoteName(editor.title)} moves without the {joinWords(secrets)} typed into it, since
              typed secrets are never copied to another window. Type{" "}
              {secrets.length === 1 ? "it" : "them"} again there.
            </p>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Says exactly which of the window's other tabs "Move tabs" reopens in the
 * destination window and which close with this window (#4501), and which
 * transfer views reopen unpaired because their terminal does not move (#4751).
 */
function MoveSummary({ otherTabs }: { otherTabs: ReadonlyArray<WindowCloseOtherTab> }) {
  const moving = otherTabs.filter((tab) => tab.movable);
  const closing = otherTabs.filter((tab) => !tab.movable);
  const unpaired = moving.filter((tab) => tab.unpaired);
  return (
    <p className="close-window-decision__summary" data-testid="close-window-decision-move-summary">
      {moving.length > 0 && (
        <>
          Moving also reopens {moving.length === 1 ? "this tab" : "these tabs"} there:{" "}
          {quotedTitles(moving)}.
        </>
      )}
      {moving.length > 0 && closing.length > 0 && " "}
      {closing.length > 0 && (
        <>
          {quotedTitles(closing)}{" "}
          {closing.length === 1 ? "can't be moved and closes" : "can't be moved and close"} with the
          window.
        </>
      )}
      {unpaired.length > 0 && (
        <span data-testid="close-window-decision-unpaired-note">
          {" "}
          {quotedTitles(unpaired)} {unpaired.length === 1 ? "opens" : "open"} unpaired there, since{" "}
          {unpaired.length === 1 ? "its terminal doesn't" : "their terminals don't"} move; the local
          side stays as it is.
        </span>
      )}
    </p>
  );
}

/** The tab group and panel currently holding `tabId` in this window, if any. */
function locateTab(tabId: string): { groupId: string; panelId: string } | null {
  for (const group of getLayoutTabGroups()) {
    for (const leaf of getAllLeaves(group.rootPanel)) {
      if (leaf.tabs.some((tab) => tab.id === tabId)) {
        return { groupId: group.id, panelId: leaf.id };
      }
    }
  }
  return null;
}

/**
 * One per-session row: icon, name, connection type, and the outcome pill of
 * the action the user is about to take (#6474): it moves to `destination`, or
 * closing detaches or ends it. A connection still starting (#5112) says so: it
 * is ended either way, and closed at once if it finishes starting afterwards.
 */
function SessionRow({
  session,
  action,
  destination,
}: {
  session: WindowCloseSessionRow;
  action: RowAction;
  destination: string;
}) {
  // Under Close, the pill says what ends (`Ends — running "make"`), so the
  // activity is not repeated beside the type (#6889).
  const closing = action === "close" && !session.starting;
  const activity = closing ? null : windowCloseActivityLabel(session);
  return (
    <div className="close-window-decision__row" data-testid="close-window-decision-row">
      <ConnectionTypeIcon
        type={session.connectionType}
        className="li close-window-decision__row-icon"
        aria-hidden
      />
      <span className="close-window-decision__row-name">
        <CutName text={session.title} tooltip />
      </span>
      <span className="close-window-decision__row-type">
        {session.connectionType}
        {activity && (
          <span
            className={`close-window-decision__row-activity close-window-decision__row-activity--${session.activity?.state}`}
            data-testid="close-window-decision-row-activity"
          >
            {" · "}
            {activity}
          </span>
        )}
      </span>
      {session.starting ? (
        <span
          className="close-window-decision__pill close-window-decision__pill--terminate"
          data-testid="close-window-decision-outcome-starting"
        >
          <LoaderCircle className="li" aria-hidden="true" /> Still starting — will be ended
        </span>
      ) : action === "move" ? (
        <span
          className="close-window-decision__pill close-window-decision__pill--detach"
          data-testid="close-window-decision-outcome-move"
        >
          <ArrowRight className="li" aria-hidden="true" /> Moves to {destination}
        </span>
      ) : session.outcome === "detach" ? (
        <span
          className="close-window-decision__pill close-window-decision__pill--detach"
          data-testid="close-window-decision-outcome-detach"
        >
          <MEANING_ICONS.keepsRunning className="li" aria-hidden="true" />{" "}
          {windowCloseRowOutcome(session)}
        </span>
      ) : (
        <span
          className="close-window-decision__pill close-window-decision__pill--terminate"
          data-testid="close-window-decision-outcome-terminate"
        >
          <Power className="li" aria-hidden="true" /> {windowCloseRowOutcome(session)}
        </span>
      )}
    </div>
  );
}
