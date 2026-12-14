# frontend

## Level 2: Frontend Components

```mermaid
graph LR
    subgraph "Frontend Components"
        APP[App Root]
        AB[Activity Bar]
        SB[Sidebar]
        TV[Terminal View]

        APP --> AB
        APP --> SB
        APP --> TV
        APP --> THEME[Theme Engine]

        SB --> CL[Connection List]
        SB --> CE[Connection Editor]
        SB --> FB[File Browser]
        SB --> TS[Tunnel Sidebar]

        TV --> TL[Tab Layout]
        TV --> SP[Split Panels]

        TL --> TERM[Terminal Component]
        TL --> FE[File Editor<br/>Monaco]
        TL --> TE[Tunnel Editor]
        SP --> TERM
    end

    subgraph "Schema-Driven Forms"
        DF[DynamicField]
        CSF[ConnectionSettingsForm]
        DF --> CSF
    end

    subgraph "Backend Services"
        SM[Session Manager]
        CM[Connection Manager]
        FM[File Manager]
        TUN[Tunnel Manager]

        SM --> REG[ConnectionType Registry]
        CM --> CONFIG[Config Storage]
        FM --> SFTP[SFTP Client]
    end

    TERM <-.->|Tauri Events| SM
    CL <-.->|Tauri Commands| CM
    FB <-.->|Tauri Commands| FM
    CE --> CSF
    TS <-.->|Tauri Commands| TUN
```

| Component             | Location                           | Responsibility                                                                                                                                                                                                                                                                                                                     |
| --------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Activity Bar**      | `src/components/ActivityBar/`      | Icon navigation (Connections, File Browser, Tunnels, Settings) and the **Open Connections** panel trigger                                                                                                                                                                                                                          |
| **Open Connections**  | `src/components/OpenConnections/`  | **Primary connection monitoring panel.** Modal listing all open connections across every subsystem (local sessions, agent connections, sessions on agents, SSH tunnels, SFTP, monitoring) with per-row Kill or Stop and per-section "Stop all…" buttons; Close has the initial focus (#6117). Opened from the settings wheel menu. |
| **Sidebar**           | `src/components/Sidebar/`          | Connection list, agent nodes, file browser panels                                                                                                                                                                                                                                                                                  |
| **Connection Editor** | `src/components/ConnectionEditor/` | Schema-driven connection editing using `ConnectionSettingsForm`                                                                                                                                                                                                                                                                    |
| **Terminal View**     | `src/components/Terminal/`         | Tab bar, split panels, xterm.js terminal instances                                                                                                                                                                                                                                                                                 |
| **File Editor**       | `src/components/FileEditor/`       | Monaco Editor for local and remote file editing                                                                                                                                                                                                                                                                                    |
| **Tunnel Editor**     | `src/components/TunnelEditor/`     | Visual SSH tunnel configuration with diagram                                                                                                                                                                                                                                                                                       |
| **Services Sidebar**  | `src/components/ServicesSidebar/`  | SSH tunnels and file servers in one list: groups, search, New by intent, rows (`ServiceListItem`)                                                                                                                                                                                                                                  |
| **DynamicForm**       | `src/components/DynamicForm/`      | Generic schema-driven form renderer — renders `SettingsField` definitions as UI widgets (text, password, select, file picker, key-value list, etc.)                                                                                                                                                                                |
| **Settings Panel**    | `src/components/Settings/`         | Two-panel settings with categories: General, Appearance, Terminal, External Files, Security, plus Customize Layout dialog                                                                                                                                                                                                          |
| **Log Viewer**        | `src/components/LogViewer/`        | Backend + frontend log entries, ordered by their `timestampMs` epoch-ms key (backlog merged chronologically on mount) and shown as locale `HH:MM:SS.mmm`; saved/copied logs use ISO-8601 UTC, redacted like the export (#4536, #7017)                                                                                              |
| **Theme Engine**      | `src/themes/`                      | Dark/Light/System theme management, CSS variable application, xterm.js live re-theming                                                                                                                                                                                                                                             |
| **Design System**     | `src/components/ui/`               | Shared UI primitives (Button, Input, Field, Select, Modal, Toggle) + Toast feedback hub — token-driven skins over Radix / react-hook-form / sonner. All dialogs and forms compose from these.                                                                                                                                      |
| **App Store**         | `src/store/appStore.ts`            | Zustand store for UI-local state plus the per-region mirror caches. Backend projection regions own shared state (ADR-14); the store renders from them and routes mutations back as intents                                                                                                                                         |
| **API Service**       | `src/services/api.ts`              | Tauri command wrappers                                                                                                                                                                                                                                                                                                             |
| **Event Service**     | `src/services/events.ts`           | Tauri event listeners and dispatcher                                                                                                                                                                                                                                                                                               |

## Design System

The frontend is built on a shared **design system** (`src/components/ui/`) that keeps every screen visually and behaviorally consistent:

- **Primitives** — `Button`, `Input`, `Field`, `Select`, `Modal`, `Toggle`: thin, token-driven skins over installed libraries (Radix for `Modal`/`Select`, `@radix-ui/react-switch` for `Toggle`, `react-hook-form` + `zod` for forms). Dialogs and forms compose from these instead of hand-rolling CSS. Editors build their form with `useZodEditorForm` (`src/hooks/useZodEditorForm.ts`). It returns the form, a stable value snapshot, and per-path zod errors that update on the same render as the edit. Each error is wired into its field's `<Field error>`, so a disabled Save always shows its reason. A `Modal` holding unsaved input sets `dirty`, so Escape, a scrim click, the X and `ModalClose` buttons ask through the shared `UnsavedChangesDialog` before discarding.
- **Feedback** — a `Toast` hub (`src/components/ui/Toast/`, over `sonner`) plus an async `Button` lifecycle (idle → pending → success/error). Every mutating/async action gives immediate feedback; nothing resolves silently.
- **Tokens** — all visual values come from `src/styles/variables.css` (colors, spacing, radii, shadows, control heights, z-index, transitions). No raw hex, per-component overlays, or ad-hoc scrollbars.
  - **Spacing scale** — `--spacing-xxs` 2 · `xs` 4 · `xs-sm` 6 · `sm` 8 · `sm-md` 10 · `md` 12 · `lg` 16 · `xl` 24 · `2xl` 32 px. Component `padding`/`margin`/`gap` must use these tokens (enforced by `src/styles/tokenDiscipline.test.ts`); true geometry such as icon clearance or indent alignment goes in a named, commented component custom property (e.g. `--password-toggle-space`).

The system is authoritative: its concept lives at [`docs/concepts/implemented/ui-modernization.html`](concepts/implemented/ui-modernization.html), the rules are in `.claude/CLAUDE.md` (UI / Design System), and the `ui-design` subagent (`.claude/agents/ui-design.md`) enforces them. New UI must compose from the primitives and use tokens only.

## Tab Drag-and-Drop Between Panels

```mermaid
sequenceDiagram
    participant User
    participant DnD as DnD Kit
    participant Store as Zustand Store
    participant Tree as Panel Tree

    User->>DnD: Drag tab from Panel A
    DnD->>DnD: Show ghost overlay + drop zones
    User->>DnD: Drop on Panel B edge
    DnD->>Store: moveTabToPanel(tabId, targetPanelId, edge)
    Store->>Tree: Remove tab from source panel
    Store->>Tree: Split target panel at edge
    Store->>Tree: Insert tab in new panel
    Tree-->>Store: Updated panel tree
    Store-->>DnD: Re-render layout
```

## Terminal Rendering

- **xterm.js** renders to `<canvas>`, not DOM elements
- **`@xterm/addon-fit`** handles terminal resize to fill container
- **`requestAnimationFrame` batching** reduces rendering overhead for high-throughput output
- Canvas rendering makes DOM-based testing impossible; see [Testing Strategy](testing.md)

## Theme System

termiHub supports three theme modes: **Dark** (VS Code Dark-inspired), **Light** (VS Code Light-inspired), and **System** (auto-detects OS `prefers-color-scheme`).

**Default theme (#7229).** A brand-new profile starts on **System**; an existing profile keeps its look. The rule lives in `SettingsStorage` (`src-tauri/src/connection/settings.rs`):

- A profile is **brand new** when its config dir has no `settings.json` and none of the files a used profile leaves behind (`connections.json`, `workspaces.json`, `last-session.json`, `session-history.json`, `tunnels.json`, `named_credentials.json`). It loads `AppSettings::first_run()` (`theme: "system"`), and the first boot saves it, so the explicit `"system"` is the first-run marker from then on.
- An existing profile whose `theme` is unset keeps resolving that to **Dark** (frontend `resolveTheme`, backend `startup_appearance`); nothing rewrites it. An explicit choice is always kept.

**No flash at startup (#7229).** A boot script (`boot_theme_script` in `src-tauri/src/window/chrome.rs`, injected into every webview before `index.html` renders) paints the page in the theme it last applied, kept in `localStorage` by `src/themes/bootTheme.ts`, or before that in the saved theme (System resolved through `prefers-color-scheme`). It sets `--boot-bg` (the `index.html` background) and `--bg-primary`; `main.tsx` then applies a System or built-in theme before React renders. On Windows and Linux the native window background and title bar follow the same saved theme (#7187).

```mermaid
flowchart LR
    A[User selects theme] --> B[ThemeEngine resolves theme]
    B --> C[Apply CSS variables to :root]
    B --> D[Update xterm.js theme on all terminals]
    C --> E[UI re-renders with new colors]
    D --> E
```

The theme engine writes CSS custom properties directly to `:root` via JavaScript — no separate CSS files per theme. When "System" is selected, a `matchMedia` listener auto-switches between Dark and Light when the OS preference changes. The activity bar stays dark in Dark, Light and Solarized Dark (VS Code convention); Solarized Light paints it base2 with dark icons so it matches the cream sidebar and editor (#5853). The High contrast dark and High contrast light themes (#6569) also set `data-contrast="high"` on `:root`, which turns on the stronger chrome in `src/styles/high-contrast.css` (thicker focus ring, outlined hovered rows, a border on every button). They also raise the terminal's per-cell `minimumContrastRatio` floor from 3:1 to 7:1, the same floor Settings ▸ Accessibility ▸ Stronger terminal contrast sets for other themes (`terminalMinContrastRatio` in `src/components/Terminal/terminalContrast.ts`, #6636).

## Settings navigation (#5561, #5860)

The Settings tab lists its categories in groups by the object a setting is about
(`CATEGORY_GROUPS` in `src/components/Settings/settingsRegistry.ts`):

| Group             | Categories                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------- |
| General           | General, Appearance, Accessibility, Keyboard, Open in termiHub, Plugins, Updates              |
| Terminal          | Terminal, Sessions, Editor                                                                    |
| Connections       | Connection defaults (SSH user and key, X11, file browser), Serial, Monitoring, External files |
| Automation        | Schedules (opens the one list, in the Automations sidebar)                                    |
| Security and data | Security, Safety prompts, Backup & restore, Import & migration                                |
| Advanced (folded) | X server, Portable mode                                                                       |

A category id never changes when it moves between groups, so a deep link
(`openSettingsTab({ category })`) keeps landing. Search reads `SETTINGS_REGISTRY` only; a setting
that moved keeps its old home's word as a keyword (`general`, `advanced`, its old name), so it is
found by its old and its new words. No setting key changed with the regrouping.

## Experimental Features

termiHub provides an opt-in mechanism for features that are under active development and not yet ready for general availability.

### Purpose

Experimental features allow work-in-progress functionality to ship in releases without stability guarantees. They may be:

- Completely redesigned before reaching stable status
- Removed without replacement if the direction is abandoned
- Broken across releases without migration paths

Users opt in explicitly and accept these trade-offs.

### How It Works

A single boolean setting, **Allow experimental features** (`experimentalFeaturesEnabled` in `AppSettings`), gates all experimental UI. It is `false` by default and surfaced in **Settings → General**.

The `useExperimentalFeatures()` hook (`src/hooks/useExperimentalFeatures.ts`) is the single read point for this flag across the frontend:

```typescript
const experimental = useExperimentalFeatures();
if (!experimental) return null;
```

### Marking a Feature as Experimental

**Activity Bar items** — set `experimental: true` on the item definition in `ActivityBar.tsx`. The item is automatically hidden when the flag is off and shown with a " — Experimental" suffix in the right-click context menu when enabled.

**Connection type options** — a type that reports `capabilities.graphical` is experimental. `buildGatedTypeOptions()` in `src/utils/experimentalTypes.ts` omits it while the flag is off; with the flag on the type picker shows its plain name with a neutral "Preview" badge, and selecting it shows a one-line note on its known limits (`previewTypeNote()`, #5873).

**Sidebar sections** — guard the render block with `experimental &&` in `ConnectionList.tsx`.

**Other UI** — guard rendering with `useExperimentalFeatures()`.

### Currently Experimental Features

| Feature      | Entry points gated                                               |
| ------------ | ---------------------------------------------------------------- |
| Remote Agent | Connection type dropdown, agent nodes in the Connections sidebar |

### Stability Contract

| Status       | Guarantee                                                   |
| ------------ | ----------------------------------------------------------- |
| Stable       | Backward-compatible; breaking changes require deprecation   |
| Experimental | No guarantees; may change, break, or be removed at any time |

Experimental features may ship in public releases. The flag is not a hidden developer tool — it is a user-visible opt-in that makes the lack of guarantees explicit.
