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

## Tokens

All tokens are CSS custom properties on `:root`. Color tokens are theme tokens: the theme engine
(`app/src/themes/engine.ts`, `COLOR_TO_CSS_VAR`) writes them at runtime for the active theme. The other
tokens are static.

| Group           | Tokens                                                                                                                                                                                                |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Surfaces        | `--bg-primary`, `--bg-secondary`, `--bg-tertiary`, `--bg-hover`, `--bg-active`, `--bg-input`, `--bg-dropdown`, `--bg-selected`, `--bg-selected-hover`, `--bg-warning`, `--bg-banner-*`                |
| Selected rows   | `--selected-row-bg`, `--selected-row-hover-bg`, `--selected-row-shadow` (the leading bar and outline), `--selected-row-indicator`, `--selected-row-outline` and the `--selected-row-secondary-*` pair |
| Text            | `--text-primary`, `--text-secondary`, `--text-muted`, `--text-disabled` (disabled states only), `--text-accent`, `--text-link`, `--text-on-accent`, `--text-*-on-selection`                           |
| Borders, focus  | `--border-primary`, `--border-secondary`, `--border-input`, `--focus-border`, `--focus-ring-width`, `--focus-ring-offset`, `--shadow-focus`, `--shadow-focus-error`                                   |
| Status          | `--color-success`, `--color-warning`, `--color-error`, `--color-info`, `--color-notice`, `--state-connected`, `--state-connecting`, `--state-disconnected`                                            |
| Accents         | `--accent-color`, `--accent-hover`, `--broadcast-accent`, `--macro-accent`                                                                                                                            |
| Chrome          | `--activity-bar-*`, `--sidebar-*`, `--tab-*`, `--terminal-*`, `--scrollbar-*`, `--resize-handle-*`                                                                                                    |
| Spacing         | `--spacing-xxs` 2 · `xs` 4 · `xs-sm` 6 · `sm` 8 · `sm-md` 10 · `md` 12 · `lg` 16 · `xl` 24 · `2xl` 32 px                                                                                              |
| Type            | `--font-size-2xs` 10 (count badges only) · `xs` 11 · `sm` 12 · `md` 13 · `lg` 14 · `xl` 16 · `2xl` 20 · `3xl` 22 px; `--font-family`, `--font-mono`                                                   |
| Weight, spacing | `--font-weight-normal`/`medium`/`semibold`/`bold`; `--letter-spacing-ui`/`label`/`heading`                                                                                                            |
| Radius          | `--radius-xs` 2 · `sm` 4 · `md` 6 · `lg` 10 · `xl` 14 px; `--radius-full` (pills); `--radius-circle` (dots)                                                                                           |
| Icons           | `--icon-xs` 12 · `sm` 14 · `md` 16 · `lg` 20 · `xl` 24 · `hero` 32 px; in TSX the same scale is `ICON_SIZE` in `ui/iconSize.ts`                                                                       |
| Controls        | `--control-height-sm` 24 · `md` 28 · `lg` 32 px                                                                                                                                                       |
| Elevation       | `--shadow-sm`, `--shadow-md`, `--shadow-dropdown`, `--shadow-overlay`; `--overlay-bg` + `--overlay-blur` (modal scrim); `--overlay-content-bg` + `--overlay-blur-sm` (content overlays)               |
| Motion          | `--transition-fast` 130 ms, `--transition-normal` 220 ms, `--transition-slow` 380 ms                                                                                                                  |

**Z-index** uses one strictly increasing scale; never write a raw `z-index` or a numeric inline
`zIndex`:

- In-view layers, for stacking inside one component only: `--z-base` < `--z-raised` <
  `--z-elevated` < `--z-layer` < `--z-float` < `--z-float-top`.
- App-level surfaces: `--z-dropdown` < `--z-sticky` < `--z-overlay` < `--z-banner` < `--z-scrim` <
  `--z-modal` < `--z-popover` < `--z-toast` < `--z-tooltip` < `--z-max`.

Modals sit above banners. Every portaled menu, select and popover uses the popover tier, so it opens
in front of a modal.

The high-contrast themes set `data-contrast="high"` on the root, and `app/src/styles/high-contrast.css`
adds shape cues (thicker focus ring, outlined rows, borders on every button) so no state is told by
color alone.

## Primitives

| Primitive                                                             | Use it for                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Button`                                                              | Every button. Variants `primary` (default), `secondary`, `ghost`, `link`, `danger`, `danger-filled`; sizes `md` 32, `sm` 28, `xs` 24 px                                                                                                    |
| `Input`, `NumberInput`, `Textarea`, `SearchInput`                     | Text, numeric (`number \| ""`, a cleared field stays blank), multi-line and search fields                                                                                                                                                  |
| `ColorInput`                                                          | A color swatch picker                                                                                                                                                                                                                      |
| `Combobox`                                                            | An editable field with a list of suggestions                                                                                                                                                                                               |
| `Select` (+ `SelectItem`, `SelectGroup`, …)                           | Picking one value from a fixed list                                                                                                                                                                                                        |
| `Field`                                                               | Label + control + inline hint or error; `variant="settings"` for the settings layout                                                                                                                                                       |
| `Toggle`                                                              | A boolean that applies immediately                                                                                                                                                                                                         |
| `Checkbox`                                                            | A boolean that applies on confirm                                                                                                                                                                                                          |
| `RadioGroup`                                                          | One of a few visible choices; a `cards` variant for larger options                                                                                                                                                                         |
| `Menu` (`ContextMenu*`, `DropdownMenu*`, `MenuItem`, …)               | Every context and dropdown menu                                                                                                                                                                                                            |
| `Modal`, `UnsavedChangesDialog`                                       | Dialogs (`size` `md`, `lg`, `full`). A modal holding unsaved input sets `dirty`, so closing it asks first                                                                                                                                  |
| `ConfirmDialog`                                                       | Confirming an action, see [ConfirmDialog](#confirmdialog)                                                                                                                                                                                  |
| `TrustPrompt`, `FingerprintText`                                      | Trust-on-first-use decisions for host keys and certificates; fingerprints grouped for comparison                                                                                                                                           |
| `Tooltip`, `HelpTip`                                                  | Hover/focus hints; a "?" help tip beside a label                                                                                                                                                                                           |
| `ResponsiveToolbar`                                                   | A toolbar that folds its secondary actions into one "…" menu when narrow                                                                                                                                                                   |
| `TruncatedText`, `CutName`, `TwoLineName`, `UrlCut`, `BreakableToken` | Long names cut in the middle, URLs, and paths that wrap only at `/ \ - _ . : @`                                                                                                                                                            |
| `EmptyState`, `SidebarEmptyState`                                     | Empty and loading states; the one first-use layout for sidebar areas                                                                                                                                                                       |
| `Spinner`, `Progress`                                                 | Indeterminate and determinate progress                                                                                                                                                                                                     |
| `TreeRow`, `SidebarListItem`, `rowClassName`                          | Sidebar and list rows: `TreeRow` for trees, `SidebarListItem` (`selected`, `active`) for flat lists. Both take hover, selected and focus from `ui/row.css`; a list never draws its own. "Active" is a marker, not a second selection style |
| `StatusDot`, `Chip`                                                   | A status dot (tone mapped to status tokens); a small icon + label pill                                                                                                                                                                     |
| `ContentOverlay`, `ConnectProgress`                                   | The centered overlay over a terminal or remote desktop; the shared connecting surface                                                                                                                                                      |
| `InlineStatus`                                                        | An action's result shown beside the button                                                                                                                                                                                                 |
| `LiveRegion`, `Announcer`                                             | Screen-reader announcements                                                                                                                                                                                                                |
| `ErrorBoundary`, `CrashFallback`                                      | Containing a render crash to one region, with Retry                                                                                                                                                                                        |
| `toast`, `ToastProvider`                                              | Toasts and the notification history, see below                                                                                                                                                                                             |

An async `onClick` on `Button` drives its lifecycle: pending (disabled, spinner, optional
`pendingLabel`), then a success flash (`successFlash`), or an error toast on rejection
(`errorToast`, on by default). Under reduced motion the spinner is still and the button reads
"Working…".

## Feedback and toasts

No mutating or async action resolves silently, but the changed screen is the feedback:

| Situation                                                  | Feedback                                                 |
| ---------------------------------------------------------- | -------------------------------------------------------- |
| Button-initiated change (Save, Delete, Apply)              | The async `Button` lifecycle; the changed row or control |
| Result with no other on-screen state (a connection test)   | `InlineStatus` beside the button                         |
| Success or info while a dialog is open                     | The dialog's own status line (`Modal`)                   |
| Field-level problem                                        | The `Field` error                                        |
| Blocking connect                                           | `ConnectProgress` over the session                       |
| Failure, background event, off-screen result or undo offer | A toast                                                  |

`toast` (`app/src/components/ui/Toast/`) wraps `sonner` with `success`, `info`, `error`, `failure`,
`loading`, `promise` and `dismiss`. Errors persist until dismissed; success and info dismiss on
their own; a loading toast resolves in place. Every `toast.success`, `toast.info` and
`toast.promise` call carries a `// toast-policy: <reason>` comment within three lines above it, with
one of `background`, `off-screen`, `undo`, `no-in-place-surface`, `dialog-status` or
`explains-outcome` (`toastPolicy.test.ts`).

Toasts that reach the stack are kept in the session's notification history
(`openNotificationHistory`, `useToastHistory`): errors always, success and info when shown. It is
in memory only and starts empty on every launch.

## Scrollbars

Scrollbars are styled once in `app/src/styles/global.css`: thin, with a thumb that is visible at rest
on every platform (`--scrollbar-thumb`) and brightens on hover (`--scrollbar-thumb-hover`).
Components never hide or restyle them. The one exception is `Terminal/Terminal.css`: the terminal
draws its own gutter scrollbar with the same tokens, because in horizontal-scroll mode a bar on the
widened `.xterm` element would drift. A strip that scrolls sideways under its own controls (the tab
bar) uses `.scrollbar-hidden` and is scrolled with the wheel, the keyboard and its "N more" list.

## Motion

Dialogs and toasts share one enter (fade and a small rise) and exit, timed with the
`--transition-*` tokens. All motion sits inside `@media (prefers-reduced-motion: reduce)` rules.
**Settings ▸ Accessibility ▸ Reduce motion** can override the OS: the build rewrites those media
blocks to also answer to `data-reduce-motion` on `<html>`, and `usePrefersReducedMotion()` reads the
same attribute. Essential spinners (`.motion-essential-spinner`, used by `Spinner`) stand still
under reduced motion, beside a text label that carries the progress.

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

| Prop                                  | Meaning                                                                                               |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `open`, `title`                       | Controlled; the caller closes it                                                                      |
| `message`                             | Plain body text, also the dialog's accessible description                                             |
| `children`                            | Body slot under the message, for a small form or extra controls                                       |
| `variant`                             | `default` (no icon), `warn` (warning triangle), `danger` (error triangle); `icon` overrides the glyph |
| `confirmLabel`, `cancelLabel`         | Default "Confirm" / "Cancel"; name the action ("Delete connection")                                   |
| `confirmVariant`                      | Confirm button variant, default `danger`                                                              |
| `confirmIcon`, `confirmDisabled`      | Icon inside the confirm button; disable it while the body form is invalid                             |
| `onConfirm`                           | A returned promise drives the button's pending, success and error states                              |
| `confirmErrorToast`                   | Default `true`; `false` when `onConfirm` reports its own failure                                      |
| `onCancel`, `onDismiss`               | Cancel button; Escape, scrim and close go to `onDismiss` when given, else `onCancel`                  |
| `confirmOnEnter`                      | Default `true`; `false` for a confirmation that needs a deliberate click                              |
| `dontAskAgain`                        | `{ checked, onChange, label? }`: a "Don't ask again" checkbox                                         |
| `alternateAction`, `secondaryActions` | Extra non-default choices between Cancel and confirm ("Keep both", "Skip"); Enter never runs them     |
| `size`, `testIdBase`                  | `md` or `lg`; test ids `<base>-cancel`, `<base>-confirm`, `<base>-dont-ask-again`                     |

Fixed behavior:

- Cancel gets focus on open, so a stray Enter never runs the action.
- Enter confirms from the confirm button or a single-line text field, never from Cancel, another
  action button, or a checkbox, radio, switch, select or multi-line field in the body.
- A `danger` dialog (by `variant` or `confirmVariant`) has the `alertdialog` role.
- Footer order: Cancel, secondary actions, alternate action, confirm.

**Don't ask again.** The checkbox applies on confirm, not when ticked: write the preference in
`onConfirm`. Before opening the dialog, the caller checks the stored preference and runs the action
directly if the user opted out. Every such preference can be turned back on under **Settings ▸
Safety prompts**.
