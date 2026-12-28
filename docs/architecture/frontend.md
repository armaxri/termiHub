# Frontend

The frontend is a React 18 + TypeScript app (`app/src/`) rendered in Tauri's WebView. It owns
presentation and UI-local state only: every piece of shared state (sessions, connections, layout,
settings, transfers, …) is a backend projection region it mirrors and mutates through intents (see
[Projection model](projection.md)).

## Structure

```mermaid
graph LR
    subgraph "app/src/"
        APP[App.tsx] --> AB[ActivityBar]
        APP --> SBAR[Sidebar views]
        APP --> SV[SplitView / panel tree]
        APP --> SB[StatusBar]
        SV --> TAB[Tabs]
        TAB --> TERM[Terminal<br/>xterm.js]
        TAB --> ED[FileEditor<br/>Monaco]
        TAB --> RD[RemoteDesktop]
        TAB --> SET[Settings]
        TAB --> OTHER[Editors: connection,<br/>tunnel, service, automation]
    end

    STORE[store/appStore.ts<br/>Zustand + slices]
    PC[services/transport/<br/>ProjectionClient]
    API[services/api.ts<br/>commands]
    EV[services/events.ts<br/>events]

    APP --> STORE
    STORE --> PC
    STORE --> API
    STORE --> EV
    PC <-->|projection_subscribe / intents| BE[(Rust backend)]
    API <-->|invoke| BE
    BE -->|Tauri events| EV
```

| Area                 | Location                                                                                                                                            | Responsibility                                                                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Activity bar**     | `app/src/components/ActivityBar/`                                                                                                                   | View switcher (`activityBarItems.ts`): Connections, File browser, Recent sessions, Workspaces, Automations, Services, Network tools, Plugins; settings wheel menu (incl. **Open Connections**) |
| **Open Connections** | `app/src/components/OpenConnections/`                                                                                                               | The one place to inspect and stop every open connection: local sessions, agent connections, sessions on agents, SSH tunnels, SFTP, monitoring. Per-row Kill/Stop and per-section "Stop all…"   |
| **Sidebar views**    | `app/src/components/Sidebar/`, `ServicesSidebar/`, `WorkspaceSidebar/`, `AutomationSidebar/`, `RecentSessionsSidebar/`, `NetworkTools/`, `Plugins/` | Connection tree with agent nodes and favourites, file browser, services (tunnels + file servers), workspaces, automations, recent sessions, network tools, plugins                             |
| **Split view**       | `app/src/components/SplitView/`                                                                                                                     | Renders the panel tree (`react-resizable-panels`) from the `layout@<clientId>` region; tab drag-and-drop via dnd-kit                                                                           |
| **Terminal**         | `app/src/components/Terminal/`                                                                                                                      | xterm.js instances, search, recording, broadcast input                                                                                                                                         |
| **File editor**      | `app/src/components/FileEditor/`                                                                                                                    | Monaco editor (Shiki highlighting) for local and remote files                                                                                                                                  |
| **Remote desktop**   | `app/src/components/RemoteDesktop/`                                                                                                                 | VNC/RDP canvas view (see [Remote desktop and X11](remote-desktop.md))                                                                                                                          |
| **Editors**          | `ConnectionEditor/`, `TunnelEditor/`, `ServiceEditor/`, `AutomationEditor/`, `WorkspaceEditor/`                                                     | Tab-hosted editors; connection settings forms are schema-driven via `DynamicForm/` (see [Core](core.md#schema-driven-connection-settings))                                                     |
| **Settings**         | `app/src/components/Settings/`                                                                                                                      | Grouped settings categories (`settingsRegistry.ts`), see [Settings navigation](#settings-navigation)                                                                                           |
| **Design system**    | `app/src/components/ui/`                                                                                                                            | Shared primitives, see [Design system](#design-system)                                                                                                                                         |
| **Store**            | `app/src/store/appStore.ts`, `app/src/store/slices/`                                                                                                | Zustand store: UI-local state, per-region mirror caches (`*Bridge.ts`, `useProjected*.ts`), and actions that route mutations to backend intents                                                |
| **Services**         | `app/src/services/api.ts`, `events.ts`, `transport/`                                                                                                | Typed Tauri command wrappers, event listeners, and the `ProjectionClient` (Tauri, WebSocket and in-memory transports)                                                                          |
| **Themes**           | `app/src/themes/`                                                                                                                                   | Theme engine and built-in themes, see [Theme system](#theme-system)                                                                                                                            |
| **Frontend plugins** | `app/src/plugins/`                                                                                                                                  | Experimental JavaScript plugin host, sandboxed (see [Plugins](plugins.md))                                                                                                                     |
| **Test bridge**      | `app/src/testbridge/`                                                                                                                               | WebSocket driver the Python system-test harness uses (test builds only, see [Test bridge](../testing/test-bridge.md))                                                                          |
| **Log viewer**       | `app/src/components/LogViewer/`                                                                                                                     | Backend and frontend log entries; frontend code logs through `frontendLog` (`app/src/utils/frontendLog.ts`), never `console.*`                                                                 |

## Design system

Every screen composes from the shared design system in `app/src/components/ui/`:

- **Primitives**: `Button`, `Input`, `Field`, `Select`, `Combobox`, `Modal`, `ConfirmDialog`,
  `Toggle`, `Checkbox`, `RadioGroup`, `Menu`, `Tooltip`, `InlineStatus`, `EmptyState` and more.
  They are thin, token-driven skins over installed libraries: Radix (`Modal`, `Select`, `Toggle`),
  `react-hook-form` + `zod` (forms), `sonner` (toasts). Editors build their form with
  `useZodEditorForm` (`app/src/hooks/useZodEditorForm.ts`): per-path zod errors update on the same
  render as the edit and are wired into each `<Field error>`, so a disabled Save always shows its
  reason. A `Modal` holding unsaved input sets `dirty`, so every way of closing it asks through the
  shared `UnsavedChangesDialog` first.
- **Feedback**: the changed screen is the feedback (the saved row, the flipped toggle, the async
  `Button`'s success flash, an `InlineStatus` line). A toast (`app/src/components/ui/Toast/`) is used
  only for failures, background events and undo offers; every success/info toast call carries a
  `// toast-policy:` tag (`toastPolicy.test.ts`).
- **Tokens**: all visual values come from `app/src/styles/variables.css`. Spacing uses the scale
  `--spacing-xxs` 2 · `xs` 4 · `xs-sm` 6 · `sm` 8 · `sm-md` 10 · `md` 12 · `lg` 16 · `xl` 24 ·
  `2xl` 32 px, enforced by `app/src/styles/tokenDiscipline.test.ts`.

[Design system](../design-system.md) is the source of truth; the rules are summarised in
`.claude/CLAUDE.md` (UI / Design System).

## Tab drag-and-drop between panels

Layout is backend state (`layout@<clientId>`, owned by `LayoutStore` in `app/src-tauri/src/layout/`).
A drop dispatches a granular layout intent; the store re-renders from the region's next version.

```mermaid
sequenceDiagram
    participant User
    participant DnD as dnd-kit
    participant Store as layoutSlice
    participant BE as LayoutStore (backend)

    User->>DnD: Drag tab from panel A, drop on panel B edge
    DnD->>Store: move / split action
    Store->>BE: intent (layout.split, layout.addTab, layout.reorderTabs, …)
    BE-->>Store: layout@<clientId> diff
    Store-->>DnD: re-render panel tree
```

## Tab groups and layout

- **Tab groups.** A window holds an ordered set of named tab groups (`{ id, name, color, root,
activePanelId }`), each with its own panel tree, plus the active group. `LayoutStore`
  (`app/src-tauri/src/layout/store.rs`) is authoritative for all of them; `layout.*` intents take an
  optional group id that defaults to the active group. Sessions in inactive groups keep running,
  only hidden. Group chips sit in the terminal toolbar and are hidden while there is one group.
- **App chrome.** `LayoutConfig` in `AppSettings` (`app/src-tauri/src/connection/settings.rs`) holds
  the activity bar position (`left`, `right`, `top`, `hidden`), the sidebar side and visibility,
  status-bar visibility and the activity-bar views the user hid. `LAYOUT_PRESETS`
  (`app/src/types/connection.ts`) are Default, Focus (no sidebar) and Zen (no activity bar, sidebar or
  status bar); a preset shows as active only when every value matches.

## Multiple windows

termiHub can open several native windows and move a live tab between them without touching the
backend session. Each window is a separate JavaScript context with its own store, so the backend
coordinates them (`WindowManager`, `app/src-tauri/src/window/mod.rs`):

- **Labels.** The first window is `main`; new ones are `win-2`, `win-3`, …, each taking the
  lowest free number (`next_label`), freed again when the window is destroyed. The frontend's
  one `windowDisplayName` (`app/src/types/window.ts`) turns them into "Main window" and
  "Window 2". Windows are built only from async commands (`open_window`), because building one
  in a sync IPC callback deadlocks WebView2; a build-time guard test enforces it. The macOS
  File ▸ New Window item and the Dock reopen build one on the main thread (`open_blank_window`,
  macOS only).
- **Telling windows apart.** Each window reports its tab count and active tab title
  (`report_window_tab_count`); `list_windows` hands both back for the window pickers' hints.
  With more than one window open, the native title carries the window name.
- **Ownership map.** One `session_id → window` entry per session is the only record of which
  window shows it, so two owners are impossible. Windows `claim_session` and `release_session`;
  a session without an entry is unclaimed. The map is keyed by session, not by tab group.
- **Hand-off.** Moving a tab queues a hand-off record (`app/src/types/window.ts`) for the destination
  (`send_handoff_to_window`); a new window drains its queue on boot (`take_pending_handoffs`).
  The destination builds a fresh terminal, subscribes to the session's output and repaints with
  `replay_session_scrollback` (see [Scrollback replay](sessions.md#scrollback-replay-and-live-output));
  the source then drops its view. A remote-desktop tab asks for a full frame so it repaints at
  once. Connection, remote-desktop and file-browser tabs and every session-less tab a record can
  describe can move (`canMoveTabToWindow`).
- **Gestures.** Tab ▸ **Move to window** and **Move to new window**, and dragging a tab out of the
  window: `window_at_drop_point` / `move_window_to_drop_point` (`commands/window_drop.rs`) drop it
  into the termiHub window under the pointer or open one there, clamped onto a visible monitor.
  Every one-tab gesture ends in `moveTabToWindow` (`app/src/store/tabMoveFeedback.ts`): it focuses
  an existing destination through the shared `focusWindowWithToast`, and a secondary window the
  move left without tabs closes; the main window stays. The backend refuses a hand-off to a window
  that is gone or hidden by the close flow, and the source keeps the tab and shows a failure toast
  with Retry.
- **Moving many tabs.** The group chip's **Move group to window**, the tab menu's **Move panel to
  window** (the tab's panel) and **Move all tabs to window** (gear menu, command palette) run
  `app/src/store/tabWindowMoves.ts`. They send every tab through the batch hand-off the close
  dialog's **Move tabs** uses (`app/src/store/handoffBatch.ts`). Sending stops at the first
  refusal; the tabs already sent leave this window through the departure every window move shares,
  the one-tab move included (`departedTabsLayout.ts`; a group or window move also drops the groups
  it emptied). The rest stay with one failure toast and a Retry, aimed at a new window that already
  took the first tabs, and the move ends in `finishTabMove`. Every menu renders the one
  `MoveToWindowSubmenu` with the shared `WindowPickerItems` rows, over the `useMoveToWindowPicker`
  window list. A group move stamps every record with the group's name, color and panel tree
  (`moveGroup`, `app/src/store/movedGroupHandoff.ts`); the destination's `hydrateHandoffTab` places
  each tab in the group that move built there, adding a panel once one of its tabs arrived. Records
  without it land in the active panel.
- **Tabs of other windows.** Every window, the session saver included, reports its layout slice
  (`report_window_layout`). The command palette reads all slices (`collect_window_layouts`) when it
  opens and lists the other windows' tabs after its own (`app/src/store/otherWindowTabs.ts`), built
  the way a restore builds them. Choosing one, or the Open Connections window chip, goes through
  `showTabInWindow` (`app/src/utils/showTabInWindow.ts`): a window-to-window `window-show-tab`
  event names the window and the tab (by session, or by its reported place, title and connection),
  the named window shows it, and `focusWindowWithToast` brings that window to the front.
- **Closing a window** with live tabs (`app/src/utils/windowClose.ts`): background and agent sessions
  detach and keep running; every other live session, including one still connecting, would end,
  so `CloseWindowDecisionDialog` asks first. It appears only when something would end.
- **Quit policy.** On Windows and Linux closing the last window quits and runs the app teardown;
  on macOS the app stays in the Dock and the teardown waits for a real quit.
- **One quit decision** (`app/src/hooks/quitAcrossWindows.ts`): the backend names the window that
  leads a quit or restart (`quit_lead_window`: the focused one, else the main window). Only it
  shows `CloseWindowDecisionDialog`, brought to the front. Every other window that would lose
  something sends its `WindowCloseRequest` there over window-to-window events and answers
  `quit_window_prompting`; the lead lists each window's rows under its heading, saves another
  window's editor by asking that window to run the editor's own save, and on Quit tells the listed
  windows to answer `quit_window_ready`. A window whose losses are not listed within 3 s asks in
  its own focused dialog; when the lead closes, the backend picks a new one and asks again.
- **Restarts termiHub starts** (`app/src/utils/appRestartGuard.ts`): "Restart to update",
  "Restore and restart" and "Undo and restart" call `request_restart_consent`, which runs the quit
  handshake (`app/src-tauri/src/window/quit.rs`) with a restart reason. Every window answers with
  the same close decision, worded for the restart (`quit_request_reason`); the app does not exit
  when all agree, the consent resolves `true` and the caller restarts. A cancel resolves `false`.
- **Persistence.** Workspaces and the last session record which window each tab group belongs to
  and each window's geometry (`app/src/utils/windowPersistence.ts`); see
  [Workspaces](workspaces.md#workspace-model). One window, elected by the backend, writes the last
  session (see [Sessions](sessions.md#shutdown-and-the-last-session)).
- With more than one window the status bar names the window (for example "Window 2"); an empty
  window shows a call to action (`EmptyWindowState.tsx`).

## Keyboard shortcuts

Every application shortcut is dispatched by one window `keydown` handler
(`app/src/hooks/useKeyboardShortcuts.ts`), which asks the keybinding service
(`app/src/services/keybindings.ts`) which action the key maps to. Each action declares a
`ShortcutScope` (`app/src/types/keybindings.ts`), and the handler checks it against the active context
before it acts (`isScopeCompatible`, `app/src/utils/activeContext.ts`):

| Scope                | Fires                                                                                               |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `global`             | Everywhere (new terminal, split, switch tab)                                                        |
| `terminal`           | Only when a terminal tab is active and the key does not come from another text input                |
| `editor-delegated`   | Except while an editor or form tab is active or a text input, `contenteditable` or Monaco has focus |
| `yields-to-terminal` | Everywhere except a focused terminal, which keeps the key for its program (F6, Shift+F6)            |
| `file-browser`       | Only inside the focused file browser or transfer pane, which handles it itself                      |
| `remote-desktop`     | Never globally; the remote-desktop canvas handles it                                                |
| `editor`             | Only inside the focused file editor, matched in the capture phase before Monaco sees the key        |

The active context (`terminal`, `editor`, `form`, `other`) is derived from the active tab's content
type through an exhaustive map, so a new tab type does not compile until it is placed. When an
action does not fit, the handler steps aside without `preventDefault`, so the focused widget (for
example an input's own Select all) gets the key. Settings → Keyboard → **Let editor tabs
handle their own editing shortcuts** (`editorShortcutDelegation`, on by default) turns the check
off. Zoom panel is handled in the capture phase, before any widget.

The file editor's Save, Find, Replace and Go to line are `editor` actions (`editorCommands.ts`).
Each mounted editor registers a command target; the capture-phase handler runs the action bound to
a key pressed inside an editor, and the command palette and the editor's context menu run the same
actions on the active tab's editor. Monaco's own keys for those commands and its F1 palette are
removed with `addKeybindingRules`, and its context menu is off, so a rebinding is the only key.
Actions matched by their own view (`file-browser`, `editor`, `remote-desktop`) are never app
shortcuts for a terminal's key router, and an `editor` key may repeat a `terminal` one.

## Terminal rendering

- xterm.js 6 renders through the WebGL addon while a terminal is visible. Engines cap live WebGL
  contexts (16 in WebKit and WebView2), so `webglRenderer.ts` pools them: a hidden (parked)
  terminal releases its context and falls back to the DOM renderer, and the least recently shown
  holder is evicted first. `@xterm/addon-fit` sizes the terminal to its panel.
- Output arrives as coalesced chunks (see [Output streaming](sessions.md#output)) and
  is written in `requestAnimationFrame` batches.
- Canvas rendering hides cell contents from the DOM, so tests read the buffer through the test
  bridge instead (see [Test bridge](../testing/test-bridge.md)).

## Terminal syntax highlighting

`SyntaxHighlightingEngine` (`app/src/services/syntaxHighlighting.ts`) colours plain terminal output.
It is off by default; a status-bar indicator shows its state.

- **Rules.** `BUILTIN_RULES` (`app/src/services/syntaxHighlightingRules.ts`) are regexes with a
  priority. Error, warning and success keywords, URLs, file paths, IP addresses and numbers are on
  by default; quoted strings, e-mail and MAC addresses, dates, UUIDs and hex values are off. Users
  add custom rules (`CustomRuleEditor.tsx`). Built-in colours resolve against the active theme.
- **Configuration.** A global `SyntaxHighlightingConfig` in the settings plus an optional
  per-connection override; `resolveHighlightingConfig` (`syntaxHighlightingConfig.ts`) merges them
  and `resolveActiveRules` gives the engine its rule list.
- **Never overrides the server.** The engine marks matches with xterm.js `foregroundColor`
  decorations and recolours only cells whose foreground is the default (`isFgDefault()`), so ANSI
  colours from the remote stay. On the alternate screen (vim, less, htop) it does nothing.
- **Bounded cost.** Overlapping matches resolve by priority, then rule order. Lines longer than
  10,000 characters are skipped, a scan stops after 200 lines or 50 ms per frame and continues in
  the next, and above 50 writes per second (an output flood) scanning waits until the flood ends.
  Rows are tracked across scrollback trimming, so decorations stay on their lines.

## Theme system

Built-in themes are Dark, Light, Solarized Dark, Solarized Light, High contrast dark and High
contrast light (`app/src/themes/`), plus **System** (follows `prefers-color-scheme`) and user-defined
custom themes (`customThemes.ts`, `ThemeEditor/`). Plugins can contribute themes
(`pluginThemes.ts`).

```mermaid
flowchart LR
    A[User selects theme] --> B[ThemeEngine resolves theme]
    B --> C[Apply CSS variables to :root]
    B --> D[Update xterm.js theme on all terminals]
    C --> E[UI re-renders with new colors]
    D --> E
```

- The engine (`app/src/themes/engine.ts`) writes CSS custom properties to `:root`; there are no
  per-theme stylesheets. With System selected, a `matchMedia` listener switches live.
- **Live re-theming.** `getXtermTheme()` builds the xterm.js theme from the active theme; every
  open terminal applies it on creation and again on each `onThemeChange`, and the file editor
  switches its Monaco theme the same way. A theme change never touches a running session. Per-tab
  colours are the user's and do not follow the theme.
- **Custom themes** (`customThemes.ts`) name a base theme and override only the colours they
  change; the rest is inherited. Import and export (`themeIO.ts`) use JSON marked
  `"$schema": "termihub-theme-v1"` for one theme, or `"termihub-themes-v1"` with a `themes` list
  for several (picked in the shared export picker), and suffix a clashing name; a deleted active
  theme falls back to Dark.
- The high-contrast themes also set `data-contrast="high"` (stronger chrome from
  `app/src/styles/high-contrast.css`) and raise the terminal's `minimumContrastRatio` floor from 3:1 to
  7:1, the same floor the Accessibility ▸ Stronger terminal contrast setting applies
  (`app/src/components/Terminal/terminalContrast.ts`).
- **Default theme.** A brand-new profile (no `settings.json` and none of the files a used profile
  leaves behind) loads `AppSettings::first_run()` with `theme: "system"` (`SettingsStorage`,
  `app/src-tauri/src/connection/settings.rs`). A profile whose `theme` is unset resolves to Dark.
- **No flash at startup.** `boot_theme_script` (`app/src-tauri/src/window/chrome.rs`) is injected into
  every webview before `app/index.html` renders and paints the last applied theme (kept in
  `localStorage` by `app/src/themes/bootTheme.ts`). On Windows and Linux the native window background
  and title bar follow the saved theme.

## Settings navigation

The Settings tab lists categories in groups by what a setting is about (`CATEGORY_GROUPS` in
`app/src/components/Settings/settingsRegistry.ts`):

| Group             | Categories                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------- |
| General           | General, Appearance, Accessibility, Keyboard, Open in termiHub, Plugins, Updates              |
| Terminal          | Terminal, Sessions, Editor                                                                    |
| Connections       | Connection defaults (SSH user and key, X11, file browser), Serial, Monitoring, External files |
| Automation        | Schedules, Local programs                                                                     |
| Security and data | Passwords, Trusted hosts, Safety prompts, Backup & restore, Import & migration                |
| Advanced (folded) | X server, Portable mode                                                                       |

Category ids are stable, so deep links (`openSettingsTab({ category })`) keep working. Search
reads `SETTINGS_REGISTRY` only; a setting carries the words of related groups as keywords.

## Experimental features

One boolean setting, **Allow experimental features** (`experimentalFeaturesEnabled` in
`AppSettings`, Settings ▸ General, off by default), gates features still under active
development. They ship in releases without stability guarantees: they may change, break or be
removed without a migration path.

- `useExperimentalFeatures()` (`app/src/hooks/useExperimentalFeatures.ts`) is the single read point.
- A connection type reporting `capabilities.graphical` is experimental: `buildGatedTypeOptions()`
  (`app/src/utils/experimentalTypes.ts`) hides it while the flag is off, and shows it with a "Preview"
  badge and a note on its limits when on.
- `EXPERIMENTAL_FEATURE_NAMES` in `app/src/utils/experimentalSetting.ts` is the list of what is gated
  and must stay in step with the `useExperimentalFeatures()` callers. Currently:

| Feature                               | Gated entry points                                                          |
| ------------------------------------- | --------------------------------------------------------------------------- |
| Remote agents                         | Agent nodes, agent search and agent setup in the Connections sidebar        |
| RDP and VNC remote desktop            | Graphical connection types in the type picker and connection tree           |
| The Run local process automation step | Every run entry point, the schedule editor and list (`localProcessGate.ts`) |

Frontend (JavaScript) plugins have their own experimental opt-in in Settings ▸ Plugins.
