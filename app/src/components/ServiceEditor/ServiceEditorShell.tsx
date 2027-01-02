import {
  Fragment,
  useEffect,
  type KeyboardEventHandler,
  type ReactNode,
  type RefObject,
  type FocusEvent,
} from "react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import {
  BreakableToken,
  ModalFootStatus,
  TOAST_AVOID_FORM_PROPS,
  TOAST_AVOID_PROPS,
} from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import { focusRovingTab, rovingTabIndexFromKey } from "@/utils/rovingTablist";
import { useEditorFocus, useEditorViews, type EditorField, type EditorView } from "./editorView";
import { Callout } from "@/components/ui/Callout";
import { STILL_NEEDED_PART_SEPARATOR } from "@/components/ui/stillNeeded";
import "./ServiceEditor.css";

interface ServiceEditorShellProps {
  testId: string;
  isVisible: boolean;
  /** What the user wants to do, or the name of what is edited. */
  title: string;
  /** The technical name; a workspace editor has none. */
  subtitle?: ReactNode;
  /** Shows the kinds, while they do not show. */
  onChangeType?: () => void;
  /** Marks the fields, see `useRevealOnSave`. */
  rootProps?: { ref: RefObject<HTMLDivElement>; onBlurCapture: (event: FocusEvent) => void };
  onKeyDown?: KeyboardEventHandler;
  /**
   * Why it cannot be saved yet, or what Save will do; see {@link footerNote}.
   * A "Still needed" line comes as an info `InlineStatus`, as in every editor.
   */
  note?: ReactNode;
  /**
   * Cancel, Save and Save and start, in this order. A page with nothing to
   * save (the HTTP monitor page showing only a monitor's checks) leaves it
   * and the note out, and draws no footer.
   */
  actions?: ReactNode;
  children: ReactNode;
  /** A saved one's Activity, the second sub-tab (#6028, slice 9). */
  activity?: ReactNode;
  view?: EditorView;
  onView?: (view: EditorView) => void;
}

const VIEWS: readonly EditorView[] = ["settings", "activity"];
const VIEW_LABEL = {
  settings: "service.editor.settings",
  activity: "service.action.activity",
} as const;
const VIEW_TEST_IDS = {
  settings: { "data-testid": "service-editor-view-settings" },
  activity: { "data-testid": "service-editor-view-activity" },
} as const;

/**
 * The one style of the service editors (#6028, slices 7 and 8): what it is for on
 * top, the fields in between, and Save always on screen, with the reason on its
 * own row above it while it cannot save (`ModalFootStatus`, #9713). The workspace editor shares it (#8544), so its Save stays
 * on screen in a small window too.
 */
export function ServiceEditorShell({
  testId,
  isVisible,
  title,
  subtitle,
  onChangeType,
  rootProps,
  onKeyDown,
  note,
  actions,
  children,
  activity,
  view = "settings",
  onView,
}: ServiceEditorShellProps) {
  const showsActivity = activity !== undefined && view === "activity";
  return (
    <div
      className={`service-editor ${isVisible ? "" : "service-editor--hidden"}`}
      // Hidden from the document too, not only by its look: a background tab's
      // editor shares its field testids with the one on screen (#6319).
      hidden={!isVisible}
      data-testid={testId}
      // Not a control: it catches the editor's shortcuts bubbling up from its fields.
      role="presentation"
      onKeyDown={onKeyDown}
    >
      <div className="service-editor__header">
        <h2 className="service-editor__title" data-testid={`${testId}-title`}>
          <BreakableToken text={title} />
        </h2>
        {(subtitle !== undefined || onChangeType) && (
          <p className="service-editor__subtitle" data-testid={`${testId}-subtitle`}>
            {subtitle}
            {onChangeType && (
              <>
                {" "}
                <button
                  type="button"
                  className="service-editor__link"
                  onClick={onChangeType}
                  data-testid={`${testId}-change-type`}
                >
                  {t("service.editor.changeType")}
                </button>
              </>
            )}
          </p>
        )}
        {activity !== undefined && (
          // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- a roving-tabindex tablist: focus lives on its tabs (WAI-ARIA APG), and this catches their keys
          <div
            className="service-editor__views"
            role="tablist"
            aria-label={t("service.editor.views")}
            onKeyDown={(e) => {
              const current = rovingTabIndexFromKey(e);
              if (current !== -1) focusRovingTab(e, current);
            }}
          >
            {VIEWS.map((item) => (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={view === item}
                tabIndex={view === item ? 0 : -1}
                className={`service-editor__view ${view === item ? "service-editor__view--active" : ""}`}
                onClick={() => onView?.(item)}
                {...VIEW_TEST_IDS[item]}
              >
                {t(VIEW_LABEL[item])}
              </button>
            ))}
          </div>
        )}
      </div>
      {showsActivity && (
        <div
          className="service-editor__activity"
          role="tabpanel"
          data-testid={`${testId}-activity`}
        >
          {activity}
        </div>
      )}
      <div
        hidden={showsActivity}
        className="service-editor__form"
        data-testid={`${testId}-form`}
        {...rootProps}
        {...TOAST_AVOID_FORM_PROPS}
      >
        <div className="service-editor__fields">{children}</div>
      </div>
      {(actions !== undefined || hasNote(note)) && (
        <div className="service-editor__footer" hidden={showsActivity}>
          <div
            className="service-editor__actions"
            data-testid={`${testId}-actions`}
            {...TOAST_AVOID_PROPS}
          >
            {/* Its own full-width row above the actions, every editor's status row
              (#9665, #9713): beside three buttons it wrapped to a narrow column. */}
            {hasNote(note) && (
              <ModalFootStatus className="service-editor__note" data-testid={`${testId}-note`}>
                {note}
              </ModalFootStatus>
            )}
            {actions}
          </div>
        </div>
      )}
    </div>
  );
}

/** Whether the footer has anything to say: an empty note draws no row. */
function hasNote(note: ReactNode): boolean {
  if (note === null || note === undefined || note === false || note === "") return false;
  return !Array.isArray(note) || note.length > 0;
}

/**
 * "New service · Web server (HTTP)", or what a saved one is. While it runs it
 * says so (#6117), and that saved changes wait for a restart only when
 * they do (#6774).
 */
export function editorSubtitle(
  isNew: boolean,
  technical: string,
  running = false,
  restartPending = false
): string {
  if (isNew) return tf("service.editor.new", { technical });
  if (!running) return technical;
  return tf(restartPending ? "service.editor.runningPending" : "service.editor.running", {
    technical,
  });
}

/**
 * When a service starts, said beside Save while it can save (#6221): the start
 * options are below the fields, so one saved at once must not start by surprise.
 * `session` names the SSH server whose sessions start it, for a tunnel that does.
 */
export function startModeNote(autoStart: boolean, session?: string): string {
  if (session !== undefined) {
    return tf(autoStart ? "service.editor.startsWithBoth" : "service.editor.startsWithSession", {
      server: session,
    });
  }
  return t(autoStart ? "service.editor.startsWithTermiHub" : "service.editor.startsByHand");
}

/** What the footer of a saved service's editor offers while the service runs. */
export interface RunningFooter {
  /** "Save, apply later": only with a change to save. */
  canSave: boolean;
  /** The run button: with a change, or saved changes it does not run with yet. */
  canRun: boolean;
  /** Nothing new to save: the run button only restarts, and says "Restart". */
  onlyRestart: boolean;
  /** Beside Save: when the changes apply, or that there are none. */
  note: string;
}

/**
 * The footer of an editor while its service runs (#7873): an unchanged draft
 * never restarts it, and the note says when changes apply. `undefined` while
 * it does not run, when the start mode is the note.
 */
export function runningFooter(
  active: boolean,
  isDirty: boolean,
  restartPending: boolean
): RunningFooter | undefined {
  if (!active) return undefined;
  return {
    canSave: isDirty,
    canRun: isDirty || restartPending,
    onlyRestart: !isDirty && restartPending,
    note: t(isDirty || restartPending ? "service.editor.afterRestart" : "service.editor.noChanges"),
  };
}

/** What the user should know before saving, beside the field it is about. */
export function ServiceEditorWarning({
  testId,
  children,
}: {
  testId: string;
  children: ReactNode;
}) {
  return (
    <Callout
      tone="warning"
      role="status"
      icon={<MEANING_ICONS.warning aria-hidden="true" className={MEANING_TONE_CLASS.warning} />}
      data-testid={testId}
    >
      {children}
    </Callout>
  );
}

/**
 * The footer's note from its parts, in order, between them the separator of
 * the "Still needed: … · Fix: …" line: "Still needed: the folder · Port 8080
 * is taken" (#8418). A part that is `null`, `false` or `undefined` is left out.
 */
export function footerNote(parts: ReadonlyArray<ReactNode>): ReactNode {
  const shown = parts.filter((part) => part !== null && part !== false && part !== undefined);
  return shown.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && STILL_NEEDED_PART_SEPARATOR}
      {part}
    </Fragment>
  ));
}

/**
 * A "Still needed" link (#8418, as the connection editor's #7912): show the
 * errors, then go to the field. `selector` finds the field in `root`; a group
 * (who can open it) is entered at its chosen option, else its first control.
 */
export function goToServiceField(
  root: HTMLElement | null,
  selector: string | undefined,
  revealAndFocus: () => void
): void {
  revealAndFocus();
  const found = selector ? root?.querySelector<HTMLElement>(selector) : null;
  if (!found) return;
  const field = found.matches("input, select, textarea, button")
    ? found
    : (found.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ??
      found.querySelector<HTMLElement>("input, select, textarea, button, [tabindex]") ??
      found);
  field.scrollIntoView?.({ block: "center" });
  field.focus();
}

/**
 * Go to the part of the editor of service `id` that a step opened it at
 * (#10161), as a "Still needed" link goes to its field, but without showing
 * errors: Choose who can open it lands on the chosen option of that group.
 * `selectors` find each part in `root`. Once there, the request is done, so
 * the editor opened again later starts where it always does. Call it after
 * the editor's own first focus, which it then overrides.
 */
export function useServiceFieldFocus(
  id: string | undefined,
  root: RefObject<HTMLElement | null>,
  selectors: Readonly<Record<EditorField, string>>
): void {
  const request = useEditorFocus(id);
  const field = request?.field;
  const nonce = request?.nonce;
  useEffect(() => {
    if (!id || !field || nonce === undefined) return;
    goToServiceField(root.current, selectors[field], () => {});
    useEditorViews.getState().focused(id);
  }, [id, field, nonce, root, selectors]);
}
