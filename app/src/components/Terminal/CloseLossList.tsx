import type { ReactNode } from "react";
import { ArrowRight, FileWarning, LoaderCircle, Power, Save, Trash2 } from "lucide-react";
import { ConnectionTypeIcon } from "@/utils/connectionIcons";
import { useConnectionTypeName } from "@/utils/connectionTypeDisplayName";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Badge, Button, type BadgeTone } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { CutName } from "@/components/ui/TruncatedText";
import {
  windowCloseActivityLabel,
  windowCloseRowDisconnects,
  windowCloseRowOutcome,
} from "@/utils/windowClose";
import type { WindowCloseDirtyEditor, WindowCloseSessionRow } from "@/types/window";
import type { CloseLossSaves } from "./useCloseLossSaves";
import "./CloseLossList.css";

/** Which choice's outcome the rows show: moving the tabs, or closing (#6474). */
export type CloseLossAction = "move" | "close";

/** Props of {@link CloseLossList}. */
export interface CloseLossListProps {
  /**
   * The line above the rows: "If you close the panel:". The later window
   * groups of one quit dialog (#9150) leave it out; the first one says it.
   */
  caption?: string;
  /**
   * The window these rows belong to ("Main window", "Window 2"), when one quit
   * dialog lists the losses of several windows (#9150).
   */
  heading?: string;
  /** The sessions the close touches, each with its outcome. */
  sessions: ReadonlyArray<WindowCloseSessionRow>;
  /** The unsaved editors still to save: a saved one leaves the list. */
  editors: ReadonlyArray<WindowCloseDirtyEditor>;
  /** Whose outcome the pills show. */
  action: CloseLossAction;
  /** Where "Move" takes the tabs, for the move pills. */
  destination?: string;
  /** The per-row Save and "Save all" state of the dialog. */
  saves: CloseLossSaves;
  /**
   * Offer "Save all" beside the caption. A dialog whose footer has no "Save
   * all and close" (its primary keeps the tabs: Merge, Move tabs) offers it
   * here, so the footer stays on one row.
   */
  offerSaveAll?: boolean;
  /** Rows of the dialog's own between the sessions and the editors (a recording, runs). */
  children?: ReactNode;
  /** The move outcome of an editor that cannot move, with its own controls. */
  blockedEditor?: (editor: WindowCloseDirtyEditor) => ReactNode;
  /** Space it from the dialog message above it. */
  spaced?: boolean;
  /**
   * Leave the dialog for the editor of tab `tabId` (#9231): cancel the close,
   * so nothing is lost, and bring that editor into view. When set, an editor
   * row whose save failed offers "Show editor", since only the editor can
   * resolve why (not open, its own error, a conflict or password question).
   */
  onShowEditor?: (tabId: string) => void;
}

/**
 * The one list of what a close loses (#9148), shared by every close dialog: the
 * window close and Quit, a panel, a group, other groups, several tabs and a
 * workspace launch. One row per session and per unsaved editor, each with its
 * outcome pill ("Ends — running "make"", "Keeps in background", "Unsaved —
 * discarded"). Every unsaved editor row has Save, which runs that editor's own
 * save; a saved editor leaves the list, a failed save keeps its row and says
 * why. The dialogs describe the loss only here, never again in prose.
 */
export function CloseLossList({
  caption,
  sessions,
  editors,
  action,
  destination = "",
  saves,
  offerSaveAll,
  children,
  blockedEditor,
  spaced,
  heading,
  onShowEditor,
}: CloseLossListProps) {
  const showSaveAll = offerSaveAll === true && editors.length > 1;
  return (
    <div
      className={`close-loss${spaced ? " close-loss--spaced" : ""}`}
      data-testid="close-loss-list"
    >
      {(caption !== undefined || showSaveAll) && (
        <div className="close-loss__caption-row">
          {caption !== undefined && (
            <p className="close-loss__caption" data-testid="close-loss-caption" aria-live="polite">
              {caption}
            </p>
          )}
          {showSaveAll && (
            <Button
              variant="secondary"
              size="xs"
              icon={<Save className="li" aria-hidden="true" />}
              disabled={saves.busy}
              successFlash={false}
              errorToast={false}
              onClick={async () => {
                await saves.saveAll(editors.map((editor) => editor.tabId));
              }}
              data-testid="close-loss-save-all"
            >
              Save all
            </Button>
          )}
        </div>
      )}
      {heading && (
        <h3 className="close-loss__heading" data-testid="close-loss-heading">
          {heading}
        </h3>
      )}
      {sessions.map((session) => (
        <SessionRow
          key={session.tabId}
          session={session}
          action={action}
          destination={destination}
        />
      ))}
      {children}
      {editors.map((editor) => (
        <EditorRow
          key={editor.tabId}
          editor={editor}
          action={action}
          saves={saves}
          blocked={action === "move" && !editor.movable ? blockedEditor?.(editor) : undefined}
          onShowEditor={onShowEditor}
        />
      ))}
    </div>
  );
}

/** Props of {@link CloseLossRow}. */
export interface CloseLossRowProps {
  /** The row's glyph, sized by the list. */
  icon: ReactNode;
  /** The row's name. */
  name: ReactNode;
  /** A name that says where it is wraps instead of being cut (#6026). */
  wrapName?: boolean;
  /** The type word after the name ("ssh", "editor"). */
  type?: ReactNode;
  /** The outcome pill. */
  outcome: ReactNode;
  /** Controls at the row's end (Save, Save recording…). */
  actions?: ReactNode;
  "data-testid"?: string;
}

/** One row of the loss list; the dialogs draw their own rows (a recording, a run) with it. */
export function CloseLossRow({
  icon,
  name,
  wrapName,
  type,
  outcome,
  actions,
  ...rest
}: CloseLossRowProps) {
  return (
    <div className="close-loss__row" data-testid={rest["data-testid"]}>
      <span className="close-loss__row-icon">{icon}</span>
      <span className={`close-loss__row-name${wrapName ? " close-loss__row-name--wrap" : ""}`}>
        {name}
      </span>
      {type !== undefined && <span className="close-loss__row-type">{type}</span>}
      {outcome}
      {actions}
    </div>
  );
}

/**
 * The shared badge tone of each outcome (#9715): a kept session is a check that
 * passed (`success`), lost work is the urgent case (`danger`), and a session that
 * only disconnects (#9592: a remote desktop or file browser whose remote side keeps
 * running) is `neutral`. See docs/design-system.md > Status badges.
 */
const OUTCOME_TONE: Record<"keep" | "lose" | "neutral", BadgeTone> = {
  keep: "success",
  lose: "danger",
  neutral: "neutral",
};

/**
 * The outcome pill, drawn by the shared `Badge` (#9715): kept (`success`), lost
 * (`danger`), or only disconnected (`neutral`, #9592). `icon` is an `ICON_SIZE.xs` glyph; it says the outcome, so
 * the tone is never told by colour alone.
 */
export function CloseLossPill({
  tone,
  icon,
  children,
  testId,
}: {
  tone: "keep" | "lose" | "neutral";
  icon: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <Badge tone={OUTCOME_TONE[tone]} icon={icon} data-testid={testId}>
      {children}
    </Badge>
  );
}

/**
 * An unsaved editor: its outcome and Save, and why a save failed, with "Show
 * editor" beside Save once it failed (#9231).
 */
function EditorRow({
  editor,
  action,
  saves,
  blocked,
  onShowEditor,
}: {
  editor: WindowCloseDirtyEditor;
  action: CloseLossAction;
  saves: CloseLossSaves;
  blocked?: ReactNode;
  onShowEditor?: (tabId: string) => void;
}) {
  const error = saves.errors[editor.tabId];
  const errorId = `close-loss-error-${editor.tabId}`;
  return (
    <>
      <CloseLossRow
        data-testid="close-loss-editor-row"
        icon={<FileWarning className="li" aria-hidden="true" />}
        name={<CutName text={editor.title} tooltip />}
        type="editor"
        outcome={
          blocked ??
          (action === "close" ? (
            <CloseLossPill
              tone="lose"
              icon={<Trash2 size={ICON_SIZE.xs} aria-hidden="true" />}
              testId="close-loss-outcome-discard"
            >
              Unsaved — discarded
            </CloseLossPill>
          ) : (
            <CloseLossPill
              tone="keep"
              icon={<ArrowRight size={ICON_SIZE.xs} aria-hidden="true" />}
              testId="close-loss-outcome-move"
            >
              Unsaved — moves with tabs
            </CloseLossPill>
          ))
        }
        actions={
          <>
            {error && onShowEditor && (
              <Button
                variant="secondary"
                size="xs"
                aria-label={`Show editor of ${editor.title}`}
                aria-describedby={errorId}
                onClick={() => onShowEditor(editor.tabId)}
                data-testid="close-loss-show-editor"
              >
                Show editor
              </Button>
            )}
            <Button
              variant="secondary"
              size="xs"
              disabled={saves.busy && !saves.pending.has(editor.tabId)}
              successFlash={false}
              errorToast={false}
              aria-label={`Save ${editor.title}`}
              aria-describedby={error ? errorId : undefined}
              onClick={async () => {
                await saves.save(editor.tabId);
              }}
              data-testid="close-loss-save"
            >
              Save
            </Button>
          </>
        }
      />
      {error && (
        <p
          id={errorId}
          className="close-loss__row-error"
          role="alert"
          data-testid="close-loss-save-error"
        >
          <MEANING_ICONS.failure
            className={`li ${MEANING_TONE_CLASS.failure}`}
            aria-hidden="true"
          />{" "}
          {error}
        </p>
      )}
    </>
  );
}

/**
 * One session: icon, name, connection type, and the outcome pill of the choice
 * the user is about to take (#6474): it moves to `destination`, or closing
 * detaches, disconnects (#9592) or ends it. A connection still starting (#5112) says so: it is
 * ended either way.
 */
function SessionRow({
  session,
  action,
  destination,
}: {
  session: WindowCloseSessionRow;
  action: CloseLossAction;
  destination: string;
}) {
  // Under Close, the pill says what ends (`Ends — running "make"`), so the
  // activity is not repeated beside the type (#6889).
  const closing = action === "close" && !session.starting;
  const activity = closing ? null : windowCloseActivityLabel(session);
  // The kind as the palette names it, never the raw type id (#9945).
  const typeName = useConnectionTypeName();
  return (
    <CloseLossRow
      data-testid="close-loss-session-row"
      icon={<ConnectionTypeIcon type={session.connectionType} className="li" aria-hidden />}
      name={<CutName text={session.title} tooltip />}
      type={
        <>
          {typeName(session.connectionType)}
          {activity && (
            <span
              className={`close-loss__row-activity close-loss__row-activity--${session.activity?.state}`}
              data-testid="close-loss-row-activity"
            >
              {" · "}
              {activity}
            </span>
          )}
        </>
      }
      outcome={
        session.starting ? (
          <CloseLossPill
            tone="lose"
            icon={<LoaderCircle size={ICON_SIZE.xs} aria-hidden="true" />}
            testId="close-loss-outcome-starting"
          >
            Still starting — will be ended
          </CloseLossPill>
        ) : action === "move" ? (
          <CloseLossPill
            tone="keep"
            icon={<ArrowRight size={ICON_SIZE.xs} aria-hidden="true" />}
            testId="close-loss-outcome-move"
          >
            Moves to {destination}
          </CloseLossPill>
        ) : session.outcome === "detach" ? (
          <CloseLossPill
            tone="keep"
            icon={<MEANING_ICONS.keepsRunning size={ICON_SIZE.xs} aria-hidden="true" />}
            testId="close-loss-outcome-detach"
          >
            {windowCloseRowOutcome(session)}
          </CloseLossPill>
        ) : windowCloseRowDisconnects(session) ? (
          // A remote desktop or file browser only disconnects (#9592): the
          // disconnect glyph, neutral unless the close stops a transfer.
          <CloseLossPill
            tone={session.paneTransfer ? "lose" : "neutral"}
            icon={<MEANING_ICONS.disconnect size={ICON_SIZE.xs} aria-hidden="true" />}
            testId="close-loss-outcome-disconnect"
          >
            {windowCloseRowOutcome(session)}
          </CloseLossPill>
        ) : (
          <CloseLossPill
            tone="lose"
            icon={<Power size={ICON_SIZE.xs} aria-hidden="true" />}
            testId="close-loss-outcome-terminate"
          >
            {windowCloseRowOutcome(session)}
          </CloseLossPill>
        )
      }
    />
  );
}
