# Design system

Every termiHub screen is built from one set of design tokens and one set of UI primitives. This
page is the source of truth for both. When the code and this page disagree, fix the code, or change
this page in the same pull request when the design deliberately changes. Wording rules (labels,
toasts, empty states) are in [Copy style](copy-style.md).

- Tokens: `app/src/styles/variables.css` (static values and the Dark theme's colors before the theme
  applies).
- Theme colors: `app/src/themes/` (see [Theme system](architecture/frontend.md#theme-system)).
- Primitives: `app/src/components/ui/`, exported from `app/src/components/ui/index.ts`, styled by
  `app/src/components/ui/ui.css` and `app/src/components/ui/Toast/toast.css`.
- Guards: `app/src/styles/tokenDiscipline.test.ts` and
  `app/src/components/ui/Toast/toastPolicy.test.ts`.

## Rules

1. **Compose from primitives.** Build UI from `app/src/components/ui/`. Never add a bespoke `__btn`
   class, input, empty state or dialog shell. If a primitive is missing, add or extend it in
   `ui/`.
2. **Build on installed libraries.** Primitives are thin token-styled skins: Radix for dialogs,
   menus, selects, radios, toggles, tooltips and popovers; `react-hook-form` + `zod` for forms;
   `sonner` for toasts. Radix dialog, menu and select parts are imported only inside `ui/`.
3. **Tokens only.** Every color, spacing, radius, shadow, font size, weight, letter spacing,
   z-index, icon size and transition comes from a token. No raw hex, no `rgba(0, 0, 0, …)` scrims,
   no pixel radii. Add a token if one is missing. Text on the accent color uses `--text-on-accent`,
   never `#fff`.
4. **Feedback is visible in place; toast only when it isn't.** See
   [Feedback and toasts](#feedback-and-toasts).
5. **One scrollbar, one motion language.** See [Scrollbars](#scrollbars) and [Motion](#motion).
6. **A primitive's styles live with the primitive** (`ui.css`, `toast.css` or the global
   stylesheets), never in a consumer's stylesheet: Settings and the connection editor are lazy
   chunks and would render unstyled (`uiCssCoverage.test.ts`).
7. **One look and one implementation per kind of thing.** Every functionality area that shows the
   same kind of thing (a sidebar, a list, a row menu, a delete) looks and behaves the same and uses
   the same shared code. See [Sidebars and lists](#sidebars-and-lists).

## Tokens

All tokens are CSS custom properties on `:root`. Color tokens are theme tokens: the theme engine
(`app/src/themes/engine.ts`, `COLOR_TO_CSS_VAR`) writes them at runtime for the active theme. The other
tokens are static.

| Group           | Tokens                                                                                                                                                                                             |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Surfaces        | `--bg-primary`, `--bg-secondary`, `--bg-tertiary`, `--bg-hover`, `--bg-active`, `--bg-input`, `--bg-dropdown`, `--bg-selected`, `--bg-selected-hover`, `--bg-warning`, `--bg-banner-*`             |
| Selected rows   | `--selected-row-bg`, `--selected-row-hover-bg`, `--selected-row-indicator`, `--selected-row-outline` and the `--selected-row-secondary-*` pair                                                     |
| Selected shadow | `--selected-row-shadow`: the left indicator bar plus the outline, drawn on every selected row                                                                                                      |
| Text            | `--text-primary`, `--text-secondary`, `--text-muted`, `--text-disabled` (disabled states only), `--text-accent`, `--text-link`, `--text-on-accent`, `--text-*-on-selection`                        |
| Borders, focus  | `--border-primary`, `--border-secondary`, `--border-input`, `--focus-border`, `--focus-ring-width`, `--focus-ring-offset`, `--shadow-focus`, `--shadow-focus-error`                                |
| Status          | `--color-success`, `--color-warning`, `--color-error`, `--color-info`, `--color-notice`, `--state-connecting`, `--state-disconnected`; `--color-success` is the one running / connected / OK green |
| Accents         | `--accent-color`, `--accent-hover`, `--broadcast-accent`, `--macro-accent`                                                                                                                         |
| Chrome          | `--activity-bar-*`, `--sidebar-*`, `--tab-*`, `--terminal-*`, `--scrollbar-*`, `--resize-handle-*`                                                                                                 |
| Spacing         | `--spacing-xxs` 2 · `xs` 4 · `xs-sm` 6 · `sm` 8 · `sm-md` 10 · `md` 12 · `lg` 16 · `xl` 24 · `2xl` 32 px                                                                                           |
| Type            | `--font-size-2xs` 10 (count badges only) · `xs` 11 · `sm` 12 · `md` 13 · `lg` 14 · `xl` 16 · `2xl` 20 · `3xl` 22 px; `--font-family`, `--font-mono`                                                |
| Weight, spacing | `--font-weight-normal`/`medium`/`semibold`/`bold`; `--letter-spacing-ui`/`label`/`heading`                                                                                                         |
| Radius          | `--radius-xs` 2 · `sm` 4 · `md` 6 · `lg` 10 · `xl` 14 px; `--radius-full` (pills); `--radius-circle` (dots)                                                                                        |
| Icons           | `--icon-xs` 12 · `sm` 14 · `md` 16 · `lg` 20 · `xl` 24 · `hero` 32 px; in TSX the same scale is `ICON_SIZE` in `ui/iconSize.ts`                                                                    |
| Controls        | `--control-height-sm` 24 · `md` 28 · `lg` 32 px                                                                                                                                                    |
| Elevation       | `--shadow-sm`, `--shadow-md`, `--shadow-dropdown`, `--shadow-overlay`; `--overlay-bg` + `--overlay-blur` (modal scrim); `--overlay-content-bg` + `--overlay-blur-sm` (content overlays)            |
| Motion          | `--transition-fast` 130 ms, `--transition-normal` 220 ms, `--transition-slow` 380 ms                                                                                                               |

**Z-index** uses one strictly increasing scale; never write a raw `z-index` or a numeric inline
`zIndex`:

- In-view layers, for stacking inside one component only: `--z-base` < `--z-raised` <
  `--z-elevated` < `--z-layer` < `--z-float` < `--z-float-top`.
- App-level surfaces: `--z-dropdown` < `--z-sticky` < `--z-overlay` < `--z-banner` < `--z-scrim` <
  `--z-modal` < `--z-popover` < `--z-toast` < `--z-tooltip` < `--z-max`.

Modals sit above banners. Every portaled menu, select and popover uses the popover tier, so it opens
in front of a modal.
A dropdown menu opened from a modal's body fits between the modal's head and footer: it opens
upward or scrolls rather than covering the footer's actions and its still-needed line.

A modal footer is one row: a note at its left (why the primary is greyed, what it leaves out) uses
`ui-modal__foot-note`, which takes the room the buttons leave and wraps its own text there, so it
never pushes an action onto a second row. A leading action set apart at the left edge (Back in a
stepped dialog) takes `ui-modal__foot-lead`; every action stays a direct child of the footer, lead
first and primary last. When the actions do not fit the default width on one row, the dialog takes
`size="lg"` rather than wrapping one of them onto a row of its own. A `ConfirmDialog` keeps its
buttons in one group (`ui-confirm__actions`): one row while they fit, one right-aligned column when
they do not, so no button is ever left alone on a second row. Any other group of buttons that may
not fit one line (the start screen's found import sources) takes the same `useOneRowOrStack` hook
from `app/src/components/ui/`: one row, or one column of the whole group, never a partial wrap.

The high-contrast themes set `data-contrast="high"` on the root, and `app/src/styles/high-contrast.css`
adds shape cues (thicker focus ring, outlined rows, borders on every button) so no state is told by
color alone.

## Primitives

| Primitive                                               | Use it for                                                                                                                                                                                                                             |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Button`                                                | Every button. Variants `primary` (default), `secondary`, `ghost`, `link`, `danger`, `danger-filled`; sizes `md` 32, `sm` 28, `xs` 24 px                                                                                                |
| `Input`, `NumberInput`, `Textarea`, `SearchInput`       | Text, numeric (`number \| ""`, a cleared field stays blank), multi-line and search fields                                                                                                                                              |
| `ColorInput`                                            | A color swatch picker                                                                                                                                                                                                                  |
| `Combobox`                                              | An editable field with a list of suggestions; options may carry an icon, a chip and a group heading                                                                                                                                    |
| `DetectedTargetPicker`                                  | Every target termiHub detects (serial port, container, WSL distribution, shell): pick or type, one refresh, one status line                                                                                                            |
| `Select` (+ `SelectItem`, `SelectGroup`, …)             | Picking one value from a fixed list                                                                                                                                                                                                    |
| `Field`                                                 | Label + control + inline hint or error; `variant="settings"` for the settings layout                                                                                                                                                   |
| `SecretField`                                           | Every password and passphrase prompt: a visible label, no placeholder, show/hide and the Caps Lock warning                                                                                                                             |
| `Toggle`                                                | A boolean that applies immediately                                                                                                                                                                                                     |
| `Checkbox`                                              | A boolean that applies on confirm                                                                                                                                                                                                      |
| `RadioGroup`                                            | One of a few visible choices; a `cards` variant for larger options. A horizontal card row stacks its cards once each would be narrower than `--radio-card-min-width`; stacked, its help never covers another card                      |
| `Menu` (`ContextMenu*`, `DropdownMenu*`, `MenuItem`, …) | Every context and dropdown menu                                                                                                                                                                                                        |
| `Modal`, `UnsavedChangesDialog`                         | Dialogs (`size` `md`, `lg`, `full`). A modal holding unsaved input sets `dirty`, so closing it asks first                                                                                                                              |
| `ConfirmDialog`                                         | Confirming an action, see [ConfirmDialog](#confirmdialog)                                                                                                                                                                              |
| `TrustPrompt`, `FingerprintFact`, `FingerprintText`     | Trust-on-first-use decisions for host keys and certificates; fingerprints grouped for comparison. Every fingerprint the user checks is a `FingerprintFact` (glyph, full value, copy)                                                   |
| `Tooltip`, `HelpTip`                                    | Hover/focus hints; a "?" help tip beside a label                                                                                                                                                                                       |
| `ResponsiveToolbar`                                     | A toolbar that folds its secondary actions into one "…" menu when narrow                                                                                                                                                               |
| `TruncatedText`, `CutName`, `UrlCut`, `BreakableToken`  | Long names cut in the middle, URLs, and paths that wrap only at `/ \ - _ . : @`                                                                                                                                                        |
| `EmptyState`, `SidebarEmptyState`, `ListEmptyState`     | Empty and loading states; the one first-use layout for sidebar areas and for lists in Settings and editors                                                                                                                             |
| `Disclosure`                                            | A "Details" / "Show more" control that opens content in place, see [Disclosures](#disclosures)                                                                                                                                         |
| `Spinner`, `Progress`                                   | Indeterminate and determinate progress; `Progress` is the one bar, see [Bars](#bars)                                                                                                                                                   |
| `TreeRow`, `TreeListRow`, `rowClassName`                | Sidebar and list rows: `TreeRow` for trees, `TreeListRow` for every sidebar list (#8114, #8147). They take hover, selected and focus from `ui/row.css`; a list never draws its own. "Active" is a marker, not a second selection style |
| `ListRow`                                               | The one editable list row in Settings and the editors (#9677): a raised row with the sidebar's `--bg-hover` band (`.ui-list-row`, `ui/row.css`). A list never sets its padding, ground or hover                                        |
| `StatusDot`, `AttentionMark`, `Chip`                    | A status dot (tone mapped to status tokens); the one attention mark of the status bar and activity bar (red octagon or amber triangle, #9495); a small icon + label pill                                                               |
| `Badge`                                                 | The one small read-only status tag beside a name ("plugin", "Security", "Read-only", "Changed", "Default", a version), toned by meaning, see [Status badges](#status-badges)                                                           |
| `ShowOnlyChips`, `ShowOnlyShown`, `NewMark`             | A list's counts as "Show only" chips and the "Only …. Show all" line under them (Services, Automation History, Monitors); the one "New" mark on an unseen entry (notifications, History runs)                                          |
| `ContentOverlay`, `ConnectProgress`                     | The centered overlay over a terminal or remote desktop; the shared connecting surface                                                                                                                                                  |
| `DetailsList`, `DetailsRow`                             | The label / value details under a `ContentOverlay` (changed-connection prompt, deleted-connection tab) : left-aligned body text that wraps only between words (#9020)                                                                  |
| `PaneNotice`                                            | The one notice pinned to the top of a pane: session ended, reconnecting, advisories                                                                                                                                                    |
| `InlineStatus`                                          | An action's result shown beside the button                                                                                                                                                                                             |
| `Callout`                                               | A warning, info or refusal box inside a dialog, a settings page or a detail panel                                                                                                                                                      |
| `PickList`, `PickRow`                                   | A list of entries to tick ("which of these should come back?"): check box, name with its kind at the end of the line, details and a warning or failure line below (#8439)                                                              |
| `LiveRegion`, `Announcer`                               | Screen-reader announcements                                                                                                                                                                                                            |
| `ErrorBoundary`, `CrashFallback`                        | Containing a render crash to one region, with Retry                                                                                                                                                                                    |
| `toast`, `ToastProvider`                                | Toasts and the notification history, see below                                                                                                                                                                                         |

Every password and passphrase prompt uses `SecretField`: the unlock dialog, the connect password
and key passphrase prompts, sudo, backup restore, older password export imports, and the
change-password forms. Its label sits above the field and says what to type ("Backup
passphrase"); there is no placeholder, which would repeat the label and vanish on the first
keystroke. Explanations go in `hint`, mismatches in `error`. Only the editor fields that show a
"saved" marker for a stored secret compose `PasswordInput` directly;
`app/src/components/ui/secretFieldGuard.test.ts` enforces this.

The tunnel and file-server editors put how a service starts under one labelled "Start" group,
`StartGroup` with a `StartCheck` per option and `StartHint` for a hint
(`app/src/components/ServiceEditor/StartOptions.tsx`, #8790). A placeholder that shows a sample
value says it is one ("e.g. 10.0.0.5", "e.g. Dev database"), so an empty field never reads as
filled in.

A secret the user makes up and types twice uses `NewSecretFields`
(`app/src/components/CredentialStorage/`): the master password setup and change, the encrypted
export, the backup, a generated SSH key and a shared credential. It renders one label pair ("New
master password" / "Confirm master password"), one live hint under the first field (the minimum,
how many characters are missing, then that it is met, or the strength meter), and one mismatch rule:
the catalog's "Passwords do not match." appears as soon as the confirmation stops being a prefix of
the secret. The strength meter names only a minimum the dialog enforces. The rules live in
`app/src/utils/newSecretRules.ts`, so a host's submit check agrees with what the fields show.
`newSecretFields.guard.test.ts` rejects a hand-built confirmation field or mismatch message.

Every button of a `ContentOverlay` or a `PaneNotice` goes in its `actions` row, primary first; the
body holds only text, hints, details and forms. A control that opens a form in place, such as
"Update credentials" (`useCredentialReentry`), puts its button in the row and its opened form in the
body.

Every notice at the top of a terminal pane is a `PaneNotice` (through `TerminalPaneNotice`, which
pushes the terminal below it): the session-end strip, the view-mode banner after it is dismissed,
the reconnect strip and the advisory strips (serial, SSH agent forwarding, starting directory,
plugin exit, agent setup). It has one layout: a 16px icon, the heading in semibold with its status
on the same line, one short body line under it, the actions at the right edge at their natural
width, then the dismiss "x" when the notice can be dismissed. The tone is `neutral` (a calm end, an
advisory), `warning` (a dropped link, a running reconnect), `error` (a failure) or `broadcast` (a
note about broadcast input, in `--broadcast-accent`). The action that
resolves the state is the primary button (Reconnect, Restart, Retry now); the others are
secondary. A running reconnect has no "x": **Stop reconnecting** ends it.

While a terminal takes no input (it reconnects, its session ended or was lost, another window or
computer controls it) its cursor is hidden. A key or paste it does not send pulses the notice that
is up (`attention`, an accent ring once; held still under reduced motion) and the screen reader
says what was not sent. One rule decides "input is paused" for every surface
(`Terminal/inputReady.ts`); the terminal menu's **Paste** is off then and gives the reason.

A warning, info or refusal box inside a dialog, a settings page or a detail panel is a `Callout`
(#9675): the plugin install and detail views, agent setup, agent update, the credential vault and
backups, Run targets, portable mode, the recovery dialog and X server setup. It is a tinted box: the
tone's 16px meaning icon (or the caller's glyph), an optional title in semibold, the body under it,
then optional actions. The tone is `neutral` (a note that changes no risk), `info`, `success`,
`warning` (weigh this before going on) or `danger` (refused, or failed). The tints are the
`PaneNotice` ones: a 12% status mix for the fill and a 30% mix for the edge; `emphasis` adds a thick
edge for the strongest callout in a dialog. All text is `--text-primary`. A host stylesheet only
places a callout (margins); it never paints its own tinted box. `callout.guard.test.ts` enforces this.

Pane notice or callout: a notice about the session of a whole pane (it ended, it reconnects, an
advisory about the terminal) is a `PaneNotice` pinned to the pane. A box that explains something
inside a dialog or a page's flow is a `Callout`. An action's result beside its button is an
`InlineStatus`.

A failure shown inside a panel's flow uses the same notice with `placement="inline"`: it sits
between the form and the results, framed on every side in its tone. A network tool's failure is
one: the failure glyph in the `error` tone (a permission limit in `warning`), the heading, one
sentence that names the bad value or the machine whose rights are missing, at most one next step,
and the raw text behind **Details**.

The file editor's notices use `placement="stacked"` (through `EditorNotice`): they sit in the
editor's column under its toolbar and push the text down. They show in one order: the connection,
then the file's state outside the editor (deleted or moved, changed, grown too large), then a
failed save or reload, then at most one advisory (encoding, read-only, FTP, line endings); the next
advisory shows once that one is dismissed. A state in place of the editor (loading, a failed open,
the large-file guard, a binary file, a restored tab waiting for its connection) is the `card`
`EmptyState` (through `EditorStatePane`), and each one offers **Close tab**.
`app/src/test/fileEditorStatesGuard.test.ts` rejects a hand-built editor pane or banner.

An async `onClick` on `Button` drives its lifecycle: pending (disabled, spinner, optional
`pendingLabel`), then a success flash (`successFlash`), or an error toast on rejection
(`errorToast`, on by default). Under reduced motion the spinner is still and the button reads
"Working…".

## Status badges

A small boxed word beside a name is a `Badge` (#9674; `components/ui/Badge.tsx`, `.ui-badge` in
`ui.css`): one radius (`--radius-sm`), one padding, one weight, a 1px outline and a light fill. It is a
status, never a control: it has no hover and no pointer cursor. Its tone says what it means, never
what a screen used to draw:

| Tone      | Means                                     | Examples                                                                                                                                                                                                                       |
| --------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `neutral` | A plain fact or state (the default)       | "plugin", "Remote", "Unsaved", "Preview", "Default", "Changed", "overridden", "Extended", "stopped", an adopted X server, a version, a count, a plugin's trust, an automation run's trigger                                    |
| `info`    | Worth knowing, or a recommendation        | "Recommended" (password storage), "FTP" (its edit limits in the tooltip), "develop" (the build), a spawned session                                                                                                             |
| `accent`  | A mode the user turned on                 | "sudo" in the file editor, "Always" (a shell integration entry), a termiHub-managed X server, an agent update in progress                                                                                                      |
| `success` | A check that passed                       | a plugin's "Compatible" / "This computer", an agent that is up to date, a live connection or service ("alive", "Connected", "up"), a close dialog's kept outcome ("Keeps in background", "Moves to …"), a plugin that is "On"  |
| `warning` | A limit, or something waiting on the user | "Read-only", "View only", "Native", "restart required", "unknown language", "Connecting…", "Reconnecting…", "paused", a service that runs but fails, an agent update available, a held-back plugin install, a "Blocked" plugin |
| `danger`  | A failure or something urgent             | "Security" (update), "Connection failed", "Session ended", "dead", "Error", an agent that needs an update, a close dialog's lost outcome ("Ends — running …", "Unsaved — discarded"), a plugin that failed or "Crashed"        |

A toned badge keeps its label in `--text-primary` on its tint (#5740); the outline, the tint and its
glyph carry the tone, and the word or glyph carries the meaning, so the tone is never told by colour
alone. A badge with a tooltip a keyboard user must reach takes `tabIndex={0}`. A component may give a
badge a class for its place in a row (margins, flex, a cut), never for its look:
`components/ui/badge.guard.test.ts` fails on a new badge-named rule outside `components/ui/`, on
a look property in such a layout class, and on a hand-drawn status tag whatever its class is named
(a status tint, a radius and an inline display in one class family, #9715). An access summary or a toggle is a `Chip`, not a badge. A
status bar segment (the monitor's "Paused", "Stale", "Reconnecting…") is a `status-bar__item`, not a
badge: it is not boxed.

## Disabled states

A control that is off and has a reason to give is **off with a reason** (#9023): there is one
implementation for buttons and one for menu rows, modelled on the command palette's off rows.

- It is `aria-disabled="true"`, never native or Radix `disabled`, so Tab or the arrow keys and
  type-ahead still reach it. Activating it does nothing.
- Its reason is its description (`aria-describedby`), so a screen reader speaks it on focus, and it
  shows on keyboard focus as well as on hover.
- It looks exactly like a disabled control. Only the reason on focus is added.

**Buttons.** Give `Button` a `disabledReason` (a string while off, `null` while on). It draws the
reason in the button's own tooltip, opened from the focused button itself, and `tooltip` holds what
the tooltip says while the button is on ("Next (Enter)"). Never anchor a tooltip on a `<span>`
around a disabled button: the span cannot take focus. Where the reason is already a line on screen,
pass that line's id as `disabledReasonId` instead, as `ConfirmDialog` does with its foot-note.

**A dialog footer's reason line.** In a `Modal` footer, say why the primary is off with
`OffReasonNote`, the foot-note line `ConfirmDialog` draws: give it the reason with an id and pass
that id as the button's `disabledReasonId`. The reason then shows as a line at the left of the
footer, not in a tooltip, and the line renders nothing while the button is on. Never hand-roll the
line. The security dialogs (Unlock, the password prompt's Connect, Generate key) use it, and the
SSH key row puts one line under Copy public key and Install on server while Key path is empty.

**Menu rows.** Give `MenuItem` or `MenuSubTrigger` a `disabledReason`. The row keeps the disabled
row's look, but keyboard focus highlights it and shows the reason on a line under the label;
selecting it does nothing and keeps the menu open. An off `MenuSubTrigger` opens nothing. A row
whose `hint` or `description` already says the reason keeps it, and the reason is spoken once. The
shared row items (`EditMenuItem`, `RenameMenuItem`, `DeleteMenuItem`, …), `FolderRowMenuItems` and
"Move to folder ▸" take only a `disabledReason`, and a file browser action's `disabledReason` reaches
its "…" menu entry. A menu-wide note line
(the agent-reconnecting note) may stay as a summary, but each row it covers still carries the
reason.

A control with no reason to give may stay plainly disabled: nothing to act on (Paste with nothing
copied), the current choice or place (the current window in "Move to window", Move up on the first
row), or a placeholder line whose label is the message ("No bookmarks yet"). `app/src/test/offWithReason.guard.test.ts` rejects a tooltip on
a span around a disabled `Button` and a disabled menu row with a `hint`, and lists every plainly
disabled menu row, so a new one has to choose.

## Feedback and toasts

No mutating or async action resolves silently, but the changed screen is the feedback:

| Situation                                                   | Feedback                                                 |
| ----------------------------------------------------------- | -------------------------------------------------------- |
| Button-initiated change (Save, Delete, Apply)               | The async `Button` lifecycle; the changed row or control |
| Result with no other on-screen state (a connection test)    | `InlineStatus` beside the button                         |
| Success or info while a dialog is open                      | The dialog's own status line (`Modal`)                   |
| A dialog that closes on success, opened from a visible page | `InlineStatus` on that page, under the opening button    |
| Failure shown in place (a dialog, a settings panel)         | `InlineStatus kind="error"` with `role="alert"`          |
| Field-level problem                                         | The `Field` error                                        |
| Blocking connect                                            | `ConnectProgress` over the session                       |
| Failure, background event, off-screen result or undo offer  | A toast                                                  |

A failure line in place always draws the failure glyph, so it never differs from other text by
colour alone: render it through `InlineStatus kind="error"` (pass `id` when a control points its
`aria-describedby` at it) or a `Field` error, never a red `<p className="…__error">`
(`app/src/test/inlineFailureLineGuard.test.ts`).

`toast` (`app/src/components/ui/Toast/`) wraps `sonner` with `success`, `info`, `warning`, `error`,
`failure`, `loading`, `progress`, `promise` and `dismiss`. Errors and warnings persist until
dismissed; success and info dismiss on their own; a loading toast resolves in place. Work running in
the background (an automation or scheduled run, an agent setup or update, a bulk reconnect) uses
`toast.progress`: a loading toast that always offers Hide, which takes it away while the work goes
on (later updates stay hidden, the outcome still toasts), and Stop or Cancel when the work can be
stopped. A bare `toast.loading` is only for a short action on the allow-list in
`app/src/test/toastLoadingGuard.test.ts`. An outcome the subject's own strip or row already
shows on screen is not toasted a second time, but it is still recorded: raise the toast as usual
with `quiet: true` (`toast.failure({ …, quiet })`). Nothing goes on screen, any toast under its id is
taken down, and Recent notifications keeps the entry with its description, Details, buttons and
link (`app/src/test/quietOutcomes.test.ts`). A warning is for something that
wants a look but is not a failed action, such as unsaved text a restart could not bring back. Every `toast.success`, `toast.info` and
`toast.promise` call carries a `// toast-policy: <reason>` comment within three lines above it, with
one of `background`, `off-screen`, `undo`, `no-in-place-surface`, `dialog-status` or
`explains-outcome` (`toastPolicy.test.ts`).

A toast's buttons have three slots, each with one job and one look
([#9110](https://github.com/armaxri/termiHub/issues/9110)):

| Slot     | What goes there                                                                                               | Look                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `action` | The one thing to do: Retry, Open, Install, Undo                                                               | A grey button under the message; the primary button at the right beside a decline |
| `cancel` | Only a real decline: "Not now", "Hide" on a progress toast, Undo beside a leading Retry, Stop beside Continue | A ghost button before the action                                                  |
| `link`   | Where to go: Show, Show in folder, Reveal, Review…, Export diagnostics, Show output                           | The shared link button under the description                                      |

Every undo offer goes through `showUndoToast` (`utils/undoableDelete.ts`), so Undo looks the same
everywhere: the info glyph and one grey Undo button, with a navigation such as the import's Show as
its `link`. A button that leads somewhere never sits in `cancel`, which would draw it as a decline
and make the other button primary. A toast has one link: an automation run's toast links its
History, or "Edit step N" when changing that step can fix the failure, and a run that still holds
its program's output links Show output instead. The History row of the run offers the editor, Run
again… and Show output. A refused run's "Run on…" is its link beside the terminal's own action.
Every `cancel:` carries a `// toast-decline: <reason>` comment naming `not-now`, `hide`, `undo` or
`stop` (`toastDeclineSlot.test.ts`); the guard also fails on an Undo button raised outside
`showUndoToast`, and on an `action` that leads somewhere: a label starting with Show, Reveal or
Go to, an "Open … in …", or a label helper such as `fileManagerActionLabel()` (#9226). An Open
that opens the file itself is an action. A failed connect away from the agent's row offers Retry,
with Show agent as its link.

Every "saved to a file" outcome raises one toast, `toastSavedFile` (`utils/savedFileToast.ts`):
the title names the file, the description is its path, Open is the action (left out for a file
termiHub's editor cannot show, such as a zip), and the file-manager action is the link. A save
that left something out uses the warning tone and lists what is missing behind Details. A failed
save raises the shared failure toast. Where the saved file is shown in place instead, in Report a
problem and on the root crash screen (which has no toast host), it is one row, `SavedExportRow`
(`components/Help/SavedExportRow.tsx`): "Saved _file name_ (N files)" with the file-manager link.

A copy of several items that fails on one stops there (`TransferBatch`, `hooks/transferBatch.ts`):
its failure toast names what failed and what was not tried, with Continue (skip it, copy the rest)
as the action and Stop as the decline. A batch that did not copy everything ends with one summary
that counts what was copied, what failed and what was not tried.

When the stack shows fewer toasts than it holds (three, or one in a short window), a failure or
warning stays in view ahead of a plain success/info toast, and a toast with a button (Review…,
Retry, an undo offer) stays in view ahead of one without: the toast that makes way waits behind the
"+N more" row until there is room or the row expands the stack.

"Dismiss all" ([#9499](https://github.com/armaxri/termiHub/issues/9499), `dismissAllToasts` in
`toastDismissAll.ts`) takes every toast down except loading ones, which keep their work's toast.
It is a button at the end of the same row under the stack: beside "+N more" while toasts are out
of view, and alone, shown while the pointer or keyboard focus is in the stack, on a stack of two or
more. The command palette has it as "Dismiss all notifications", unbound by default. Each toast is
dismissed as its close button would, so all stay in the notification history, and a screen reader
hears how many went and that they are still there.

Toasts that reach the stack are kept in the session's notification history
(`openNotificationHistory`, `useToastHistory`): errors and warnings always, success and info when
shown. It is in memory only and starts empty on every launch. A history row draws what its toast
drew, with the same pieces ([#9109](https://github.com/armaxri/termiHub/issues/9109)): the
description, Details and link through `toastDescription`, and the decline before the action. Every
button stands there until it is pressed, except an offer bound to its moment: `ToastAction.expires`,
set only by `showUndoToast` and the reopen-tab offer, shows while its toast is on offer and then
reads "Undo no longer available". The same notification raised again folds into its row, moved to
the top and marked "×N".

## Scrollbars

Scrollbars are styled once in `app/src/styles/global.css`: thin, with a thumb that is visible at rest
on every platform (`--scrollbar-thumb`) and brightens on hover (`--scrollbar-thumb-hover`).
Components never hide or restyle them. The one exception is `Terminal/Terminal.css`: the terminal
draws its own gutter scrollbar with the same tokens, because in horizontal-scroll mode a bar on the
widened `.xterm` element would drift. A strip that scrolls sideways under its own controls (the tab
bar) uses `.scrollbar-hidden` and is scrolled with the wheel, the keyboard and its "N more" list.

A list cut by its box says so in words: `MoreBelow` (`ui/MoreBelow.tsx`) shows "3 more below",
counted by `hooks/useRowsBelow.ts`, while rows end below the visible edge. A dialog that lists
things passes `moreBelowRows` (a selector for its rows) to `Modal`, which leads its footer with
the cue (Open connections, the Quit dialog); the transfer panel shows it in its footer.

## Bars

`Progress` (`ui/Progress.tsx`) draws every bar in the app: transfer and setup progress
(`kind="progress"`, ARIA `progressbar`, indeterminate when the total is unknown) and readings
within a range such as the monitoring menu's usage and per-core CPU bars (`kind="meter"`, ARIA
`meter`, `orientation="vertical"` for the per-core bars). Its track is `--bg-tertiary` with a 1px
`--border-input` boundary, which reaches 3:1 on every surface a bar sits on in every built-in
theme, so a low value still reads as part of a whole. The fill colour is a `tone`: `accent`,
`success`, `warning` or `critical`; a legend swatch takes the same colour with
`progressToneClass(tone)`. A call site sets only the bar's size with a class, never its colours.
`themes/barTrackContrast.test.ts` grades the track and fills, and
`components/ui/oneBar.guard.test.ts` fails when a component draws a bar of its own.

## Disclosures

`Disclosure` (`ui/Disclosure.tsx`) is every control that opens more content in place: a toast's
or an error's "Details", "Show 3 sessions", "How connecting works". It is a native `<details>`,
so it is keyboard-operable, and its summary leads with the same `ChevronRight` a collapsible
sidebar section uses, turned down when open; the browser's own triangle never shows. A call site
passes the summary and the content, never its own `<details>`, marker or chevron.
`components/ui/disclosure.guard.test.ts` fails on a bare `<details>`/`<summary>`, and the rendered
layout audit (`tests/visual/layoutAudit.ts`) reports a summary that draws the native marker.

## Resize handles

Every docked edge that can be dragged has one handle: the sidebar's side edge, the separator
between the sidebar's Saved and Remote agents sections, the Transfers panel's top edge and the split
view's dividers. They look, move and answer to keys the same way.

- **Look.** The handle wears `.resize-handle` (`App.css`): a `--resize-handle-width` strip,
  `--resize-handle-color` (transparent) at rest, lit with `--resize-handle-hover-color` on hover,
  while dragged (`.resize-handle--active`, or a split divider's `data-separator="active"`) and on
  keyboard focus. The lit bar is the focus indicator, so no focus ring is drawn beside it. A 3px
  hit area on each side makes it easy to grab. It is laid across the axis it resizes by its
  `aria-orientation`, which also picks the `col-resize` or `row-resize` cursor. A line that
  separates the two sides belongs to the side after the handle (its top or left border), not to
  the handle.
- **Semantics.** A focusable `role="separator"` with an accessible name, its value and its bounds
  (`aria-valuenow`, `aria-valuemin`, `aria-valuemax`).
- **Keys.** The arrows along its axis move the edge the way they point; Home and End send it to
  its bounds. An edge sized in pixels steps by its own pixel step (the sidebar 16 px, the
  Transfers panel 30 px). An edge that shares room between two neighbours steps by 5 % of the pair
  and keeps each neighbour at least 5 % (the sections) or its minimum size (a split).
- **Hint.** Hover or keyboard focus shows one sentence in the shared `Tooltip`: "Drag to resize,
  _the double-click_. When focused, the arrow keys resize it." It is built from what the
  double-click does, never written at the call site, and no native `title` is set.
- **Double-click** puts the edge back where it rests, and the hint names it: the sidebar's edge
  resets to its default width of 260 px ("double-click to reset"), a shared edge evens out its two
  neighbours (the sections and a split divider, "double-click to even out"), and the Transfers
  panel switches between its default and largest height.
- **Code.** Every edge renders `ResizeHandle` (`components/ui/ResizeHandle.tsx`), which applies
  `.resize-handle` and `.resize-handle--active`, shows the hint and takes a `doubleClick` kind
  (`"even-out"`, `"toggle-size"` or `"reset"`). An edge in the app's own layout passes the props
  `useDragResize` (`hooks/useDragResize.ts`) returns, which drive the drag, the keys, the aria and
  the double-click. A shared edge passes its value as a percent with `pxPerUnit`, so the edge
  stays under the pointer (`useSectionResize`). A split divider passes its `separator` props, and
  `ResizeHandle` renders react-resizable-panels' `Separator`, which has the same keys, with the
  library's own double-click turned off. `hooks/oneResizeHandle.guard.test.ts` fails when a file
  other than `ResizeHandle` uses the class, spreads the hook's props, imports the `Separator` or
  words the hint, when a docked edge skips `ResizeHandle` or its `doubleClick`, and when a resize
  cursor is set anywhere else.

## Target size

Every click target is at least 24x24 px (WCAG 2.2 AA 2.5.8). A control drawn smaller than that (a
tab's or a tab-group chip's close X, the New tab group control, the Settings nav's Advanced toggle)
keeps its look and wears `.ui-hit-target` (`global.css`): an invisible box centred on it, at least
`--target-size-min` on each side, that the pointer hits as the control itself. Audits such as axe
measure the box, not that overlay, so a control they see and that draws nothing around its content
at rest (the Advanced toggle) also wears `.ui-hit-target--box`: its box grows in transparent borders,
the top into the gap before it, and what follows it moves down by that much. Never grow a small target with a
bigger icon or padding of its own. `tests/visual/targetSize.spec.ts` measures the hit
areas in the rendered app, including the close glyphs that are hidden from assistive tech, where
the axe scan cannot see them.

## Motion

Dialogs and toasts share one enter (fade and a small rise) and exit, timed with the
`--transition-*` tokens. All motion sits inside `@media (prefers-reduced-motion: reduce)` rules.
**Settings ▸ Accessibility ▸ Reduce motion** can override the OS: the build rewrites those media
blocks to also answer to `data-reduce-motion` on `<html>`, and `usePrefersReducedMotion()` reads the
same attribute. Essential spinners (`.motion-essential-spinner`, used by `Spinner`) stand still
under reduced motion, beside a text label that carries the progress.

A cue that must still be seen under reduced motion has a static resting form and only adds the
fade under `prefers-reduced-motion: no-preference`. The terminal's visual bell (`terminalBell.ts`)
is one: a wash of the terminal surface in the bell mark's `--text-accent` fades out over
`--transition-slow` with motion, and holds still for one second without it, beside a bell chip in
the terminal's corner stack. It is never a frame: a frame at the focus-ring width marks the active
pane of a split. In forced colours the chip replaces the wash.

## Icons

One glyph means one thing. A connection type's glyph is how a user tells an SSH row from a local
one at a glance, so it is drawn only for that type. `TYPE_ICONS` in `utils/connectionIcons.tsx`
owns the type glyphs; a surface that shows a type draws `ConnectionIcon` or `ConnectionTypeIcon`.
Generic meanings take their glyph from `MEANING_ICONS` in `utils/meaningIcons.ts`, never a direct
import of a type's glyph.

| Meaning                                                                                                                                                                                                                                                 | Glyph (lucide)                                   | Owner                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------- |
| SSH connection                                                                                                                                                                                                                                          | `square-terminal`                                | `TYPE_ICONS.ssh`                   |
| A shell: a local shell connection or an agent shell session                                                                                                                                                                                             | `terminal` (`>_`)                                | `TYPE_ICONS.local`                 |
| Serial · Telnet · Docker                                                                                                                                                                                                                                | `cable` · `router` · `container`                 | `TYPE_ICONS`                       |
| VNC · RDP · WSL · remote agent                                                                                                                                                                                                                          | `screen-share` · `laptop` · `penguin` · `server` | `TYPE_ICONS`                       |
| A terminal: Settings ▸ Terminal, New/Show terminal, exited process, cd here                                                                                                                                                                             | `panel-bottom`                                   | `MEANING_ICONS.terminal`           |
| A palette command without its own glyph                                                                                                                                                                                                                 | `chevrons-right`                                 | `MEANING_ICONS.command`            |
| A command line: the "Run command" step, a workflow run's command                                                                                                                                                                                        | `code`                                           | `MEANING_ICONS.commandLine`        |
| A service (SSH tunnel, file server): Services view, indicator, rows, palette                                                                                                                                                                            | `radio-tower`                                    | `MEANING_ICONS.service`            |
| A remote host that is not an agent: SSH host import, jump host, path hop, files                                                                                                                                                                         | `monitor-cloud`                                  | `MEANING_ICONS.host`               |
| Ping: the tool, its tab and quick action, "Ping this host", a failed connect's step                                                                                                                                                                     | `activity`                                       | `MEANING_ICONS.ping`               |
| The Network tools view: activity bar, a row menu's "Network tools" submenu                                                                                                                                                                              | `stethoscope`                                    | `MEANING_ICONS.networkTools`       |
| Open connections: gear menu, Services "…", palette                                                                                                                                                                                                      | `signal`                                         | `MEANING_ICONS.openConnections`    |
| A service's Activity                                                                                                                                                                                                                                    | `file-clock`                                     | `MEANING_ICONS.serviceActivity`    |
| A host's live stats: status-bar host item, Settings ▸ Monitoring                                                                                                                                                                                        | `chart-column`                                   | `MEANING_ICONS.hostStats`          |
| Something failed: a row's failure mark, a failed tab, a failed agent setup, a danger confirm, an error notice                                                                                                                                           | `octagon-x`                                      | `MEANING_ICONS.failure`            |
| Something wants a look but did not fail: a row's warning mark, a warn confirm, a caution hint                                                                                                                                                           | `triangle-alert`                                 | `MEANING_ICONS.warning`            |
| Connect: a connection's, favorite's, recent session's and offline agent's row action and menu, the agent setup tab, Quick connect…, Start session                                                                                                       | `play`                                           | `MEANING_ICONS.connect`            |
| A session that keeps running in the background: the restore prompt, the close-window dialog's detach                                                                                                                                                    | `plug`                                           | `MEANING_ICONS.keepsRunning`       |
| Automations: activity bar, automation rows, menus and triggers, the palette's automation entries                                                                                                                                                        | `zap`                                            | `MEANING_ICONS.automation`         |
| Retry: a failed connect's Retry and Retry now, a crashed panel, a file load or save, a transfer, a service, a plugin, monitoring, a listing                                                                                                             | `refresh-cw`                                     | `MEANING_ICONS.retry`              |
| Refresh a list and Reconnect: the same deed as Retry, so the same glyph                                                                                                                                                                                 | `refresh-cw`                                     | direct import                      |
| Disconnect and the state it leaves: a terminal tab's, an agent's, Open connections' and a remote desktop's Disconnect, the mark of a tab or session you disconnected, the "On disconnect" trigger                                                       | `unplug`                                         | `MEANING_ICONS.disconnect`         |
| A deleted connection still named by a trigger or a schedule, a schedule blocked until you pick another                                                                                                                                                  | `link-2-off`                                     | `MEANING_ICONS.connectionGone`     |
| Up, the parent folder of a file listing: the File browser's and each transfer pane's Up (never the upload arrow)                                                                                                                                        | `corner-left-up`                                 | `MEANING_ICONS.upFolder`           |
| New output in a tab that is not shown: its tab, tab-list row, palette row and tab-group chip (#8436)                                                                                                                                                    | `circle-small`                                   | `MEANING_ICONS.newOutput`          |
| A terminal bell (BEL) in a tab that is not shown: its tab, tab-list row, palette row and tab-group chip                                                                                                                                                 | `bell-ring`                                      | `MEANING_ICONS.terminalBell`       |
| Unsaved changes in an editor tab, after its title (never a dot: new output is the dot) (#8442)                                                                                                                                                          | `asterisk`                                       | `MEANING_ICONS.unsavedChanges`     |
| Copy name, the name as text: a file row's menu in the File browser and each transfer pane (never the plain copy glyph, which copies the file)                                                                                                           | `clipboard-type`                                 | `MEANING_ICONS.copyName`           |
| Copy path, a path as text: a file row's menu, a listing's "…" menu, the path bar's button, the folded breadcrumb, Settings' data folder                                                                                                                 | `copy-slash`                                     | `MEANING_ICONS.copyPath`           |
| Duplicate, a copy of an item as a new item: every row menu's Duplicate, a service row's Duplicate, a file's Copy to… (never the plain copy glyph)                                                                                                       | `copy-plus`                                      | `MEANING_ICONS.duplicate`          |
| Restore a termiHub backup: the start screen's and the palette's Restore from backup…, Settings ▸ Backup & restore's Restore… (never the import glyph)                                                                                                   | `archive-restore`                                | `MEANING_ICONS.restoreBackup`      |
| Update, or an update available: an agent's Update agent…, version badge, update strip and Update dialog, a plugin's update notice (never the straight up arrow)                                                                                         | `circle-arrow-up`                                | `MEANING_ICONS.update`             |
| An agent's running sessions: a connected agent's Running sessions… (never the shell glyph New shell session draws)                                                                                                                                      | `layout-list`                                    | `MEANING_ICONS.runningSessions`    |
| A dropped link: a terminal's and a remote desktop's "Session ended" for a lost link, "Session lost", the tab mark of either, a remote editor's lost link                                                                                                | `wifi-off`                                       | `SESSION_END_ICONS.link`           |
| Waiting for something outside the session (#9390): the tab mark of a terminal waiting for its unplugged serial device ("Waiting for <device>") or for its agent ("Waiting for agent"), its tab-list, palette and agent rows, and a held initial command | `hourglass`                                      | direct import                      |
| Power on or off: Shut down agent…, Wake, switching a plugin or a schedule on or off                                                                                                                                                                     | `power`                                          | direct import                      |
| Restart, Reset to default and Reload (a session, plugin, service, monitor or app update; a setting, layout or zoom; a crashed window or a changed file; "Set up again")                                                                                 | `rotate-ccw`                                     | direct import, listed in the guard |
| Run again, a past run once more: a History run's Run again… in its details and row menu, a network tool's Re-run (#8585)                                                                                                                                | `rotate-ccw`                                     | `MEANING_ICONS.runAgain`           |

An action that opens a page in the browser says so one way (#9112): it keeps its leading subject
glyph and sets `opensExternal` on `Button` or `MenuItem`, which draws the shared `ExternalMark`, a
small trailing `arrow-up-right` after the label, and adds "(opens in browser)" to the accessible
name. No surface draws its own external glyph: `external-link` stays the move-to-new-window and
open-in-file-manager glyph. `components/ui/externalLink.guard.test.ts` fails when a Button or menu
row whose click reaches a browser opener does not set `opensExternal`.

The first steps a new user is offered (New connection, New terminal, Import from another tool and
Restore from backup) have one label and one glyph, defined once in `FIRST_STEP_ACTIONS`
(`utils/firstStepActions.ts`). The start screen, the Connections empty state and "New" menu, the
File browser's empty state and the command palette all read from it (#8537): New connection draws
the plus, New terminal `MEANING_ICONS.terminal`, Import the import glyph and Restore its own.

`utils/meaningIcons.guard.test.ts` fails when a production file imports a built-in connection
type's glyph (SSH, local shell, serial, Telnet, Docker, VNC, RDP or agent) outside the type map and
that type's own surfaces, which it lists. It also fails when two meanings share a glyph, or when a
file other than the meaning map imports the Ping, Network tools, Open connections, service Activity
or host-stats glyph (#8177): the pulse means Ping only. The failure and warning glyphs are guarded
the same way (#8214): every surface draws them as `MEANING_ICONS.failure` / `.warning`, so the
triangle never says "failed" and no surface tells a failure from a warning by colour alone. The
circle-! (`circle-alert`) has no meaning of its own and is not drawn at all (#8235): a field's error
line, an error overlay and a "Not saved" mark are failures and draw the octagon. A plugin crash is a
failure too: the plugin tab's crash strip, its tab mark and a Crashed plugin in Settings ▸ Plugins
draw the red octagon, and the tab mark is named by the strip's heading ("The plugin stopped
unexpectedly"), never "Connection failed" (#8288). The crossed monitor (`monitor-x`) means only a session taken over by another
termiHub, besides two "this computer" uses: an X11 forwarding chip that failed and a plugin that is
not available for this computer.
Connect has one glyph, the triangle, on every row, menu and strip that offers it, an agent's
included; the guard lists each Connect surface and fails when one draws Connect another way. The
triangle also means Run and Start elsewhere (an automation, a tool, a service), which is the same
deed. The plug means only a session that keeps running in the background, and the bolt only
Automations: only the meaning map imports either. Wake-on-LAN's Wake draws the power glyph, as its
Send does; the serial DTR line draws `monitor-check`.
The plain copy glyph copies a file or item itself (Copy, Ctrl+C, to paste it as a file). Copy name
and Copy path copy text, so they draw their own glyphs, `MEANING_ICONS.copyName` and
`.copyPath`, which only the meaning map imports (#8394). Duplicate makes a new item, so it draws
`MEANING_ICONS.duplicate` through the shared `DuplicateMenuItem`, apart from a service's Copy
address beside it (#8419).
Disconnect has one glyph, `MEANING_ICONS.disconnect`: the unplug, on a terminal tab's menu, an
agent's menu, Open connections and a remote desktop's toolbar. A session you ended draws it too, in a
terminal and a remote desktop alike: both take their "Session ended" icon from the terminal's
session-end icons, by cause.
An ended session draws one icon per cause wherever it shows: its tab's status mark, its row and
group label in the agent's session list, the terminal's notice and the remote desktop's hero all
pick it from `SESSION_END_ICONS` by the one cause-to-kind map (`sessionEndKindOf` in
`Terminal/dropCopy.ts`). A dropped link, a timeout, a server closing the link under a session, a
lost session and an end with no known cause draw `wifi-off`; your own Disconnect draws the unplug;
a lost serial device draws `usb`; a normal end, including a remote desktop server that ended the
session on purpose (a logoff, "The server ended the session."), draws the check; a process exit
draws the terminal glyph in a notice and the stop sign on a tab. The tone follows
`SESSION_END_TONES`: only a dropped link and a lost device are an alert (the tab mark's red, the
notice's and the hero's amber). The agent's "Session ended" label draws an icon only when all its
rows ended the same way. `sessionEndIcons.guard.test.tsx` renders each surface per cause and fails
when two of them disagree. An agent setup tab's mark follows its setup's outcome, not a cause: it
draws the icon its setup notice draws, both from `SETUP_OUTCOME_ICONS`
(`Terminal/agentSetupOutcomeIcons.ts`). A failed setup draws the failure octagon in red, a
cancelled one the stop glyph in a neutral tone, an installed agent the check;
`agentSetupOutcomeMarks.guard.test.ts` fails when the two disagree. Only the meaning map imports the unplug: a dropped link, a session
lost with it and a remote editor's "connection lost" banner are not Disconnect and draw the
terminal's dropped-link icon (`SESSION_END_ICONS.link`); a deleted connection draws the broken
link, `MEANING_ICONS.connectionGone`, which only the meaning map imports too. The log-out arrow is not drawn at all, and the power glyph means only
switching something on or off, never a session that ended. An agent is the server glyph wherever
it is drawn, the status bar's agents chip included, from the type map (`ConnectionTypeIcon`).
Retry has one glyph, `MEANING_ICONS.retry`: the refresh glyph, on every surface that offers it, Retry
now included. Refresh and Reconnect draw the same glyph, as they are the same deed, so the map does
not own it alone; instead the guard lists each Retry surface and fails when an arrow glyph is drawn
beside a Retry. The clockwise arrow (`rotate-cw`) is not drawn at all. The counter-clockwise arrow
means Restart, Reset to default, Reload or Run again, never Retry, and only the files the guard
lists for those import it.
Run again draws `MEANING_ICONS.runAgain`, that arrow, wherever it is offered: a past automation
run's Run again… in its History details and row menu, and a network tool's Re-run (#8585). It is
never Connect's play triangle; the guard lists each Run again surface.
The octagon is red and the triangle amber on every surface (#8238). A banner keeps its text in
`--text-primary` for contrast, so a glyph drawn in one carries its meaning's tone class,
`MEANING_TONE_CLASS.failure` / `.warning` (`utils/meaningIcons.ts`, rules in `ui/ui.css`), instead
of inheriting the text colour; the guard fails a banner's failure or warning glyph without it. A
held-back install in the plugin catalog is the amber "no" sign, the same as the sidebar's Blocked
mark (#8239). A field whose value is saved but only flagged (a default shell that cannot start)
shows the amber warning hint and no red invalid border (#8240).

One outcome has one tone on the connect overlay (#8260). `ConnectProgress` maps each resting phase
to a tone in one table (`RESTING_LOOK`): a failed and a timed-out connect are failures (the connect
did not complete and offers Retry), so both draw the red octagon badge, the red failed stage and the
red error box; the heading ("Timed out") and the time line ("Gave up after …") give the reason. An
aborted connect is neutral: the grey stop square, no error box. A remote desktop session that was
up and has ended rests on the same overlay (`ended`, #8478): the neutral circled badge holds its
session-end glyph, toned by cause as the terminal's notice is, with the type and host chips of every
other state, and no error box. `ui.css` tones the badge, the
stage and the box from the root's `data-tone` alone, and `ConnectProgress.tone.guard.test.ts`
fails when the three diverge or a phase is toned on its own.

Stopping a running thing (a session, a service, a monitor, a network tool's run, a recording, an
automation) draws `StopIcon` (`components/ui/StopIcon.tsx`): a small solid square, about 60% of the
icon box, in every row, menu and panel. A full-size solid square is as big as a menu's check box and
reads as a ticked one, so in a menu row Stop also takes `--color-error`, as on the toolbar's
recording chip (#9056). It is also `MEANING_ICONS.stop` (#8245): Abort, Stop reconnecting, cancelling a transfer and
the state a stop leaves ("Connection aborted", a stopped run, "Agent setup cancelled", "Will be
stopped") draw the same square, in a neutral tone, never amber. Only a tab whose process exited by
itself keeps its own glyph. The "no" sign means only Blocked (held back until you change something)
and is drawn as `BLOCKED_GLYPH`; the colour picker's "no colour" swatch is the one other use.
`components/ui/stopIcon.guard.test.ts` and `utils/meaningIcons.guard.test.ts` fail on any other stop
glyph, on a `Ban` import outside `BLOCKED_GLYPH` and on a stopped state drawn in amber.

## Token discipline

`app/src/styles/tokenDiscipline.test.ts` fails the build when component CSS or TSX:

- uses a raw hex color, a bare `#fff`, or an `rgba(0, 0, 0, 0.7)` scrim;
- uses a raw `font-size`, `font-weight`, `letter-spacing`, `border-radius` or `z-index`, or a
  numeric inline `zIndex`;
- uses an off-scale `padding`, `margin` or `gap` value (1 px hairlines are allowed);
- sizes an icon with a number instead of an `ICON_SIZE` tier or an `--icon-*` token;
- references an undefined token;
- uses `--text-disabled` outside a disabled-state selector, or `--font-size-2xs` outside count
  badges;
- rebuilds the uppercase tracked label instead of using `.ui-section-label`;
- hides or restyles a scrollbar outside the allowlist;
- imports Radix dialog, menu or select parts outside `ui/`, or adds a bespoke `__btn`, `__empty` or
  `__placeholder` class.

## ConfirmDialog

`ConfirmDialog` (`app/src/components/ui/ConfirmDialog.tsx`) is the one confirmation dialog. It composes
`Modal` + `Button` (+ `Checkbox`). Use it before a destructive or irreversible action, before a heavy
action the user may not expect, and for a small decision that needs a form (the body slot). Do not
hand-roll a confirmation on a raw `Modal`.

| Prop                                  | Meaning                                                                                                          |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `open`, `title`                       | Controlled; the caller closes it                                                                                 |
| `message`                             | Plain body text, also the dialog's accessible description                                                        |
| `children`                            | Body slot under the message, for a small form or extra controls                                                  |
| `variant`                             | `default` (no icon), `warn` (amber warning triangle), `danger` (red failure octagon); `icon` overrides the glyph |
| `confirmLabel`, `cancelLabel`         | Default "Confirm" / "Cancel"; name the action ("Delete connection")                                              |
| `confirmVariant`                      | Confirm button variant, default `danger`                                                                         |
| `confirmIcon`, `confirmDisabled`      | Icon inside the confirm button; disable it while the body form is invalid                                        |
| `onConfirm`                           | A returned promise drives the button's pending, success and error states                                         |
| `confirmErrorToast`                   | Default `true`; `false` when `onConfirm` reports its own failure                                                 |
| `onCancel`, `onDismiss`               | Cancel button; Escape, scrim and close go to `onDismiss` when given, else `onCancel`                             |
| `confirmOnEnter`                      | Default `true`; `false` for a confirmation that needs a deliberate click                                         |
| `dontAskAgain`                        | `{ checked, onChange, label? }`: a "Don't ask again" checkbox                                                    |
| `alternateAction`, `secondaryActions` | Extra non-default choices between Cancel and confirm ("Keep both", "Skip"); Enter never runs them                |
| `size`, `testIdBase`                  | `md` or `lg`; test ids `<base>-cancel`, `<base>-confirm`, `<base>-dont-ask-again`                                |

Fixed behavior:

- Cancel gets focus on open, so a stray Enter never runs the action.
- Enter confirms from the confirm button or a single-line text field, never from Cancel, another
  action button, or a checkbox, radio, switch, select or multi-line field in the body.
- A `danger` dialog (by `variant` or `confirmVariant`) has the `alertdialog` role.
- Footer order: Cancel, secondary actions, alternate action, confirm.
- A secondary action that is off says why: give it `disabledReason`. A choice that can never apply
  is left out instead of shown greyed.
- A confirm button that is off says why the same way: give it `confirmDisabledReason`; Enter does
  nothing while it is off.
- Both are off with a reason (see [Disabled states](#disabled-states)): they stay in the tab order,
  and every reason shows in one place, the foot-note on its own row above the buttons
  (`ModalFootStatus`, as the editors' status lines), tied to its button with `aria-describedby`.
  Keep a reason to one short line. A counted confirm ("Reopen 4 selected") drops the count at
  zero ("Reopen selected"), never "0 selected" (`pickActionLabel`).
- A name in the title or message goes in `ConfirmName` ("Paste 11 lines into router-1?"): it stays
  on one line, never split at a hyphen, and a long one is cut in its middle with the full name on
  hover.

**Don't ask again.** The checkbox applies on confirm, not when ticked: write the preference in
`onConfirm`. Before opening the dialog, the caller checks the stored preference and runs the action
directly if the user opted out. Every such preference can be turned back on under **Settings ▸
Safety prompts**.

## Sidebars and lists

Every sidebar view and every list of saved items follows the rules below, and each rule has one
shared implementation. An area never builds its own variant of a header, row, menu, delete flow,
rename, reorder, folder tree or empty state. Wording for these surfaces is in
[Copy style](copy-style.md) ([List rows](copy-style.md#list-rows-names-not-settings),
[Empty sidebar areas](copy-style.md#empty-sidebar-areas), [Delete vs Remove](copy-style.md#delete-vs-remove)).

### Header order

Every sidebar view stacks the same parts in the same order (#7904), with no exception:
Connections, Recent, Workspaces, Automations, Services, Network tools and Plugins alike (#8145):

1. The view title.
2. `SidebarToolbar`: **New…** first, then the view's other actions, then at most one "…" at the
   right edge (Network tools has none: everything fits). That "…" holds the actions that do not fit and the list's own tools (`menuEntries`,
   e.g. a foldered list's Collapse all, Expand all and Sort by name), so a view never shows two
   "…" side by side at any width (#8144). Every view passes `actions`; none adds its own buttons.
   - **The New label:** it reads **New ▾** when it opens a menu of kinds (Connections,
     Automations, Services) and `New <thing>` when it creates one kind (Workspaces' "New
     workspace", Network tools' "New monitor"). Its accessible name may say more ("New service").
   - **Icons:** every toolbar action's icon is `ICON_SIZE.sm`; New's is the plus.
   - **Labels:** every action is labelled while it fits and folds into the "…" when it does not;
     none is icon-only beside the "…" (Plugins' **Browse plugins…**, **Install from file…**,
     **Check for updates**, #8167). A destructive action goes in the "…" (`menuEntries`, `danger`,
     last), never at the right edge as a lone button: Recent's "…" holds **Clear history…** (#8160).
   - **Import and export** of a list (Connections, Workspaces, Automations) are one-time actions
     and live on Settings ▸ Import & migration (#5195). The view's "…" ends with the one
     **Import or export…** (`withImportExportEntry`, `Sidebar/ImportExportMenuEntry.tsx`), which
     opens that page at the list's own section; never a toolbar button, never in **New ▾**, which
     holds only new things (#8178). No row menu has an export of its own: a list moves to a file
     only from that page, whose buttons read `Export <things>…` ("Export connections…",
     "Export automations…", "Export workspaces…", #8201).
   - **Recent's first action** is **Quick connect…** (⚡), its counterpart of New. It opens the
     quick-connect field in the toolbar strip itself (`leading`), beside the "…"; Escape on the
     empty field or leaving it empty gives the strip its action back (#8179).
3. Search: `SidebarSearch` (`app/src/components/ui/`), the one wrapper around `SearchInput`. The
   placeholder reads `Search <things>`, the clear button "Clear search", and the match count
   ("3 matches") sits beside it while something is searched. The search is shown whenever the
   list has items. It is the only text field under the toolbar in every view: Recent's quick
   connect lives in the toolbar (#8179). Every view says why a row matched the same way (#8570):
   the matched part of its name is highlighted, and a row matched on another of its texts (a
   host, a description, a tag, a serial port path, a tool's other name) shows that text muted
   under its name with its match marked. The helpers are shared: `utils/searchHighlight.ts`
   (`searchHit`, `findMatchRange`, `searchCountLabel`), `MatchText` (`app/src/components/ui/`)
   for marked text, and `TreeMatchLabel` for a row's name and line; `useListFilter` returns a
   list's count and hits, and `TreeListRow` takes a row's `searchHit`. A "Show only" chip in
   Services still says how many of each group it left ("1 of 2 shown"). Its keys are the same in
   every view too (#8576): Enter opens the top hit (each view passes `onActivateTopHit`, the same
   action as Enter on that row), ArrowDown moves to the first result (a tree row, or a plain row
   marked `data-sidebar-result`), Escape clears and then leaves the field, and Cmd/Ctrl+F anywhere
   in the sidebar focuses it (bound by `Sidebar`, so a terminal keeps its find key). Where a view
   is short of height, the search folds to a search icon button (`foldable`, #9061): a click opens
   the field and moves the focus into it, Escape or leaving it empty folds it back (the focus goes
   to the icon), and a query keeps it open. The component marks the row folded; the view turns the
   icon on in its CSS (`--sidebar-search-folded-field: none`,
   `--sidebar-search-folded-toggle: inline-flex`). The stacked transfer panes use it, the icon at
   the end of the path and action line; the File browser keeps the open field, as its narrow state
   is short of width, not height.
4. The content. Collapsible sections use the one section header (`SidebarSectionHeader`): one
   chevron, an optional hint and count, responsive actions, collapse wired with `aria-controls`, and
   the collapse state kept in one store for the app session (`sidebarSections.ts`). A Services
   group's header is a row of its tree, so the arrow keys reach it with the services. The
   Automations list, History and Schedules keep theirs there too; `automationSections.ts` only
   adds their rules on top (one of History and Schedules open at a time).
   Every section header folds: there is no flat header look. A view with one list and no sections
   (Recent, Workspaces, Plugins) shows no section header at all. A header's state suffix (e.g.
   "Schedules · Paused") is never cut while its actions still show labels: the labels fold into
   the header's "…" first. `sidebarHeaderGuard.test.ts` fails on a `SidebarSectionHeader` without `collapse`.
   - **Section-header actions follow the toolbar rules** (#8180): labelled, and the same words as
     the toolbars' (History's **Clear history…**, as Recent's). A destructive one goes in the
     header's one "…" (`menuEntries`, `danger`), never inline at the right edge: History's "…"
     holds **Clear history…** (**Clear runs…** while filtered), shown only while the section is
     open. The one icon-only control is the section's **New** plus. A list that updates itself
     has no Refresh (Network tools' Monitors). `sidebarHeaderGuard.test.ts` and
     `tests/visual/sectionHeaderActions.spec.ts` fail on a destructive or icon-only inline header
     action. Schedules' **Pause all** (**Resume** while paused) is labelled while it fits and
     moves into the header's "…" when it does not (#8192).

### Rows

- **Tree content** (folders, nesting) uses `TreeRow` (`app/src/components/Sidebar/TreeRow.tsx`).
- **Sidebar lists** (Automations, Schedules, Services with its offline-agent line, HTTP monitors,
  Workspaces, Recent sessions, Plugins) and the Remote agents headers in Connections use `TreeListRow`
  (`app/src/components/Sidebar/TreeListRow.tsx`, #8114, #8147): the Connections tree row with an
  icon, a one-line name, at most one mark (`TreeRowMark`) after the name, one hover action and
  the "…". A row may show a second hover action only where Connections shows its star, in that
  slot (`secondAction`, `TREE_ROW_SECOND_ACTION_CLASS`): a running service's Copy address
  (#8416), left of its Stop. A status is that mark, never a dot before the icon; a row that connects reveals the
  Connections ▷ as its hover action. `tests/visual/sharedRowAudit.ts` (`busyRestRows`) checks
  every one of them at rest. There is no second row implementation. A mark that shows a word
  ("Off", "Offline") takes its word and its tooltip from one `wordMark()` call
  (`Sidebar/wordMark.ts`), so the tooltip and accessible name start with the word; counts, filter
  lines and the status bar name that state by the same word. Rows under an offline agent's line
  show no "Offline" of their own: the line says it once. In a narrow row (under 240px) a word
  mark yields its room while the row's actions show, so the name keeps the room it had at rest;
  wider, the mark steps left of the actions.
  A failure, a warning and a held-back row each have one mark and one glyph in every list, from
  the same file (#8206): `failureMark()` (red crossed octagon), `warningMark()` (amber triangle)
  and `blockedMark()` (amber "no" sign). No glyph says two states by its colour alone.
  A word mark may draw one glyph before its word (#8333): a monitor stopped after a failed check
  shows the red failure octagon with "Stopped", one that is down and still checks the octagon alone.
  A long-running job's row marks its state by one rule wherever it is listed (#9039):
  `runStateMark()` (`Sidebar/runStateMark.ts`) draws it for service, tunnel and file server rows
  and for HTTP monitor rows, which map their states onto it (`monitorRunState()`):

  | State                      | Service row                      | Monitor row                                | Mark                                      |
  | -------------------------- | -------------------------------- | ------------------------------------------ | ----------------------------------------- |
  | Works now                  | Running                          | Up                                         | green dot                                 |
  | Stopped by the user        | Stopped                          | Stopped                                    | none                                      |
  | On its way                 | Starting, Reconnecting, Stopping | Checking (first check), Starting, Stopping | spinner with its own word                 |
  | Failed                     | Error                            | Down, Not started                          | `failureMark()`                           |
  | Runs, but something is off | failing (#8499)                  | Overdue                                    | `warningMark()` and a warning reason line |
  | Its agent is gone          | Offline                          | Offline                                    | "Offline"                                 |

  A monitor also has two states a service has no twin for, which keep their own word: "Paused",
  and "Stopped" beside the failure octagon once it stopped after a failed check. A routine check
  of a monitor that is up does not change its mark.
  A service row says each state at rest (#8414): the spinner with "Starting", "Reconnecting" or
  "Stopping", "Pending" for a stop that waits for its agent, "Auto" for a stopped one that starts
  by itself, and `warningMark()` for a running one that does not work (its target refuses, or its
  chained pair does not work on this computer). The green dot is only ever plain "Running"; the
  service's tab follows with the warning triangle (`degraded`).
  A folder shared for now, which is removed when termiHub closes, shows "Temporary" at rest
  (#8791): beside its green dot while it runs, alone while it is stopped. Its other states keep
  their own mark, and every tooltip says once that it is removed when termiHub closes.
  That running-but-failing service is one model state, `health: "failing"` (#8499), and every
  surface reads it: its Activity draws the warning triangle and "Failing" in the dot's place, Open
  connections an amber "Failing" chip with the triangle, sorted after the errors and before the
  healthy rows, and the group line, the counts above the list and the status bar say "1 failing"
  instead of counting it as running. Its row keeps Copy address and Stop as its hover actions
  (it runs) and lists its fix first in the menu; its Activity and Open connections make that fix
  the button and Stop the quiet one (`serviceLeadStep()`).
  A failed service row's hover action and Space are the step that clears its reason ("Edit
  connection", "Review key", "Use 8081", `serviceRunControl()`, #8415); Retry is the hover action
  only when nothing else helps, and otherwise waits in the menu. Remedies in the menu carry an icon
  and name what they change ("Change the port", "Edit what to reach"), never a bare "Edit".

- **A failed row says why under it, at rest** (#6160, #8333, #8787, #9037, #9039, #9055): one line with the reason and
  its next steps ("Connection refused: … · Edit… · Start"), drawn by `RowReasonLine`
  (`app/src/components/Sidebar/RowReasonLine.tsx`). A failed agent connect, a monitor that is
  down, stopped after a failed check or not started, and a failed or unlinked tunnel or file
  server (also in the connection editor's SSH tunnels section), and a blocked, failed or crashed
  plugin (#9055: the switch or trust step that frees it, Retry, or Show details; a plugin the user
  switched off says none), a blocked or failed automation (#9304), and a schedule that is blocked,
  whose last run failed or did not (fully) run (#9551: Choose a connection or Edit for a blocked
  one, Edit · History for a failure, History for a run that did not happen, in the automation
  row's words) use it; nothing else under a list row. A service line leads with the step that fixes it, then its other next steps, and offers
  Retry only when no step fixes it. A running service that fails (#9037), counted as failing, says
  it too: its warning mark, and the line in the warning tone, led by the step that makes it work
  ("Edit what to reach"), never Retry, since it runs. An overdue monitor says it the same way
  (#9039): its warning mark, and "No check since 14:20." in the warning tone.
  Under a row of a roving tree the line is for the eye and the pointer only (#9338): a
  `role="tree"` owns only tree items, so `RowReasonLine`'s `inTree` hides the line from assistive
  tech and takes its step buttons out of the Tab order. The row says the reason in its
  description (`TreeListRow`'s `reason`, where its tooltip lines do not already say it), and its
  menu lists every step (`RowReasonMenuItems` for the steps no other item takes).
- **Launcher rows** that open a tool and hold no menu (Network tools' quick actions, "View open
  ports" the last of them) take the same tree row: its row class, `tree` density and `treeRowPaddingLeft(0)`, so
  they share one icon edge with the monitor rows below them (#8145). "New…" is never a list row;
  it is the toolbar's first action.
- A tree row's tooltip is the shared styled `Tooltip` on its name, beside the row, never a native
  `title` (#8147): `TreeItemRow`'s `title` and `TreeListRow`'s `details` are its lines and its
  accessible description. Its mark's tooltip is the same styled one.
- **One recipe for a list row's tooltip** (#8199), as there is one row. Every list builds its
  lines with `rowTooltip()` (`app/src/utils/rowTooltip.ts`); the lines are the row's
  `aria-description`, the same text:
  1. The name (the tooltip's first line, whole even when the row cuts it).
  2. The state word with its reason, once: what the row's mark says (`wordMark().text`). A row
     with no mark says no state ("Running" beside the green mark is the mark's own word; a stopped
     service shows none unless it starts by itself).
  3. At most four fact lines, none repeating another line, the name, the state or an address:
     what it is for, its type with its address and who reaches it, where it runs when that is not
     this computer, its own one or two facts.

  How a type works, how it starts, explanations and live stats (traffic, connection counts) belong
  on the row's page, editor or Activity view, never in the hover. `rowTooltipGuard.test.ts` runs
  `rowTooltipProblems()` on each list's real tooltip builder and fails on a fifth fact, a repeated
  line or fact, or the state word said twice.

- Every row draws its states from one shared row-state stylesheet (#7905),
  `app/src/components/ui/row.css`, through `rowClassName()`; a list never adds its own rules:

| State      | Look                                                                                   |
| ---------- | -------------------------------------------------------------------------------------- |
| Hover      | `--bg-hover`, a full-width band, the same text tokens in trees and flat lists          |
| Selected   | `--selected-row-bg` + `--selected-row-shadow`; hovered, `--selected-row-hover-bg`      |
| Active     | A marker (icon plus label) on top of the other states, never a second selection style  |
| Focus      | The one focus ring (`--focus-border` at `--focus-ring-width`), drawn inside the row    |
| Just saved | A `--bg-just-saved` wash, no bar, held 2 s then faded over 1 s; over the selection too |

- "Active" means the item is in use, such as the open workspace or a connected session. Selected
  means the keyboard or mouse picked the row. A row can be both.
- One row height per density (#7916). `rowClassName({ density })` gives a row its height and
  top and bottom padding from the row density tokens, drawn by `ui/row.css`; no list sets its
  own (`styles/rowDensity.test.ts`):

  | Density    | Rows                                                                    | Tokens                                                                                                         |
  | ---------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
  | `tree`     | Connections tree and every sidebar list on `TreeListRow` (#8114, #8147) | `--row-height-tree` 22 px, `--row-padding-block-tree`; a described row grows by `--row-padding-block-two-line` |
  | `two-line` | Automations history runs                                                | `--row-height-list`, `--row-padding-block-two-line`, `--row-padding-inline-list`, so several runs fit (#6418)  |

  A history run is a two-line row (#8076): line 1 is the outcome icon and the automation's name;
  line 2 is how it started · the terminal · the time · the outcome word, on one line that never
  wraps. When the parts do not fit, the trigger is cut in its name and goes first, then the
  terminal is cut in its middle and goes (#8118), then the time; the outcome word stays. A run told
  apart from a twin only by its terminal (#7246) keeps the terminal last of all, cut so the part
  where the twins' names part stays (`pr-a…local-1` beside `pr-a…ssh-1`); its time and outcome
  word give way first, and the outcome icon then names the outcome. The whole line is in its
  tooltip. Its opened details keep each value's pieces whole: a piece moves down whole or is
  cut with the shared `TruncatedText`, never broken mid-word.

  File lists (the File browser and the Transfer panes) are the one dense list, with their own
  height for now (#7911), and they use the same row states.

- A settings row's buttons sit in one place on every Settings page (#8056): `SettingsField`'s
  `actions` slot, right of the label and hint, moving below them (still right-aligned) when the
  panel is too narrow. A row's own content (a path, a list) goes in its children, below the label.
  Never put a `Button` straight into a `SettingsField` or build a button strip by hand;
  `settingsRowActions.guard.test.ts` enforces it. A settings list's add action sits beside the
  section title (`settings-panel__section-header`).
- A Settings page points to another Settings page through one component, `SettingsPageLink`
  (#8077): a `link` button in the link colour with a trailing chevron that opens the page via
  `openSettingsTab`. It is the link in a "… is set under X" line (`settings-panel__link-line`),
  the action of an Accessibility row for a setting that lives elsewhere, and the action of a row
  whose only job is to go to another page (Passwords and Import & migration ▸ Backup & restore).
  Never call `openSettingsTab` from a page's own button; `settingsPageLink.guard.test.ts`
  enforces it.
- Inline row actions use one reveal (#7915), drawn by `ui/row.css`: the row takes
  `rowClassName({ reveal: true })`, each action group `rowActionsClassName()`. The actions are
  hidden at rest and fade in while the row is hovered, holds keyboard focus or is selected. This
  holds for the tree's Connect, star and background-session actions,
  Services and tunnel rows, the file lists' "…" and an agent header's action and "…" (#8251). On the
  shared sidebar list row (#8114) the run control and an errored row's Retry reveal the same way;
  a starred row's star stays visible at rest
  (`rowActionsClassName({ pinned: true })`). The tree rows' and an agent row's icon actions are one size,
  `ROW_ACTION_BUTTON_SIZE` (`xs`, `--control-height-sm`), with no size rule of their own (#8050).
  The glyph in a row's action slot (Connect, Start, Attach, Run, Pause, Stop) is one size on
  every row, `ROW_ACTION_ICON_SIZE` (`ICON_SIZE.sm`), so it keeps its size when the pointer moves
  from a stopped row to a running one; `ui/rowActionIconSize.guard.test.ts` enforces it (#8177).
  An action group laid over the name paints `--ui-row-surface`, the row's own ground in its
  current state. A tree row's wrapper draws the hover and selected ground under the row button
  and the actions alike, so a list never repaints its action strip itself.
- "Just saved" marks the row an editor just saved (#7954), so the user sees which one changed.
  The row takes `rowClassName({ justSaved: true })` (the tree's `treeItemRowClassName` and
  `TreeListRow` take a `justSaved` flag), driven by `useJustSavedRow`, which unmarks it
  after `ROW_JUST_SAVED_MS`. It is a wash only, never a bar, so it never reads as a second
  selected row; under reduced motion it stays static until the list unmarks it.
- Status is a `StatusDot`.
- **In a tab panel** (Wake-on-LAN's saved devices, #9739) the shared rows keep their sidebar
  size: their list takes the `ui-panel-list` class (`ui/row.css`), which stops it at
  `--panel-list-max-width`, so a row's hover action and "…" stay near its name instead of at the
  tab's far edge. The list's first-use empty takes the same class. No panel sets a width of its
  own for its rows.

### Row menu and keys

One item list per row feeds both the right-click menu and the row's "…" button, so the two always
show the same items (#7908).

- Labels are the same in every list: "Edit…", "Rename", "Duplicate", "Delete…". Delete is `danger`
  and comes last, after a separator. Shortcut hints come from the one keymap.
- Keys work the same in every list:

| Key                      | Action                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Shift+F10, the Menu key  | Opens the row menu                                                                                                        |
| F2                       | Renames inline, wherever the item has a name                                                                              |
| Enter, or "Edit…"        | Opens the editor (launches, for a launch item; opens the checks page, in Monitors)                                        |
| Delete                   | Deletes, through the delete flow below                                                                                    |
| Space                    | Runs or stops: the row's hover action (Connect, Start / Stop, Run / Stop, Switch on / off, Pause / Resume), `ROW_RUN_KEY` |
| Arrow keys, Home and End | Move through the rows (roving focus)                                                                                      |

- **Monitors' Enter is an explicit exception**: in the Network tools sidebar's Monitors list,
  Enter (and a click) opens the monitor's checks page, its Open action, not the editor. Like a
  launch item, a monitor treats Open as its own action; "Edit…" stays in its menu.
- **Connect entries**: every row you connect to (a saved connection, a favorite, an agent's
  connection, a recent session) opens its menu with "Connect", then "Connect in new panel", from
  one component, `ConnectMenuItems` (`app/src/components/Sidebar/ConnectMenuItems.tsx`, #8201).
  On a multi-selection they name the count, "Connect 3" and "Connect 3 in new panel", and act on
  the whole selection like every other bulk entry; "in new panel" splits once and opens every tab
  in that one panel (#8464).
- **Order**: the item's own actions first (Open, Run, Connect, Launch), a separator, then "Edit…",
  "Rename", "Duplicate", the list's own management items, and "Delete…" last after its separator.
  In Recent, the automation history and a network tool's run history the last item is "Remove
  from history" (#9687); in Plugins it is
  "Uninstall…", which asks first because an uninstall cannot be undone (#7967). A plugin's name is
  its manifest's and a run has no name of its own, so neither offers F2. In the automation history
  Enter shows or hides a row's details; in a network tool's run history it opens the run.
- **Rename** is inline: F2 or "Rename" turns the name into an inline input, Enter commits, Escape
  cancels. One inline-rename hook serves folders, connections, automations, file rows, session
  tabs and tab-group chips. Where an item has an automatic name (a tab's connection name, "Group
  N"), clearing the field restores it. A menu that is not a `RowMenu` (a tab's, a chip's, the
  terminal's) wraps itself in `MenuAfterCloseContext` so its "Rename" opens the field only after
  the menu has closed.

It is implemented once: `RowMenu` (`app/src/components/ui/`) renders the right-click menu and the
"…" button from one item list, and `RowMenuItems` holds the shared "Edit…", "Rename",
"Duplicate", "Show in History" and "Delete…" items with their key hints. A list's keys come from
`useFlatRovingNav` with its `onRename` and `onDelete` row actions; `useInlineRename` with
`InlineRenameInput` renames in place. A guard test (`app/src/test/rowMenuGuard.test.ts`) fails when a
list's row builds a menu of its own.

The connection tree, the agent trees and Favorites use the same pieces (#7966): `TreeRowMenu`
(`app/src/components/Sidebar/`) is `RowMenu` with the tree's "…" button, which lies over the row's
end with Connect and the star and stays out of the Tab order (Shift+F10 opens the same menu). Every
tree row renders its inline actions from one list, `TreeRowActions`, in one order: the star, the
row's action (Connect, Run, a background session's Start or Attach, #8148), then the "…" (#8115).
Hover, keyboard focus and selection only reveal them; no state moves or drops one. In a narrow row
(239 px or less) the "…" steps back while the row's action shows, as the star does, so the name
keeps a readable start and its whole tail (#8026). That is the one rule that hides the "…". A connection or folder row has the "…"; F2 and "Rename" rename a connection in place
(`TreeItemRenameRow`, the inline field at the row's indent) and "Edit…" opens its editor. An
agent's own header row is a `TreeListRow` (#8251): the chevron, the server icon, the name on one
line and one mark after it (a spinner while it connects, reconnects or installs, the failure mark
for a failed connect or an agent that needs an update before it works ("Update required", red as
its version badge), "Offline", the warning mark for an unverified install, the amber update dot
(`updateMark()`, a plugin row's update) for an update offered or waiting, else the running green.
Its one action (Abort, Stop reconnecting, Reconnect, Connect, Set up agent…, or "+" once
connected) and its "…" show on hover like every row's; right-click, "…" and Shift+F10 show one
agent menu. F2 and its Rename rename the agent in place, as on every row, and Edit… shows no key
(#8468). The row's action and the menu's item for the same
deed share one name and glyph from one table, `AGENT_ROW_ACTIONS` (#8257): a failed agent's row and
menu both say "Reconnect" with the refresh glyph, and the menu lists the row's action first. A
connected agent's menu leads with the fix for its mark, then a separator: Update agent… when it needs
an update, Replace with verified agent… for an unverified install (#8468). Its description, address and version are its tooltip.

A terminal tab follows the same rule (#7928): its tab menu and the menu inside the terminal render
one item list, `terminalTabMenuItems` (`app/src/components/Terminal/`), with one wording, key hint
and test id per item. The in-terminal menu adds its selection and split items above the list and
leaves out what only a tab strip can do. An ended, dropped or failed session offers the
session-end strip's action ("Reconnect", "Restart" or "Start new shell") first among the tab's items in both menus.
Both menus must fit the minimum window (800x600) whole, with a path's link rows: related actions
share one submenu row (`MenuSub`), **Text size ▸** (bigger, smaller, reset; the row shows the tab's
own size while it differs, and Reset stays in place, off with a reason, while it does not) and **Output ▸**
(Copy all, Save to file…, Open in editor) (#8978).

### On/off menu entries

Every on/off entry in every menu is one row (#8044): `MenuCheckboxItem` (`app/src/components/ui/Menu.tsx`).
It draws its own check box before the icon, empty while off and ticked while on, and carries
`role="menuitemcheckbox"` and `aria-checked`. Callers pass the label and an optional icon, never a
tick of their own. A single choice among several (sort order, baud rate, line ending) is a radio row
with a tick (`MenuRadioItem` + `MenuItemIndicator`). A running action such as recording or
broadcast is a command whose words say what a click does ("Stop recording"), not a ticked row. In a
menu that mixes on/off rows and commands, the command rows take the empty check-box column
(`MenuCheckSlot`) so the labels line up. Menu group labels are in sentence case. A guard test
(`app/src/components/ui/menuCheckRow.guard.test.ts`) fails when a menu draws its own on/off mark.

### Delete

Every saved item deletes through one flow (#7909): the shared delete confirmation (a
[ConfirmDialog](#confirmdialog) with "Don't ask again"), then an Undo toast that restores the item.
The message names the item in curly quotes, says what goes with it, and whether it can be undone.
This covers connections, agent connections, folders, automations, schedules, workspaces, tunnels,
file servers, monitors and saved Wake-on-LAN devices (#9686).

Exceptions:

- **Remote file deletes** (File browser, Transfer) confirm only. They cannot be undone, and the
  dialog says so.
- **Removing a history entry** ("Remove from history" in Recent, the automation history and a
  network tool's run history) needs no confirmation; it offers Undo.

It is implemented once: `useUndoableDelete` (`app/src/hooks/`) renders the one `ConfirmDeleteDialog`
(`app/src/components/ui/`) and shows the Undo toast, and the wording comes from the `delete.*`
messages of the i18n catalog. A list passes what the message adds (what goes with the item) and
whether the delete must always ask: a bulk delete, an item others use, or one that stops something
running always asks, without "Don't ask again". A guard test fails when a list renders a delete
confirmation of its own.

### Order and folders

- **Every drag context is set up once** (#8589): each `DndContext` spreads `useDndSetup`
  (`app/src/components/ui/dndSetup.ts`), which gives its sensors and what a screen reader
  hears. A draggable's description names the real keyboard route: the item's menu (Shift+F10)
  for rows, tabs and chips, F5 in the transfer view, the arrow keys on an automation step.
  dnd-kit's "press the space bar to pick up" text appears only where the keyboard sensor is
  registered (the Settings quick-access list). A pointer-only draggable keeps its own role
  (`pointerDragAttributes` in `ui/dragAttributes.ts` drops dnd-kit's role description), and
  the drag announcements say the item's name, never its id. A guard test (`dndSetup.guard.test.ts`) rejects a bare
  `DndContext`.

- **A list the user curates keeps the user's order** and reorders by drag and by the keyboard move
  shortcuts, with the same drop indicators and the same screen-reader announcement everywhere
  (#7906). This covers connections, automations, workspaces, schedules, network monitors,
  favorites (#7977) and the services of each Services group (#9278). New items append at the end, and search keeps the user's order. An agent's
  saved connections are listed by name: the agent keeps no order for them yet (#8034).
- **Reorder is implemented once.** `useListReorder` (`app/src/hooks/`) holds the moves, the
  keys (Ctrl/Cmd+Shift+ArrowUp/Down), the announcement ("Moved … to position 2 of 5") and
  `useReorderRow`, which makes a row draggable and a drop target; `ReorderList`
  (`app/src/components/ui/`) is a flat list's drag context (`useReorderDnd`); a row dragged by a
  grip rather than by its whole body (an automation step, a layout designer tab, a shell
  integration entry) draws it with `DragHandle` (`ui/`, #9961): the grip glyph, grab cursor,
  focus ring, the row's drag attributes and the move keys, and no component styles a grip of its
  own; `MoveMenuItems` gives the row menu
  **Move up** / **Move down**; `ui/row.css` draws the one look (`.ui-row--reorder-over`, a solid
  accent line at the top of the row the dragged one lands on, `.ui-row--dragging`, and the
  drag preview `.ui-drag-preview`). Moving into a folder has one look too (#7993), for a
  connection or folder dropped on a tree folder and files dropped on a file-list folder row or a
  breadcrumb: `dropTargetClassName()` gives `.ui-row--drop-over` (a dashed accent outline) or
  `.ui-row--drop-refused` (a dashed error outline and the no-drop cursor), and a whole list or
  pane that takes the drop (the connection tree's root, a Transfer pane) shows
  `.ui-row-list--drop-over`. A file drag's preview is one chip for the File browser and the
  Transfer panes (`FileDragChip`, `app/src/components/FileList/`): it names the target ("Move
  “a” into “b”"), reads dimmed (`.ui-drag-preview--idle`) over nothing, shows the copy modifier
  (`.ui-drag-preview__hint`) and over a refused target says why. A flat
  list wires them with `useListMoves` and `useFlatRovingNav`'s `onMove`; its store action goes
  through `reorderAndPersist`, and the backend stores the order with `reorder_by_ids`
  (`termihub_core::util::reorder`). Connections, folders, remote agents, automations, workspaces,
  schedules, network monitors, saved Wake-on-LAN devices (#9686), favorites and services use
  them; a guard test fails when a list reorders
  another way.
- **A move into a folder keeps focus in the list**, by drag or by the row menu's Move to folder
  (#7991, #10020): on the moved row when it still shows, else on the folder it went into, else
  on the list's roving row, never on the activity bar. One implementation serves both:
  `useDropFocus` (`app/src/hooks/`) watches the move, the drag context's `DropFocusBridge`
  wraps the rows, and `MoveToFolderSubmenu` calls its `onMenuMove` with the row the menu
  belongs to (`useRowMenuOpener`). A move never opens the target folder.
- **Folders exist where the collection grows**: connections, agent connections, automations
  (#7907), each Services group, SSH tunnels and file servers (#9278), and workspaces (#9419).
  They share one folder tree and behave identically: create, inline rename, collapse (the
  state persists), nest and move by drag, collapse all, expand all, sort by name, the empty-folder
  hint and tree keyboard navigation. Search shows matches with their folder path.
- **Multi-select is implemented once** (#6838, #9685, #9698). Connections, agent connections,
  automations, workspaces, services and monitors multi-select, and so do the file lists. The keys
  and clicks are the same everywhere:
  - Ctrl/Cmd+click toggles a row, and Shift+click selects the range.
  - Shift+ArrowUp/Down extends the selection, and Ctrl/Cmd+Space toggles the focused row.
  - Ctrl/Cmd+A selects every visible row, and Escape clears the selection.
  - Plain arrow keys, Home, End and type-ahead only move focus and never select, whether no row,
    one or many are selected (#10021). Focus on a folder keeps the selection. The focused row
    shows its focus ring.
  - A click on the list's empty space (or a folder line) clears the selection.
  - After a delete, focus moves to the next row, else the previous one, else the list; after
    Undo it returns to the restored row.

  A folder never joins a selection. While one is held, `SelectionCountLine` shows "N selected ·
  Clear". The line sits above the rows in every list (#10047): under the section or group header
  in the sidebars, and under the column header (Name / Modified / Size) in the File browser and
  both Transfer panes. Clear is a Tab stop, and pressing it puts focus back on the list's roving row, the row
  the user was last on (#10019): `SelectionCountLine` finds the list before the line goes
  (`rovingRowScopeOf`) and focuses its row (`focusRovingRowIn`, both in
  `services/focusRecovery.ts`), so focus never falls to the activity bar. The one exception is a
  line drawn inside a `role="tree"` (Services and Remote agents, `inTree`): the tree owns only
  its tree items, so there Clear is pointer-only and Escape on a row clears the selection. The
  row menu of a selected row acts on the whole selection: "Move N to folder", which clears the
  selection once it has moved, and "Delete N …", which asks once, always, and offers one Undo
  for all of them. Move up and Move
  down are left out, and so is anything else that acts on one item. `useTreeSelection` holds the
  selection, and its `handleAreaClick` is the `role="tree"` element's `onClick`. The selection
  keys come from one helper, `handleSelectionKey`, which `useFlatRovingNav` and the Connections
  tree both call. A flat foldered list wires the selection with `useListSelection` and
  `useFlatRovingNav`'s `select`, and draws its bulk menu with `BulkRowMenuItems`. Every list
  hands `useUndoableDelete`'s `request` a `captureDeleteFocus` (`utils/deleteFocus.ts`), the one
  focus path after a delete and its Undo. `multiSelectContract.test.tsx` runs one suite over
  Connections, Automations, Workspaces and Services (#9723), and its arrow-key rule over those
  and Monitors too (#10021).

  Services selects within one group: a tunnel and a file server never share a selection, a row
  of the other group starts a new one, and Ctrl/Cmd+A selects the selection's group
  (`useListSelection`'s `groupOf`). A chained hop and an offline agent's services do not join.
  Its bulk delete names which services run and are stopped; the stores delete them in turn
  (`deleteTunnels`, `deleteEmbeddedServers`), and the one Undo brings them all back and starts
  again what ran.

- **The folder tree is implemented once.** `utils/folderTree.ts` flattens and filters folders and
  items (`flattenFolderTree`, `filterFolderTree`, `withoutHiddenFolders` while a delete waits for
  Undo); `TreeFolderRow` draws the folder row; `useFolderRowDnd` makes it a drop target and drags
  it; `FolderRowMenuItems` is its menu (New … here, New subfolder, Rename, Sort by name, Move
  to folder, Delete folder). Every list's New … makes the new item inside the folder (#9823): one
  item (New connection, New automation, Save current layout here), or a submenu where the list
  makes several kinds (a Services folder's New tunnel ▸ / New file server ▸); `InlineFolderInput` and `useFolderRename` create and rename; `handleFolderTreeKey`
  gives ArrowLeft/ArrowRight; `MoveToFolderSubmenu`, `FolderTreeMenu` (Collapse all, Expand all,
  Sort by name), `EmptyFolderHint` and `folderDeleteDetails` (the confirm text) complete it. A
  folder delete goes through `useUndoableDelete`, and its contents move to the parent. A guard
  test fails when a foldered list builds its own. An agent's folders use it too (#7986); the agent
  keeps its folders and connections in name order, so they offer no Move up, Move down or Sort by
  name, a deleted agent folder's contents move to the agent's top level, and Collapse all and
  Expand all sit in the agent's "…" menu (`FolderTreeMenuItems`). Every list's store goes
  through one store half, `store/folderListActions.ts` (create, rename, open and close, move,
  sort, move items in, delete), over its own backend calls; the backend side is
  `termihub_core::util::list_folders` for automations, tunnels, file servers and workspaces. A
  list's own drop space (drop there to go to the top level) is `FolderTreeRoot`. A closed folder
  holding the active item shows `TreeFolderRow`'s `containsActiveLabel` cue (connections,
  workspaces) and keeps its stored state.
- Schedules and monitors have no folders.
- **Services keeps the user's order and folders inside each group** (#9278). A service moves and
  goes into folders only within its own group (SSH tunnels or File servers); a chained hop goes
  with its parent. An offline agent's line stays after the group's own services and folders, and
  its services stay under it. Nothing in Services sorts by state: the count chips above the list
  and their "Show only" filter bring problems to the front. A file from before the user's order
  shows by name until the first move.
- **File lists** (the File browser and the Transfer panes) are one implementation (#7911),
  `app/src/components/FileList/`: `useFileList` (roving keys, selection, type-ahead, F2 inline
  rename), `FileListRow` (the 28px row with the shared row look, the "…" actions menu and drag
  and drop), `FileRenameSlot`, `FileListEmpty` and `SelectionCountLine`. A surface supplies its
  row cells, its menu items, its drop rule (`FileDragSourceProvider`'s judge) and its own keys
  (`onKey`); bookmarks and the two panes are configuration.

### Search wording

Every search in the app says the same three things the same way (#8578), sidebar or not: Settings,
pickers, menus, the Log Viewer, the access log, the command palette and the terminal find bar.

| Part                  | Wording                                                                          | Where it comes from                                                  |
| --------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Placeholder and label | `Search <things>` ("Search log entries"), no ellipsis, never "Find…" or "Filter" | `searchPlaceholder(things)`                                          |
| No results            | `No <things> match “<query>”.`                                                   | `noResultsLabel(things, query)`; `SidebarNoResults` in sidebar lists |
| Count                 | "No matches", "1 match", "6 matches"                                             | `matchCountLabel(count)`, `searchCountLabel(query, count)`           |
| A find bar's place    | "2 of 7", the way the editor's find says it; "No matches" at zero                | `matchPositionLabel(index, count)`                                   |

`<things>` is plural and lowercase, the same word in the placeholder and the no-results line. The
helpers live in `app/src/utils/searchHighlight.ts` with their catalog keys (`sidebar.search.*`,
`sidebar.noResults*`, `search.count*`, `search.position`); `SidebarSearch` and `SidebarNoResults`
use them. A count that is not a search's (the Log Viewer's level chips alone: "6 of 34 entries")
keeps its own words. `app/src/test/searchWordingGuard.test.ts` rejects a placeholder or no-results
line written by hand outside these pieces.

**Escape** works the same in every search field, because `SearchInput` owns it (#9684): with a
query, Escape clears the query, the focus stays in the field, and a dialog, popover or menu around
it stays open. On an empty field Escape does nothing special, so the dialog or menu closes, a
sidebar search folds or leaves the field, as before. A caller's `onKeyDown` runs first and can take
the key with `preventDefault()`; an IME composition keeps its Escape. A window capture listener
(`app/src/components/ui/searchEscape.ts`) marks the clearing Escape before Radix layers see it in
the document's capture phase. No view clears its query on Escape itself;
`app/src/components/ui/searchEscape.guard.test.ts` rejects such a copy.

### Empty and no results

- **First use** (the list has no items yet): `SidebarEmptyState`, see
  [Empty sidebar areas](copy-style.md#empty-sidebar-areas).
  A list in Settings or the connection editor uses `ListEmptyState` instead, see
  [Empty lists in Settings and editors](copy-style.md#empty-lists-in-settings-and-editors).
- **No results** (the search hides every item): the view passes `nothingMatches` to its
  `SidebarSearch`, which renders the one `SidebarNoResults` (`app/src/components/ui/`) right under
  the field, the same place in every view. It reads `No <things> match “<query>”.` with a
  **Clear search** button and no other line (a view may put its own actions before Clear search
  through `SidebarSearch`'s `noResultsActions`: Connections offers "Connect to <host>" and
  "Save as new connection…" when the query reads as a host, #8467); the quoted query stays on one line, whole or cut in
  its middle by the shared middle cut. The match count beside the field is empty at zero (the
  block says it). A section the search filters to zero hides (Connections' Saved and Remote
  agents, All automations, Monitors, Services' groups); a section it does not search (Quick
  actions, Schedules, History) stays. `sidebarHeaderGuard.test.ts` and
  `tests/visual/sidebarNoResults.spec.ts` check it.
- The **Log Viewer** search uses the same pieces (#8574): `MatchText` with `findMatchRange` marks
  each entry's match, and a search that hides every entry shows the same `SidebarNoResults`
  (`No log entries match “<query>”.` with Clear search). "Show all levels" sits before Clear
  search while the level chips also narrow the list; with no search, the level chips alone
  hiding everything show "N entries hidden by the current filters" with Show all levels.
- The **command palette** and the **Settings search** share one no-results state,
  `SearchNoMatch` (`app/src/components/ui/`, #10101): the title, the hint, the ways on, then a
  quiet **Clear search** link last. Each way on must lead to a screen that lists something for
  the search: Settings offers the palette only when the palette's own search would list a row
  (`usePaletteSearchFinds`), and the palette offers Settings only when Settings would
  (`useSettingsSearchFinds`); a host gets the shared Connect / Save as new buttons.
- **Announcing** (#8591): an `EmptyState` is silent by default. Only a state the user caused
  opts in with `announce` (a search or filter with no matches, a failed load; `announce="alert"`
  for a failure that blocks the task). The announcement is the title and description only,
  never the buttons. Persistent empties (first use, the empty window and split panel, settings
  lists with nothing configured) stay silent. `emptyStateLive.guard.test.tsx` checks it.
