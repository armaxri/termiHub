import { useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ArrowRight, CircleDot, KeyRound, Power, Save, Trash2 } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { BLOCKED_GLYPH } from "@/components/Sidebar/wordMark";
import { BreakableToken, Button, ConfirmDialog, Select, toast } from "@/components/ui";
import type { ConfirmFooterAction } from "@/components/ui/ConfirmDialog";
import { useAppStore } from "@/store/appStore";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { getAllLeaves } from "@/utils/panelTree";
import { cancelQuit, quitWindowReady } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendError } from "@/utils/frontendLog";
import { destroyWindowSafely } from "@/utils/destroyWindow";
import { windowDisplayName, windowPickerHint } from "@/utils/windowPicker";
import type {
  WindowCloseDirtyEditor,
  WindowCloseRequest,
  WindowCloseOtherTab,
} from "@/types/window";
import "./CloseWindowDecisionDialog.css";
import { joinWords, quoteName } from "@/utils/joinWords";
import { windowCloseEndLabel, windowCloseIsAppWide, windowCloseWords } from "@/utils/windowClose";
import { servicesAtQuitSentence } from "@/utils/servicesAtQuit";
import { QuitServiceRows } from "./QuitServiceRows";
import { CloseLossList, CloseLossPill, CloseLossRow, type CloseLossAction } from "./CloseLossList";
import { useCloseLossSaves } from "./useCloseLossSaves";
import { SavesIncompleteError, saveAllLabel } from "./closeLossSaveAll";

// The footer's test ids, as literals for the testid catalog (#8693): the
// confirm button is Move tabs, Save all, or the red close when there is no
// safe primary.
const moveTestId = "close-window-decision-move";
const saveAllTestId = "close-window-decision-save-all";
const endTestId = "close-window-decision-end";

/**
 * The close-with-live-tabs decision surface (#1903, epic #1899).
 *
 * When the OS requests a window's close and that window still owns a
 * non-persistent live session, {@link AppState.prepareWindowClose} raises this
 * dialog instead of silently killing sessions. The shared loss list
 * ({@link CloseLossList}, #9148) shows each owned session with its outcome
 * — persistent/agent sessions **detach** (keep going in the background),
 * non-persistent ones **would be terminated** — and each unsaved editor with
 * its own Save. The footer is the shared {@link ConfirmDialog} footer on one
 * row (#9151): Cancel, the red close, and the safe primary:
 *
 * - **Move tabs to another window** — re-parents every owned live tab so
 *   nothing is lost, then closes the now-empty window. Shown only when another
 *   window exists; the list then offers "Save all" for the editors.
 * - **Save all and close / quit** — with no window to move to and unsaved
 *   editors: saves each through its own save, and goes on only when every save
 *   wrote. A failed or cancelled save keeps the dialog open and closes nothing.
 * - **Close & end sessions** (destructive, red) — detaches persistent sessions,
 *   terminates non-persistent ones, discards what is unsaved, then closes.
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
 * user explicitly discards it here or opens it to save or discard.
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
 *
 * A restart termiHub starts ("Restart to update", "Restore and restart", "Undo
 * and restart", #8569) asks the same question as a quit, in every window, with
 * the words of that restart: "Restart termiHub to update?" and a red "Restart
 * and update, end 1 session". Cancel keeps everything and calls the restart off.
 */
export function CloseWindowDecisionDialog() {
  const request = useAppStore((s) => s.pendingWindowClose);
  // Mounted per request, so a new close starts with nothing saved.
  return request ? <DecisionDialog request={request} /> : null;
}

/** Props of {@link DecisionDialog}. */
interface DecisionDialogProps {
  request: WindowCloseRequest;
}

/** The decision for one pending window close, quit or restart. */
function DecisionDialog({ request }: DecisionDialogProps) {
  const setRequest = useAppStore((s) => s.setPendingWindowClose);
  const endWindowSessions = useAppStore((s) => s.endWindowSessions);
  const endStartingConnects = useAppStore((s) => s.endStartingConnects);
  const moveWindowSessionsToWindow = useAppStore((s) => s.moveWindowSessionsToWindow);
  const saves = useCloseLossSaves();
  const [targetLabel, setTargetLabel] = useState<string | undefined>(undefined);
  // The footer action the rows describe (#6474): the one the user is about to
  // take, so the focused or hovered button.
  const [preview, setPreview] = useState<ConfirmFooterAction | undefined>(undefined);

  const others = request.otherWindows;
  const selected = targetLabel ?? others[0]?.label;
  const canMove = others.length > 0 && Boolean(selected);

  // A quit and a restart termiHub starts (#8569) answer for the whole app.
  const isQuit = windowCloseIsAppWide(request.mode);
  const words = windowCloseWords(request.mode);
  const runs = request.runs ?? [];
  const services = request.services ?? [];
  const count = request.sessions.length;
  // A saved editor leaves the loss (#9148).
  const dirtyEditors = (request.dirtyEditors ?? []).filter((e) => !saves.saved.has(e.tabId));
  const dirtyCount = dirtyEditors.length;
  const { recording } = request;
  const movableCount = dirtyEditors.filter((editor) => editor.movable).length;
  const blockedEditors = dirtyEditors.filter((editor) => !editor.movable);
  // Move is offered when there is somewhere to go and something to carry; it
  // stays disabled while an editor would otherwise be discarded silently.
  const showMove = canMove && (count > 0 || movableCount > 0);
  const moveBlocked = blockedEditors.length > 0 || recording !== undefined;
  // With nowhere to move to, saving the editors is the safe primary (#9148).
  const showSaveAll = !showMove && dirtyCount > 0;
  const otherTabs = request.otherTabs ?? [];
  // Movable form editors whose typed secrets stay behind (#4500).
  const secretEditors = dirtyEditors.filter(
    (editor) => editor.movable && (editor.clearedSecrets?.length ?? 0) > 0
  );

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

  /** Save every unsaved editor, then close or quit; a failed save stops it. */
  const handleSaveAll = async () => {
    if (!(await saves.saveAll(dirtyEditors.map((editor) => editor.tabId)))) {
      throw new SavesIncompleteError();
    }
    await handleEnd();
  };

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

  // The rows follow the focused or hovered button: Move by default (it starts
  // focused), the close outcome while the red button is focused or hovered,
  // and always when there is nowhere to move to.
  const rowAction: CloseLossAction = !showMove
    ? "close"
    : preview === "alternate"
      ? "close"
      : "move";
  // Sessions the destructive button ends: every non-persistent one and every
  // connection still starting. Persistent ones only detach (#6474).
  const endedCount = request.sessions.filter(
    (session) => session.starting || session.outcome !== "detach"
  ).length;
  // The destructive button names everything it destroys (#6889): the sessions
  // it ends and the unsaved editors it discards.
  // Beside "Save all and …" it leads with the plain verb, so the row fits (#9151).
  const endLabel = windowCloseEndLabel(
    request.mode ?? "close",
    endedCount,
    dirtyCount,
    showSaveAll
  );
  const servicesOnly = count === 0 && dirtyCount === 0 && services.length > 0;
  const endIcon =
    recording || (endedCount === 0 && dirtyCount > 0) ? (
      <Trash2 className="li" aria-hidden="true" />
    ) : (
      <Power className="li" aria-hidden="true" />
    );
  const endText = recording
    ? `${words.verb} without saving`
    : servicesOnly
      ? `${words.verb} & stop services`
      : (endLabel ??
        (runs.length > 0
          ? `${words.verb}${words.verb.includes(" and ") ? "," : " and"} stop ${automationCount(runs.length)}`
          : isQuit
            ? words.verb
            : "Close window"));
  const primary = showMove ? "move" : showSaveAll ? "saveAll" : null;
  const hasLoss = count > 0 || dirtyCount > 0 || recording !== undefined || runs.length > 0;

  return (
    <ConfirmDialog
      open
      title={words.title}
      description={
        servicesOnly
          ? `What ${words.doing} does to the services.`
          : count > 0
            ? `What ${words.doing} does to this window's live sessions.`
            : `This window has unsaved ${dirtyCount > 0 ? "editors" : "input"} that ${
                isQuit ? words.doing : "closing it"
              } would discard.`
      }
      // Cancel, the red close and the primary on one row (#9151).
      size="lg"
      moreBelowRows=".close-loss__row, .oc-row"
      data-testid="close-window-decision-dialog"
      testIdBase="close-window-decision"
      onCancel={() => void handleCancel()}
      // Enter takes the safe primary only; the red close needs a click.
      confirmOnEnter={primary !== null && !(primary === "move" && moveBlocked)}
      initialFocus={primary === "move" && !moveBlocked ? "confirm" : "cancel"}
      onActionPreview={setPreview}
      confirmErrorToast={primary !== "saveAll"}
      {...(primary === "move"
        ? {
            confirmLabel: moveLabel,
            confirmVariant: "primary" as const,
            confirmIcon: <ArrowRight className="li" aria-hidden="true" />,
            confirmTestId: moveTestId,
            confirmDisabled: moveBlocked,
            onConfirm: handleMove,
          }
        : primary === "saveAll"
          ? {
              confirmLabel: saveAllLabel(words.short.toLowerCase()),
              confirmVariant: "primary" as const,
              confirmIcon: <Save className="li" aria-hidden="true" />,
              confirmTestId: saveAllTestId,
              confirmDisabled: saves.busy,
              onConfirm: handleSaveAll,
            }
          : {
              confirmLabel: endText,
              confirmVariant: "danger" as const,
              confirmIcon: endIcon,
              confirmTestId: endTestId,
              onConfirm: handleEnd,
            })}
      alternateAction={
        primary
          ? {
              label: endText,
              variant: "danger",
              icon: endIcon,
              onClick: handleEnd,
              testId: endTestId,
            }
          : undefined
      }
    >
      <div className="close-window-decision__lead">
        <MEANING_ICONS.warning
          className={`li close-window-decision__lead-icon ${MEANING_TONE_CLASS.warning}`}
          aria-hidden="true"
        />
        <div className="close-window-decision__lead-lines">
          {hasLoss && (
            <p data-testid="close-window-decision-lead">
              {showMove
                ? `Move the tabs to keep everything, or ${isQuit ? words.verb.toLowerCase() : "close the window"} and lose what's marked below.`
                : `${capitalized(words.doing)} loses what's marked below.`}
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
            options={others.map((w) => ({
              value: w.label,
              label: windowDisplayName(w.label),
              description: windowPickerHint(w) ?? undefined,
            }))}
            aria-label="Destination window"
            data-testid="close-window-decision-target"
          />
        </div>
      )}

      <CloseLossList
        caption={
          rowAction === "move"
            ? `If you move the tabs to ${destination}:`
            : isQuit
              ? `If you ${words.verb.toLowerCase()}:`
              : "If you close the window:"
        }
        sessions={request.sessions}
        editors={dirtyEditors}
        action={rowAction}
        destination={destination}
        saves={saves}
        offerSaveAll={primary !== "saveAll"}
        blockedEditor={(editor) => (
          <>
            <CloseLossPill
              tone="lose"
              icon={<BLOCKED_GLYPH className="li" aria-hidden="true" />}
              testId="close-window-decision-outcome-blocked"
            >
              Can&apos;t be moved
            </CloseLossPill>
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
      >
        {recording && (
          <CloseLossRow
            data-testid="close-window-decision-recording"
            icon={<CircleDot className="li" aria-hidden="true" />}
            name={
              <>
                Recording in <BreakableToken text={recording.tabTitle} />
              </>
            }
            wrapName
            outcome={
              <CloseLossPill tone="lose" icon={<Trash2 className="li" aria-hidden="true" />}>
                Will be lost
              </CloseLossPill>
            }
            actions={
              <Button
                variant="secondary"
                size="xs"
                onClick={() => void handleSaveRecording()}
                data-testid="close-window-decision-save-recording"
              >
                Save recording…
              </Button>
            }
          />
        )}
        {runs.map((run) => (
          <CloseLossRow
            key={run.key}
            data-testid={`close-window-decision-run-${run.key}`}
            icon={<MEANING_ICONS.automation className="li" aria-hidden="true" />}
            name={
              <>
                <BreakableToken text={`“${run.name}”`} />{" "}
                {run.waiting ? "waits for you" : "is running"} in{" "}
                <BreakableToken text={run.tabTitle} />
              </>
            }
            wrapName
            outcome={
              <CloseLossPill
                tone="lose"
                icon={<MEANING_ICONS.stop className="li" aria-hidden="true" />}
              >
                Will be stopped
              </CloseLossPill>
            }
          />
        ))}
        {services.length > 0 && <QuitServiceRows services={services} />}
      </CloseLossList>
    </ConfirmDialog>
  );
}

/** `Closing`, `Quitting`, `Restarting`. */
function capitalized(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** `1 automation` / `2 automations`. */
function automationCount(count: number): string {
  return `${count} automation${count === 1 ? "" : "s"}`;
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
