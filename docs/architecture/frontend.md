# Frontend

The frontend is a React 18 + TypeScript app (`src/`) rendered in Tauri's WebView. It owns
presentation and UI-local state only: every piece of shared state (sessions, connections, layout,
settings, transfers, …) is a backend projection region it mirrors and mutates through intents (see
[Projection model](projection.md)).

## Structure

```mermaid
graph LR
    subgraph "src/"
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
    EV <--|Tauri events| BE
```

| Area                 | Location                                                                                                                                        | Responsibility                                                                                                                                                                                 |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Activity bar**     | `src/components/ActivityBar/`                                                                                                                   | View switcher (`activityBarItems.ts`): Connections, File browser, Recent sessions, Workspaces, Automations, Services, Network tools, Plugins; settings wheel menu (incl. **Open Connections**) |
| **Open Connections** | `src/components/OpenConnections/`                                                                                                               | The one place to inspect and stop every open connection: local sessions, agent connections, sessions on agents, SSH tunnels, SFTP, monitoring. Per-row Kill/Stop and per-section "Stop all…"   |
| **Sidebar views**    | `src/components/Sidebar/`, `ServicesSidebar/`, `WorkspaceSidebar/`, `AutomationSidebar/`, `RecentSessionsSidebar/`, `NetworkTools/`, `Plugins/` | Connection tree with agent nodes and favourites, file browser, services (tunnels + file servers), workspaces, automations, recent sessions, network tools, plugins                             |
| **Split view**       | `src/components/SplitView/`                                                                                                                     | Renders the panel tree (`react-resizable-panels`) from the `layout@<clientId>` region; tab drag-and-drop via dnd-kit                                                                           |
| **Terminal**         | `src/components/Terminal/`                                                                                                                      | xterm.js instances, search, recording, broadcast input                                                                                                                                         |
| **File editor**      | `src/components/FileEditor/`                                                                                                                    | Monaco editor (Shiki highlighting) for local and remote files                                                                                                                                  |
| **Remote desktop**   | `src/components/RemoteDesktop/`                                                                                                                 | VNC/RDP canvas view (see [Remote desktop and X11](remote-desktop.md))                                                                                                                          |
| **Editors**          | `ConnectionEditor/`, `TunnelEditor/`, `ServiceEditor/`, `AutomationEditor/`, `WorkspaceEditor/`                                                 | Tab-hosted editors; connection settings forms are schema-driven via `DynamicForm/` (see [Core](core.md#schema-driven-connection-settings))                                                     |
| **Settings**         | `src/components/Settings/`                                                                                                                      | Grouped settings categories (`settingsRegistry.ts`), see [Settings navigation](#settings-navigation)                                                                                           |
| **Design system**    | `src/components/ui/`                                                                                                                            | Shared primitives, see [Design system](#design-system)                                                                                                                                         |
| **Store**            | `src/store/appStore.ts`, `src/store/slices/`                                                                                                    | Zustand store: UI-local state, per-region mirror caches (`*Bridge.ts`, `useProjected*.ts`), and actions that route mutations to backend intents                                                |
| **Services**         | `src/services/api.ts`, `events.ts`, `transport/`                                                                                                | Typed Tauri command wrappers, event listeners, and the `ProjectionClient` (Tauri, WebSocket and in-memory transports)                                                                          |
| **Themes**           | `src/themes/`                                                                                                                                   | Theme engine and built-in themes, see [Theme system](#theme-system)                                                                                                                            |
| **Frontend plugins** | `src/plugins/`                                                                                                                                  | Experimental JavaScript plugin host, sandboxed (see [Plugins](plugins.md))                                                                                                                     |
| **Test bridge**      | `src/testbridge/`                                                                                                                               | WebSocket driver the Python system-test harness uses (test builds only, see [Test bridge](../test-bridge.md))                                                                                  |
| **Log viewer**       | `src/components/LogViewer/`                                                                                                                     | Backend and frontend log entries; frontend code logs through `frontendLog` (`src/utils/frontendLog.ts`), never `console.*`                                                                     |

## Design system

Every screen composes from the shared design system in `src/components/ui/`:

- **Primitives**: `Button`, `Input`, `Field`, `Select`, `Combobox`, `Modal`, `ConfirmDialog`,
  `Toggle`, `Checkbox`, `RadioGroup`, `Menu`, `Tooltip`, `InlineStatus`, `EmptyState` and more.
  They are thin, token-driven skins over installed libraries: Radix (`Modal`, `Select`, `Toggle`),
  `react-hook-form` + `zod` (forms), `sonner` (toasts). Editors build their form with
  `useZodEditorForm` (`src/hooks/useZodEditorForm.ts`): per-path zod errors update on the same
  render as the edit and are wired into each `<Field error>`, so a disabled Save always shows its
  reason. A `Modal` holding unsaved input sets `dirty`, so every way of closing it asks through the
  shared `UnsavedChangesDialog` first.
- **Feedback**: the changed screen is the feedback (the saved row, the flipped toggle, the async
  `Button`'s success flash, an `InlineStatus` line). A toast (`src/components/ui/Toast/`) is used
  only for failures, background events and undo offers; every success/info toast call carries a
  `// toast-policy:` tag (`toastPolicy.test.ts`).
- **Tokens**: all visual values come from `src/styles/variables.css`. Spacing uses the scale
  `--spacing-xxs` 2 · `xs` 4 · `xs-sm` 6 · `sm` 8 · `sm-md` 10 · `md` 12 · `lg` 16 · `xl` 24 ·
  `2xl` 32 px, enforced by `src/styles/tokenDiscipline.test.ts`.

The concept [`ui-modernization.html`](../concepts/implemented/ui-modernization.html) is the source
of truth; the rules are summarised in `.claude/CLAUDE.md` (UI / Design System).

## Tab drag-and-drop between panels

Layout is backend state (`layout@<clientId>`, owned by `LayoutStore` in `src-tauri/src/layout/`).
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

## Terminal rendering

- xterm.js 6 renders through the WebGL addon while a terminal is visible. Engines cap live WebGL
  contexts (16 in WebKit and WebView2), so `webglRenderer.ts` pools them: a hidden (parked)
  terminal releases its context and falls back to the DOM renderer, and the least recently shown
  holder is evicted first. `@xterm/addon-fit` sizes the terminal to its panel.
- Output arrives as coalesced chunks (see [Output streaming](sessions.md#output-streaming)) and
  is written in `requestAnimationFrame` batches.
- Canvas rendering hides cell contents from the DOM, so tests read the buffer through the test
  bridge instead (see [Testing](../testing.md)).

## Theme system

Built-in themes are Dark, Light, Solarized Dark, Solarized Light, High contrast dark and High
contrast light (`src/themes/`), plus **System** (follows `prefers-color-scheme`) and user-defined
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

- The engine (`src/themes/engine.ts`) writes CSS custom properties to `:root`; there are no
  per-theme stylesheets. With System selected, a `matchMedia` listener switches live.
- The high-contrast themes also set `data-contrast="high"` (stronger chrome from
  `src/styles/high-contrast.css`) and raise the terminal's `minimumContrastRatio` floor from 3:1 to
  7:1, the same floor the Accessibility ▸ Stronger terminal contrast setting applies
  (`src/components/Terminal/terminalContrast.ts`).
- **Default theme.** A brand-new profile (no `settings.json` and none of the files a used profile
  leaves behind) loads `AppSettings::first_run()` with `theme: "system"` (`SettingsStorage`,
  `src-tauri/src/connection/settings.rs`). A profile whose `theme` is unset resolves to Dark.
- **No flash at startup.** `boot_theme_script` (`src-tauri/src/window/chrome.rs`) is injected into
  every webview before `index.html` renders and paints the last applied theme (kept in
  `localStorage` by `src/themes/bootTheme.ts`). On Windows and Linux the native window background
  and title bar follow the saved theme.

## Settings navigation

The Settings tab lists categories in groups by what a setting is about (`CATEGORY_GROUPS` in
`src/components/Settings/settingsRegistry.ts`):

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

- `useExperimentalFeatures()` (`src/hooks/useExperimentalFeatures.ts`) is the single read point.
- A connection type reporting `capabilities.graphical` is experimental: `buildGatedTypeOptions()`
  (`src/utils/experimentalTypes.ts`) hides it while the flag is off, and shows it with a "Preview"
  badge and a note on its limits when on.
- `EXPERIMENTAL_FEATURE_NAMES` in `src/utils/experimentalSetting.ts` is the list of what is gated
  and must stay in step with the `useExperimentalFeatures()` callers. Currently:

| Feature                               | Gated entry points                                                          |
| ------------------------------------- | --------------------------------------------------------------------------- |
| Remote agents                         | Agent nodes, agent search and agent setup in the Connections sidebar        |
| RDP and VNC remote desktop            | Graphical connection types in the type picker and connection tree           |
| The Run local process automation step | Every run entry point, the schedule editor and list (`localProcessGate.ts`) |

Frontend (JavaScript) plugins have their own experimental opt-in in Settings ▸ Plugins.
