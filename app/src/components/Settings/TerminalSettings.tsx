import { registeredDefaultState, isSettingAtDefault } from "./settingDefaultRules";
import { AppSettings } from "@/types/connection";
import { LineEnding } from "@/types/terminal";
import { DEFAULT_LINE_ENDING, LINE_ENDING_OPTIONS } from "@/utils/lineEndings";
import { Select, Toggle } from "@/components/ui";
import { useState } from "react";
import {
  DEFAULT_SCROLLBACK,
  DEFAULT_SESSION_LOG_MAX_SIZE_MB,
  DEFAULT_SESSION_LOG_RETENTION_DAYS,
  MAX_SCROLLBACK,
  MAX_SESSION_LOG_MAX_SIZE_MB,
  MAX_SESSION_LOG_RETENTION_DAYS,
  MIN_SCROLLBACK,
  MIN_SESSION_LOG_MAX_SIZE_MB,
  MIN_SESSION_LOG_RETENTION_DAYS,
} from "@/components/Terminal/terminalDefaults";
import { DefaultNumberInput, formatSettingNumber } from "./DefaultNumberInput";
import { SettingDefaultMarker } from "./SettingDefaultMarker";
import type { SelectOption } from "@/components/ui";
import { SettingsField } from "./SettingsField";
import { TranscriptsFolderButton } from "./TranscriptsFolderButton";
import { SettingsPageLink } from "./SettingsPageLink";
import { ConnectionOverrideNotice } from "./ConnectionOverrideNotice";
import { SyntaxHighlightingSettings } from "./SyntaxHighlightingSettings";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { getPlatform } from "@/utils/platform";
import { resolveTerminalBell, type TerminalBellMode } from "@/components/Terminal/terminalBell";
import {
  copyOnSelectEnabled,
  middleClickPasteEnabled,
} from "@/components/Terminal/terminalMouseClipboard";
import { settingAnchor } from "./settingsAnchors";

/** Sentinel for the "platform default" right-click option (Radix Select forbids empty-string item values). */
const RIGHT_CLICK_PLATFORM_DEFAULT = "__platform_default__";
const RIGHT_CLICK_DEFAULT_LABEL = "Platform default";

/** Static Select option lists, hoisted so they are not rebuilt on every render. */
const CURSOR_STYLE_OPTIONS: SelectOption[] = [
  { value: "block", label: "Block" },
  { value: "underline", label: "Underline" },
  { value: "bar", label: "Bar" },
];

const LINE_ENDING_SELECT_OPTIONS: SelectOption[] = LINE_ENDING_OPTIONS.map((opt) => ({
  value: opt.value,
  label: opt.label,
}));

/** The bell choices (#8495); "Visual" is the default. */
const TERMINAL_BELL_OPTIONS: SelectOption[] = [
  { value: "visual", label: "Visual" },
  { value: "off", label: "Off" },
];

const RIGHT_CLICK_OPTIONS: SelectOption[] = [
  { value: RIGHT_CLICK_PLATFORM_DEFAULT, label: RIGHT_CLICK_DEFAULT_LABEL },
  { value: "contextMenu", label: "Context menu" },
  { value: "quickAction", label: "Quick copy/paste" },
];

interface TerminalSettingsProps {
  settings: AppSettings;
  onChange: (settings: AppSettings) => void;
  visibleFields?: Set<string>;
}

export function TerminalSettings({ settings, onChange, visibleFields }: TerminalSettingsProps) {
  const show = (field: string) => !visibleFields || visibleFields.has(field);
  const platform = getPlatform();
  const [scrollbackError, setScrollbackError] = useState<string | undefined>();
  /** Reset a setting to "unset", so a later change of its default still applies. */
  const unset = (key: keyof AppSettings) => () => onChange({ ...settings, [key]: undefined });

  return (
    <>
      <div className="settings-panel__category">
        <SettingsSectionHeading>Terminal</SettingsSectionHeading>
        {/* Looked for here first; it lives with the theme (#5860). */}
        {!visibleFields && (
          <p
            className="settings-panel__description settings-panel__link-line"
            data-testid="settings-terminal-font-link-line"
          >
            The terminal&apos;s font and colors are set under Appearance.
            <SettingsPageLink
              to={{ category: "appearance" }}
              data-testid="settings-terminal-font-link"
            >
              Open appearance
            </SettingsPageLink>
          </p>
        )}
        {show("defaultHorizontalScrolling") && (
          <>
            <SettingsField
              anchor={settingAnchor("defaultHorizontalScrolling")}
              notes={<ConnectionOverrideNotice optionKey="horizontalScrolling" />}
              label="Default horizontal scrolling"
              hint="Enable horizontal scrolling for new terminals by default."
              defaultState={registeredDefaultState(
                "defaultHorizontalScrolling",
                settings,
                unset("defaultHorizontalScrolling")
              )}
            >
              <Toggle
                checked={settings.defaultHorizontalScrolling ?? false}
                data-testid="settings-default-horizontal-scrolling"
                onCheckedChange={(checked) =>
                  onChange({ ...settings, defaultHorizontalScrolling: checked })
                }
              />
            </SettingsField>
          </>
        )}
        {show("scrollbackBuffer") && (
          <>
            <SettingsField
              anchor={settingAnchor("scrollbackBuffer")}
              notes={<ConnectionOverrideNotice optionKey="scrollbackBuffer" />}
              label="Scrollback buffer"
              hint={`Lines kept in the terminal scrollback (${formatSettingNumber(MIN_SCROLLBACK)}–${formatSettingNumber(MAX_SCROLLBACK)}).`}
              error={scrollbackError}
              help="Larger values use more memory: roughly 1–2 MB per 10000 lines of typical output."
              helpTestId="settings-scrollback-buffer-help"
              hintTestId="settings-scrollback-buffer-hint"
              labelAccessory={
                <SettingDefaultMarker
                  isDefault={isSettingAtDefault("scrollbackBuffer", settings)}
                  onReset={() => onChange({ ...settings, scrollbackBuffer: undefined })}
                  name="Scrollback buffer"
                  defaultText={formatSettingNumber(DEFAULT_SCROLLBACK)}
                  data-testid="settings-scrollback-buffer"
                />
              }
            >
              <DefaultNumberInput
                min={MIN_SCROLLBACK}
                max={MAX_SCROLLBACK}
                unit="lines"
                value={settings.scrollbackBuffer}
                defaultValue={DEFAULT_SCROLLBACK}
                onChange={(v) => onChange({ ...settings, scrollbackBuffer: v })}
                onErrorChange={setScrollbackError}
                data-testid="settings-scrollback-buffer"
              />
            </SettingsField>
          </>
        )}
        {show("cursorStyle") && (
          <>
            <SettingsField
              anchor={settingAnchor("cursorStyle")}
              notes={<ConnectionOverrideNotice optionKey="cursorStyle" />}
              label="Cursor style"
              hint="Terminal cursor shape."
              defaultState={registeredDefaultState("cursorStyle", settings, unset("cursorStyle"), {
                options: CURSOR_STYLE_OPTIONS,
              })}
            >
              <Select
                data-testid="settings-cursor-style"
                value={settings.cursorStyle ?? "block"}
                onChange={(value) =>
                  onChange({
                    ...settings,
                    cursorStyle: value as "block" | "underline" | "bar",
                  })
                }
                options={CURSOR_STYLE_OPTIONS}
              />
            </SettingsField>
          </>
        )}
        {show("cursorBlink") && (
          <>
            <SettingsField
              anchor={settingAnchor("cursorBlink")}
              notes={<ConnectionOverrideNotice optionKey="cursorBlink" />}
              label="Cursor blink"
              hint="Whether the terminal cursor blinks."
              defaultState={registeredDefaultState("cursorBlink", settings, unset("cursorBlink"))}
            >
              <Toggle
                checked={settings.cursorBlink ?? true}
                onCheckedChange={(checked) => onChange({ ...settings, cursorBlink: checked })}
                data-testid="settings-cursor-blink"
              />
            </SettingsField>
          </>
        )}
        {show("defaultLineEnding") && (
          <>
            <SettingsField
              anchor={settingAnchor("defaultLineEnding")}
              notes={<ConnectionOverrideNotice optionKey="lineEnding" />}
              label="Line ending"
              hint="What Enter sends. Each connection can override it."
              help="Pasted text is converted to the same line ending, so Windows CRLF does not insert blank lines on Unix shells and serial devices."
              hintTestId="settings-line-ending-hint"
              helpTestId="settings-line-ending-help"
              defaultState={registeredDefaultState(
                "defaultLineEnding",
                settings,
                unset("defaultLineEnding"),
                {
                  options: LINE_ENDING_SELECT_OPTIONS,
                }
              )}
            >
              <Select
                data-testid="settings-line-ending"
                value={settings.defaultLineEnding ?? DEFAULT_LINE_ENDING}
                onChange={(value) =>
                  onChange({
                    ...settings,
                    defaultLineEnding: value as LineEnding,
                  })
                }
                options={LINE_ENDING_SELECT_OPTIONS}
              />
            </SettingsField>
          </>
        )}
        {show("rightClickBehavior") && (
          <SettingsField
            anchor={settingAnchor("rightClickBehavior")}
            label="Right-click behavior"
            hint="What a right-click in the terminal does."
            help="Context menu shows the full right-click menu. Quick copy/paste copies selected text or pastes if nothing is selected; Shift+right-click, a right-click on a link, or the Menu key still opens the menu. Default: Context menu on macOS and Linux, Quick copy/paste on Windows."
            hintTestId="settings-right-click-behavior-hint"
            helpTestId="settings-right-click-behavior-help"
            defaultState={registeredDefaultState(
              "rightClickBehavior",
              settings,
              unset("rightClickBehavior"),
              { defaultText: RIGHT_CLICK_DEFAULT_LABEL }
            )}
          >
            <Select
              data-testid="settings-right-click-behavior"
              value={settings.rightClickBehavior ?? RIGHT_CLICK_PLATFORM_DEFAULT}
              onChange={(value) =>
                onChange({
                  ...settings,
                  rightClickBehavior:
                    value === RIGHT_CLICK_PLATFORM_DEFAULT
                      ? undefined
                      : (value as "contextMenu" | "quickAction"),
                })
              }
              options={RIGHT_CLICK_OPTIONS}
            />
          </SettingsField>
        )}
        {show("copyOnSelect") && (
          <SettingsField
            anchor={settingAnchor("copyOnSelect")}
            label="Copy text when it is selected"
            hint="Selecting text in the terminal copies it to the clipboard."
            help="The text is copied when you release the mouse button and stays selected. Default: on for Linux, off on macOS and Windows."
            hintTestId="settings-copy-on-select-hint"
            helpTestId="settings-copy-on-select-help"
            defaultState={registeredDefaultState("copyOnSelect", settings, unset("copyOnSelect"))}
          >
            <Toggle
              data-testid="settings-copy-on-select"
              checked={copyOnSelectEnabled(settings, platform)}
              onCheckedChange={(checked) => onChange({ ...settings, copyOnSelect: checked })}
            />
          </SettingsField>
        )}
        {show("middleClickPaste") && (
          <SettingsField
            anchor={settingAnchor("middleClickPaste")}
            label="Paste with middle-click"
            hint="A middle-click in the terminal pastes."
            help="On Linux it pastes the selected text (the primary selection), or the clipboard if there is none. Elsewhere it pastes the clipboard. Programs that use the mouse, such as vim or tmux with mouse support, get the click instead. Default: on for Linux, off on macOS and Windows."
            hintTestId="settings-middle-click-paste-hint"
            helpTestId="settings-middle-click-paste-help"
            defaultState={registeredDefaultState(
              "middleClickPaste",
              settings,
              unset("middleClickPaste")
            )}
          >
            <Toggle
              data-testid="settings-middle-click-paste"
              checked={middleClickPasteEnabled(settings, platform)}
              onCheckedChange={(checked) => onChange({ ...settings, middleClickPaste: checked })}
            />
          </SettingsField>
        )}
        {show("terminalInlineImages") && (
          <SettingsField
            anchor={settingAnchor("terminalInlineImages")}
            label="Inline images"
            hint="Show images that programs like imgcat print in the terminal."
            help="Supports SIXEL and the iTerm2 inline image protocol (img2sixel, imgcat). Oversized images are dropped and each terminal's image memory is capped; images are not kept across reconnects."
            hintTestId="settings-terminal-inline-images-hint"
            helpTestId="settings-terminal-inline-images-help"
            defaultState={registeredDefaultState(
              "terminalInlineImages",
              settings,
              unset("terminalInlineImages")
            )}
          >
            <Toggle
              data-testid="settings-terminal-inline-images"
              checked={settings.terminalInlineImages ?? true}
              onCheckedChange={(checked) =>
                onChange({ ...settings, terminalInlineImages: checked })
              }
            />
          </SettingsField>
        )}
        {show("combineEmoji") && (
          <SettingsField
            anchor={settingAnchor("combineEmoji")}
            label="Combine emoji (experimental)"
            hint="One emoji for families, skin tones and flags. May make the cursor drift."
            help="Some shells count the parts of such an emoji separately, which can make the cursor drift on lines that contain one. Applies to new output."
            hintTestId="settings-terminal-combine-emoji-hint"
            helpTestId="settings-terminal-combine-emoji-help"
            defaultState={registeredDefaultState("combineEmoji", settings, unset("combineEmoji"))}
          >
            <Toggle
              data-testid="settings-terminal-combine-emoji"
              checked={settings.combineEmoji ?? false}
              onCheckedChange={(checked) => onChange({ ...settings, combineEmoji: checked })}
            />
          </SettingsField>
        )}
        {show("backgroundTabOutputMark") && (
          <SettingsField
            anchor={settingAnchor("backgroundTabOutputMark")}
            label="Mark background tabs with new output"
            hint="A tab that is not shown gets a dot when its terminal prints output."
            help="The dot goes when you show the tab. A terminal bell always marks its tab with a bell, whatever this is set to."
            hintTestId="settings-terminal-background-output-mark-hint"
            helpTestId="settings-terminal-background-output-mark-help"
            defaultState={registeredDefaultState(
              "backgroundTabOutputMark",
              settings,
              unset("backgroundTabOutputMark")
            )}
          >
            <Toggle
              data-testid="settings-terminal-background-output-mark"
              checked={settings.backgroundTabOutputMark ?? true}
              onCheckedChange={(checked) =>
                onChange({ ...settings, backgroundTabOutputMark: checked })
              }
            />
          </SettingsField>
        )}
        {show("terminalBell") && (
          <SettingsField
            anchor={settingAnchor("terminalBell")}
            label="Bell"
            hint="What a terminal bell does in the tab you are looking at."
            help="Visual: the terminal's edge flashes once (a still outline when motion is reduced), and if termiHub's window is in the background the dock or taskbar marks it. Repeated bells flash at most once a second and mark the window at most once every 30 seconds. Off: nothing happens there. A bell in a tab that is not shown always marks that tab."
            hintTestId="settings-terminal-bell-hint"
            helpTestId="settings-terminal-bell-help"
            defaultState={registeredDefaultState("terminalBell", settings, unset("terminalBell"), {
              options: TERMINAL_BELL_OPTIONS,
            })}
          >
            <Select
              data-testid="settings-terminal-bell"
              value={resolveTerminalBell(settings)}
              onChange={(value) =>
                onChange({ ...settings, terminalBell: value as TerminalBellMode })
              }
              options={TERMINAL_BELL_OPTIONS}
            />
          </SettingsField>
        )}
        {(show("terminalCommandDecorations") || show("defaultShellIntegration")) && (
          <CommandMarksSettings settings={settings} onChange={onChange} show={show} />
        )}
        {(show("sessionLogRetentionDays") || show("sessionLogMaxSizeMb")) && (
          <SessionTranscriptSettings settings={settings} onChange={onChange} show={show} />
        )}
      </div>
      <SyntaxHighlightingSettings
        settings={settings}
        onChange={onChange}
        visibleFields={visibleFields}
      />
    </>
  );
}

/** The command-marks hint in plain words (#5846): no protocol names. */
const COMMAND_MARKS_HINT = "Works with bash, zsh, fish and PowerShell once the shell hook is on.";

/** The details behind the "?" — the protocol name lives only here (#5846). */
const COMMAND_MARKS_HELP =
  "A mark beside each finished command's prompt: a solid green bar means the command succeeded, a red exclamation mark that it failed. Hover a mark for its exit code. The shell must report its commands (OSC 133); termiHub's shell hook does that for local, SSH and WSL shells.";

/** The shell-hook hint while it is off. */
const SHELL_HOOK_HINT = "Turn the shell hook on for new local, SSH and WSL connections.";

/**
 * The shell-hook hint while command marks are on but the hook is off (#6697):
 * new sessions would show no marks, and nothing said why.
 */
const SHELL_HOOK_NEEDED_HINT = "Command marks need this hook. Turn it on here or per connection.";

interface CommandMarksSettingsProps {
  settings: AppSettings;
  onChange: (settings: AppSettings) => void;
  show: (field: string) => boolean;
}

/**
 * Terminal ▸ Command marks (#5633): the two command-mark settings in one place.
 * "Show command marks" draws the marks; the nested shell-hook default makes new
 * sessions' shells emit them in the first place.
 */
function CommandMarksSettings({ settings, onChange, show }: CommandMarksSettingsProps) {
  const marksOn = settings.terminalCommandDecorations ?? true;
  const hookOn = settings.defaultShellIntegration ?? false;
  // Marks stay switchable: a connection can turn its own hook on (#6697).
  const hookNeeded = marksOn && !hookOn;
  return (
    <div className="settings-panel__subsection" data-testid="settings-command-marks">
      <h4 className="settings-panel__subsection-title">Command marks</h4>
      {show("terminalCommandDecorations") && (
        <SettingsField
          anchor={settingAnchor("terminalCommandDecorations")}
          label="Show command marks"
          hint={COMMAND_MARKS_HINT}
          help={COMMAND_MARKS_HELP}
          hintTestId="settings-terminal-command-decorations-hint"
          helpTestId="settings-terminal-command-decorations-help"
          defaultState={registeredDefaultState("terminalCommandDecorations", settings, () =>
            onChange({ ...settings, terminalCommandDecorations: undefined })
          )}
        >
          <Toggle
            data-testid="settings-terminal-command-decorations"
            checked={marksOn}
            onCheckedChange={(checked) =>
              onChange({ ...settings, terminalCommandDecorations: checked })
            }
          />
        </SettingsField>
      )}
      {show("defaultShellIntegration") && (
        <div className="settings-panel__nested">
          <SettingsField
            anchor={settingAnchor("defaultShellIntegration")}
            label="Add shell hook to new sessions automatically"
            hint={hookNeeded ? SHELL_HOOK_NEEDED_HINT : SHELL_HOOK_HINT}
            hintVariant={hookNeeded ? "warning" : "default"}
            help="The hook sends one line of shell code when a session starts. Each connection can still turn it on or off."
            hintTestId="settings-default-shell-integration-hint"
            helpTestId="settings-default-shell-integration-help"
            defaultState={registeredDefaultState("defaultShellIntegration", settings, () =>
              onChange({ ...settings, defaultShellIntegration: undefined })
            )}
          >
            <Toggle
              data-testid="settings-default-shell-integration"
              checked={hookOn}
              onCheckedChange={(checked) =>
                onChange({ ...settings, defaultShellIntegration: checked })
              }
            />
          </SettingsField>
        </div>
      )}
    </div>
  );
}

interface SessionTranscriptSettingsProps {
  settings: AppSettings;
  onChange: (settings: AppSettings) => void;
  show: (field: string) => boolean;
}

/**
 * Terminal ▸ Session transcripts (#7761): how long logged session output is
 * kept in the default folder. A file the user picked is never deleted.
 */
function SessionTranscriptSettings({ settings, onChange, show }: SessionTranscriptSettingsProps) {
  const [daysError, setDaysError] = useState<string | undefined>();
  const [sizeError, setSizeError] = useState<string | undefined>();
  return (
    <div className="settings-panel__subsection" data-testid="settings-session-transcripts">
      <h4 className="settings-panel__subsection-title">Session transcripts</h4>
      <p className="settings-panel__description">
        Logged session output holds everything the session printed, secrets included. These limits
        clean up the default transcript folder; a file you choose yourself is never deleted.
      </p>
      <TranscriptsFolderButton />
      {show("sessionLogRetentionDays") && (
        <SettingsField
          anchor={settingAnchor("sessionLogRetentionDays")}
          label="Delete transcripts after"
          hint={`Days a transcript is kept (${formatSettingNumber(MIN_SESSION_LOG_RETENTION_DAYS)}–${formatSettingNumber(MAX_SESSION_LOG_RETENTION_DAYS)}).`}
          error={daysError}
          labelAccessory={
            <SettingDefaultMarker
              isDefault={isSettingAtDefault("sessionLogRetentionDays", settings)}
              onReset={() => onChange({ ...settings, sessionLogRetentionDays: undefined })}
              name="Delete transcripts after"
              defaultText={formatSettingNumber(DEFAULT_SESSION_LOG_RETENTION_DAYS)}
              data-testid="settings-session-log-retention-days"
            />
          }
        >
          <DefaultNumberInput
            min={MIN_SESSION_LOG_RETENTION_DAYS}
            max={MAX_SESSION_LOG_RETENTION_DAYS}
            unit="days"
            value={settings.sessionLogRetentionDays}
            defaultValue={DEFAULT_SESSION_LOG_RETENTION_DAYS}
            onChange={(v) => onChange({ ...settings, sessionLogRetentionDays: v })}
            onErrorChange={setDaysError}
            data-testid="settings-session-log-retention-days"
          />
        </SettingsField>
      )}
      {show("sessionLogMaxSizeMb") && (
        <SettingsField
          anchor={settingAnchor("sessionLogMaxSizeMb")}
          label="Folder size limit"
          hint="Above this size the oldest transcripts are deleted. 1024 MB is 1 GB."
          error={sizeError}
          help="Transcripts that are still being written are never deleted, but they count toward the limit."
          labelAccessory={
            <SettingDefaultMarker
              isDefault={isSettingAtDefault("sessionLogMaxSizeMb", settings)}
              onReset={() => onChange({ ...settings, sessionLogMaxSizeMb: undefined })}
              name="Folder size limit"
              defaultText={formatSettingNumber(DEFAULT_SESSION_LOG_MAX_SIZE_MB)}
              data-testid="settings-session-log-max-size-mb"
            />
          }
        >
          <DefaultNumberInput
            min={MIN_SESSION_LOG_MAX_SIZE_MB}
            max={MAX_SESSION_LOG_MAX_SIZE_MB}
            unit="MB"
            value={settings.sessionLogMaxSizeMb}
            defaultValue={DEFAULT_SESSION_LOG_MAX_SIZE_MB}
            onChange={(v) => onChange({ ...settings, sessionLogMaxSizeMb: v })}
            onErrorChange={setSizeError}
            data-testid="settings-session-log-max-size-mb"
          />
        </SettingsField>
      )}
    </div>
  );
}
