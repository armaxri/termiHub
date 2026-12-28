import { Keyboard } from "lucide-react";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { Shortcut } from "@/components/ui/KeyCap";
import { Tooltip } from "@/components/ui/Tooltip";
import type { CommandKeyMode } from "./keyboardInput";
import { CAPTURED_WORDING, capturedHintText } from "./releaseChord";

/** The keyboard hint's ⌘ note (#6930): short in the bar, spelled out in its tooltip. */
const COMMAND_KEY_NOTE: Record<CommandKeyMode, { label: string; short: string; title: string }> = {
  ctrl: {
    label: "⌘ = Ctrl",
    short: "⌘ = Ctrl",
    title: "⌘ is sent as Ctrl; change it in the keyboard settings",
  },
  meta: {
    label: "⌘ = Windows key",
    short: "⌘ = Win",
    title: "⌘ is sent as the Windows key; change it in the keyboard settings",
  },
};

/** Text of the released hint in its full form. */
const RELEASED_TEXT = "Keyboard to termiHub · click the desktop to type";

/** Props for {@link RemoteDesktopToolbarHint}. */
interface RemoteDesktopToolbarHintProps {
  /** Whether the canvas holds the keyboard. */
  captured: boolean;
  /** The release chord as the user reads it, e.g. `Ctrl+Shift+Alt`. */
  releaseChord: string;
  /** What ⌘ sends on macOS, or `null` elsewhere. */
  commandKey: CommandKeyMode | null;
  /**
   * The short form for a narrow toolbar (#6938): "To termiHub" / "To remote ·
   * <chord> releases" (#9888). The full sentence stays the accessible text.
   */
  compact?: boolean;
  /** Leave the ⌘ note out of the bar (it stays in the tooltip and accessible text). */
  hideCommandNote?: boolean;
  /**
   * Whether the desktop fills the screen: the tooltip then says how to leave
   * it while the remote holds the keyboard (#8477).
   */
  fullscreen?: boolean;
}

/** The tooltip's note on leaving full screen. */
const FULLSCREEN_NOTE = ". Exit full screen is on this toolbar";

/**
 * Where the keyboard goes (#5836): to termiHub until the desktop is clicked, or
 * to the remote desktop with the chord that releases it — plus what ⌘ sends on
 * macOS (#6930). The full explanation opens in the shared Tooltip below the
 * toolbar (#9770), on hover and on keyboard focus, never a native `title`.
 */
export function RemoteDesktopToolbarHint({
  captured,
  releaseChord,
  commandKey,
  compact = false,
  hideCommandNote = false,
  fullscreen = false,
}: RemoteDesktopToolbarHintProps) {
  const commandNote = commandKey ? COMMAND_KEY_NOTE[commandKey] : null;
  const fullscreenNote = fullscreen ? FULLSCREEN_NOTE : "";

  if (!captured) {
    return (
      <Tooltip
        side="bottom"
        content={`Click the remote desktop to type into it; press ${releaseChord} to release it again${fullscreenNote}`}
      >
        <span
          className={`rd-toolbar__hint${compact ? " rd-toolbar__hint--compact" : ""}`}
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- focusable so a keyboard user can open its tooltip (WCAG 1.4.13); the tooltip becomes its description
          tabIndex={0}
          data-testid="remote-desktop-release-hint"
          data-state="released"
        >
          {compact ? (
            <>
              <Keyboard size={ICON_SIZE.sm} aria-hidden />
              <span aria-hidden>To termiHub</span>
              <span className="sr-only">{RELEASED_TEXT}</span>
            </>
          ) : (
            RELEASED_TEXT
          )}
        </span>
      </Tooltip>
    );
  }

  const showNote = commandNote !== null && !hideCommandNote;
  // The ⌘ note sits between the state and the chord; when the bar has no room
  // for it, it stays in the accessible text only.
  const visibleNote = showNote ? (
    <>
      <span data-testid="remote-desktop-command-hint">
        {compact ? commandNote.short : commandNote.label}
      </span>{" "}
      ·{" "}
    </>
  ) : null;
  const w = CAPTURED_WORDING;
  const spoken = commandNote
    ? `${w.state} · ${commandNote.label} · ${w.releaseBefore}${releaseChord}${w.releaseAfter}`
    : capturedHintText(releaseChord);
  return (
    <Tooltip
      side="bottom"
      content={
        (commandNote
          ? `${commandNote.title}. Press ${releaseChord} to return keyboard focus to termiHub`
          : `Press ${releaseChord} to return keyboard focus to termiHub`) + fullscreenNote
      }
    >
      <span
        className={`rd-toolbar__hint rd-toolbar__hint--captured${compact ? " rd-toolbar__hint--compact" : ""}`}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- focusable so a keyboard user can open its tooltip (WCAG 1.4.13); the tooltip becomes its description
        tabIndex={0}
        data-testid="remote-desktop-release-hint"
        data-state="captured"
        data-command-key={commandKey ?? undefined}
      >
        <Keyboard size={ICON_SIZE.sm} aria-hidden />
        {compact ? (
          <>
            <span aria-hidden>
              {w.stateShort} · {visibleNote}
              <Shortcut keys={releaseChord} />
              {w.releaseShortAfter}
            </span>
            <span className="sr-only">{spoken}</span>
          </>
        ) : (
          <>
            {w.state} · {visibleNote}
            {commandNote && !showNote && <span className="sr-only">{commandNote.label} · </span>}
            {w.releaseBefore}
            <Shortcut keys={releaseChord} />
            {w.releaseAfter}
          </>
        )}
      </span>
    </Tooltip>
  );
}
