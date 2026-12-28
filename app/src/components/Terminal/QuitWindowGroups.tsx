import { CircleDot, Trash2 } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { BreakableToken, Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { otherWindowEditorKey } from "@/hooks/quitAcrossWindows";
import { windowDisplayName } from "@/types/window";
import type {
  QuitWindowLosses,
  WindowCloseDirtyEditor,
  WindowCloseRecording,
  WindowCloseRequest,
  WindowCloseRun,
  WindowCloseService,
} from "@/types/window";
import { QuitServiceRows } from "./QuitServiceRows";
import { CloseLossList, CloseLossPill, CloseLossRow } from "./CloseLossList";
import type { CloseLossSaves } from "./useCloseLossSaves";

/** Props of {@link WindowLossRows}. */
export interface WindowLossRowsProps {
  recording?: WindowCloseRecording;
  runs: readonly WindowCloseRun[];
  services: readonly WindowCloseService[];
  /** "Save recording…": leave the close or quit and save it (#5818). */
  onSaveRecording: () => void;
}

/**
 * A window's own rows of the loss list beside its sessions and editors: the
 * recording that would be lost (#5818), the automations that stop (#6026) and
 * the services that stop with the app (#6028). The close dialog and every
 * window group of the one quit dialog (#9150) draw them with this.
 */
export function WindowLossRows({
  recording,
  runs,
  services,
  onSaveRecording,
}: WindowLossRowsProps) {
  return (
    <>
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
            <CloseLossPill tone="lose" icon={<Trash2 size={ICON_SIZE.xs} aria-hidden="true" />}>
              Will be lost
            </CloseLossPill>
          }
          actions={
            <Button
              variant="secondary"
              size="xs"
              onClick={onSaveRecording}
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
              icon={<MEANING_ICONS.stop size={ICON_SIZE.xs} aria-hidden="true" />}
            >
              Will be stopped
            </CloseLossPill>
          }
        />
      ))}
      {services.length > 0 && <QuitServiceRows services={services} />}
    </>
  );
}

/**
 * The dialog's saves seen from one other window's group (#9150): its editors
 * are keyed with the window's label, since tab ids are unique only within one
 * window, and the group's rows read and save them by their plain tab id.
 */
function windowSaves(saves: CloseLossSaves, label: string): CloseLossSaves {
  const prefix = otherWindowEditorKey(label, "");
  const own = (keys: Iterable<string>) =>
    new Set(
      [...keys].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length))
    );
  const errors = Object.fromEntries(
    Object.entries(saves.errors)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, reason]) => [key.slice(prefix.length), reason])
  );
  return {
    saved: own(saves.saved),
    pending: own(saves.pending),
    errors,
    busy: saves.busy,
    asking:
      saves.asking !== null && saves.asking.startsWith(prefix)
        ? saves.asking.slice(prefix.length)
        : null,
    save: (tabId) => saves.save(otherWindowEditorKey(label, tabId)),
    saveAll: (tabIds) => saves.saveAll(tabIds.map((tabId) => otherWindowEditorKey(label, tabId))),
  };
}

/** The unsaved editors of another window's losses not saved from the dialog yet. */
export function unsavedEditorsOf(
  losses: QuitWindowLosses,
  saves: CloseLossSaves
): WindowCloseDirtyEditor[] {
  return (losses.request.dirtyEditors ?? []).filter(
    (editor) => !saves.saved.has(otherWindowEditorKey(losses.label, editor.tabId))
  );
}

/** Whether a window's losses list anything at all. */
function hasRows(request: WindowCloseRequest, editors: readonly WindowCloseDirtyEditor[]): boolean {
  return (
    request.sessions.length > 0 ||
    editors.length > 0 ||
    request.recording !== undefined ||
    (request.runs?.length ?? 0) > 0 ||
    (request.services?.length ?? 0) > 0
  );
}

/** Props of {@link QuitWindowGroups}. */
export interface QuitWindowGroupsProps {
  /** The caption above the first group: "If you quit:". */
  caption: string;
  /** This window's label and losses (its editors already without the saved ones). */
  own: { label: string; request: WindowCloseRequest; editors: WindowCloseDirtyEditor[] };
  /** What every other window would lose. */
  others: readonly QuitWindowLosses[];
  saves: CloseLossSaves;
  /** Offer "Save all" per group: the footer has no "Save all and quit". */
  offerSaveAll: boolean;
  /** "Save recording…" of window `label`. */
  onSaveRecording: (label: string) => void;
  /** "Show editor" of a failed save in this window (#9231); other windows' rows go without. */
  onShowEditor?: (tabId: string) => void;
}

/**
 * The one quit dialog's loss list when several windows would lose something
 * (#9150): one group per window under its heading ("Main window (this
 * window)", "Window 2"), each the shared {@link CloseLossList} with the same
 * rows a single window shows. An editor of another window saves there, with
 * its own save.
 */
export function QuitWindowGroups({
  caption,
  own,
  others,
  saves,
  offerSaveAll,
  onSaveRecording,
  onShowEditor,
}: QuitWindowGroupsProps) {
  const groups = [
    ...(hasRows(own.request, own.editors)
      ? [
          {
            label: own.label,
            heading: `${windowDisplayName(own.label)} (this window)`,
            request: own.request,
            editors: own.editors,
            saves,
          },
        ]
      : []),
    ...others.map((losses) => ({
      label: losses.label,
      heading: windowDisplayName(losses.label),
      request: losses.request,
      editors: unsavedEditorsOf(losses, saves),
      saves: windowSaves(saves, losses.label),
    })),
  ].filter((group) => hasRows(group.request, group.editors));
  return (
    <div className="close-window-decision__windows" data-testid="close-window-decision-windows">
      {groups.map((group, index) => (
        <div
          key={group.label}
          className="close-window-decision__window"
          data-testid="close-window-decision-window"
          data-window={group.label}
        >
          <CloseLossList
            heading={group.heading}
            caption={index === 0 ? caption : undefined}
            sessions={group.request.sessions}
            editors={group.editors}
            action="close"
            saves={group.saves}
            offerSaveAll={offerSaveAll}
            onShowEditor={group.label === own.label ? onShowEditor : undefined}
          >
            <WindowLossRows
              recording={group.request.recording}
              runs={group.request.runs ?? []}
              services={group.request.services ?? []}
              onSaveRecording={() => onSaveRecording(group.label)}
            />
          </CloseLossList>
        </div>
      ))}
    </div>
  );
}
