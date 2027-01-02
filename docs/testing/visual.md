# Rendered visual checks

**What it does**: renders the real frontend in headless Chromium at several
window and sidebar sizes and fails on layout breakage. No baseline images.
**Use for**: catching CSS that is not loaded, clipped controls, overflow and
overlapping text before user testing does.

```bash
pnpm exec playwright install chromium   # once per machine
pnpm test:visual                        # whole suite, about a minute locally
VISUAL_STRICT=1 pnpm test:visual        # ignore the allowlist (see below)
pnpm typecheck:visual                   # type-check the specs and harness
```

The specs and harness have their own `tests/visual/tsconfig.json`, since the root
one covers only `app/src/`. Frontend Code Quality and `scripts/ci-local.sh --quick` run
`pnpm typecheck:visual` next to the root `tsc`.

For a usability review of the Automations surfaces, `automationGallery.spec.ts` takes one named
screenshot per surface and state, at 800x600 and 1280x800, in dark and light:

```bash
pnpm exec playwright test -c tests/visual/playwright.config.ts automationGallery
```

They land in `tests/visual/test-results/screens/automations/`; `index.json` there lists each
state with the situation the user is in.

For the SSH tunnel types, `tunnelTypeHelp.spec.ts` grades the type cards at rest, hovered
(also while another type is selected) and focused from the keyboard, for this computer and for an
agent with a long name, plus the sidebar row's tooltip and the connection editor's SSH tunnels, at 800x600
and 1280x800 in dark and light. Its screenshots land in
`tests/visual/test-results/screens/tunnel-type-help/`.

For the in-session remote desktop and serial surfaces, `remoteDesktopSession.spec.ts` captures the
hover toolbar (keyboard released and captured, the scaling menu, view-only, two monitors, Files in its
warning and disabled states), Reconnecting and the two Session ended states, the clipboard panel (empty, a pending remote
change, remote files and an image), the Files popover and drop overlay, the first-frame wait and its
timeout, and a serial tab with its status chip and line menu, at 800x600 and 1280x800 in dark and light.
The mock backend paints a stand-in desktop as the first frame (`harness/remoteDesktopFrames.ts`). Its
screenshots and `index.json` land in `tests/visual/test-results/screens/remote-desktop-session/`.

## How it works

- **Harness.** `tests/visual/harness/index.html` boots the unmodified
  `app/src/main.tsx` after `boot.ts` installs `mockIPC` from
  `@tauri-apps/api/mocks`. `mockBackend.ts` answers the IPC commands, seeded
  from the golden wire fixtures in `app/src/test/fixtures/wire/`. A per-test
  `window.__VISUAL_SCENARIO__` switches the few responses a surface depends on,
  for example a locked credential store for the unlock dialog. Commands the mock
  does not know resolve to `null`, or to `[]` for list-shaped names. Each test
  lists them in an `info` annotation, so a new startup command is easy to add.
- **Toast guard.** Every spec imports `test` from `tests/visual/visualTest.ts`, not from
  `@playwright/test` (ESLint enforces it). Before each screenshot of the page or of a locator it
  fails when a failure toast shows, which is almost always a gap in the harness mock, and when any
  toast shows a raw program error such as "Cannot read properties of undefined" outside its
  Details (`toastGuard.ts`). A spec whose shots show a failure toast on purpose opts out with
  `test.use({ failureToastInShots: true })` and a comment saying why; the raw-error check still
  applies to it.
- **Server.** Playwright starts `vite` on this checkout's dev port + 5, so it
  never collides with `scripts/dev.sh` or with another parallel checkout. Set
  `TERMIHUB_VISUAL_PORT` to override the port. The dev server is used on
  purpose: a lazily imported module's CSS only loads when that module loads,
  so a stylesheet that never loads is caught.
- **Surfaces** (`surfaces.spec.ts`). Each surface runs at 1280x800 (the default
  window), 1024x700 and 800x600 (the minimum window):
  - every Settings category the nav lists, on a fresh start with no connection
    editor opened first;
  - every sidebar at the default width (260px) and at the minimum the resize
    handle allows (its `aria-valuemin`, 200px today);
  - the rows of every seeded row kind (connection, remote agent, tunnel,
    service, HTTP monitor, workspace) at both widths (MT-UI-53): a name
    cut by an ellipsis shows its full text in a `title` or in the tooltip that
    hovering the start of the name opens, and hovering the row or giving it
    keyboard focus shows every row action painted, unclipped and on top;
  - Settings → Trusted hosts with confirmed imported workspace commands,
    and its revoke-all dialog;
  - the unlock, password-prompt, shortcuts, command-palette, customize-layout
    and export dialogs (the unlock dialog also with a wrong-password error);
  - Settings → External files with the create-file prompt open;
  - Settings → Import & migration with a found MobaXterm configuration,
    scrolled so its hint is in view;
  - the first-use empty states on an empty profile, at 1280x800 and
    800x600 in the dark and light themes (screens in
    `screens/empty-states/<window>--<theme>/`). They boot with default
    settings, as a real first launch has them, so experimental features are
    off:
    - the first launch: the empty window with its first step and the compact
      Connections line (the file-manager offer, though due, waits for a saved
      connection);
    - the sidebars Workspaces, Recent sessions, Files with no tab open,
      Network tools with no monitors, Services, Automations, Plugins and
      Schedules (expanded), and the schedule editor with nothing to pick;
    - Connections as its full card, beside an open Settings tab;
    - the empty Settings lists External files, Trusted hosts, the plugin
      index, Trusted publishers, File types and Syntax highlighting;
    - Remote agents expanded and empty, the one capture with experimental
      features on;
  - Settings → Plugins with an index that fails to load: the backend's reason
    and the next step;
  - General and Sessions at a ~420px Settings tab (1024x700 only);
  - per sidebar at 1280x800 (MT-UI-53): every action a toolbar shows at
    a wide sidebar is still reachable at the minimum width, and each item of
    the "…" overflow menu has the same effect as its button (the IPC commands
    sent, the tabs, dialogs, toasts and sidebar view it leaves), each trigger
    on a freshly booted app.

  The spec drives the app through the store that `boot.ts` exposes, not through
  click paths.

- **Real input** (`interactions.spec.ts`). Three sub-steps need input the
  in-app test bridge cannot fake: a synthetic `pointerover` never sets CSS
  `:hover`, and a synthetic Tab `keydown` never moves focus. Playwright drives
  Chromium's real pointer and keyboard, at 1280x800:
  - MT-UI-41: in every built-in theme the terminal's scrollbar thumb is
    brighter (higher contrast against the pane) while the pointer is over it,
    returns to its rest colour when the pointer leaves, and the thumb, gutter
    and text rects do not move. The `terminal` scenario answers
    `create_connection` with a session the spec feeds 300 lines of output to
    through the exposed `emit`.
  - MT-UI-47: with that terminal zoomed, Tab and Shift+Tab never move focus
    out of the zoom overlay (a focused terminal keeps Tab, so each press starts
    from the overlay header).
  - MT-UI-48: with the `monitoring` scenario's live SSH host monitor, the
    refresh-interval menu opens inside the window above the Open Connections
    dialog (every option is the topmost element at its own centre, read with
    `elementFromPoint`), and picking 5s sends `session_monitoring_set_interval`
    for that host's monitor session.

  The rest of each item is graded on the built app by the integration lane
  (see "Theme, layout and scrollbar grades").

- **Terminal glyphs** (`terminalGlyphs.spec.ts`, `terminalGlyphsDom.spec.ts`,
  #6380). A local terminal with the default font settings prints
  `2026-12-04 09:33:26 INFO: a-b-c 127.0.0.1:50927 - "GET /x-y HTTP/1.1"`;
  the painted row is graded by its ink (`glyphGeometry.ts`): every hyphen's
  ink stays under 60 % of its cell and touches no neighbouring glyph, and
  every colon carries at least one period's ink. The WebGL renderer is read
  back from its canvas at 1x (headless Chromium's emulated scale factor
  leaves the WebGL canvas at its CSS size, so other ratios cannot be graded
  there); the DOM renderer is screenshotted at 1x and 1.5x.
  `glyphGeometry.spec.ts` runs the analyser on a row cropped from the
  reported Windows screenshot (`fixtures/issue-6380-windows-row.png`) and
  requires both failures, so a green grade cannot come from a blind analyser.
  Each run saves the graded rows as `glyph-row-<renderer>-<ratio>x.png`.
  The built app is graded the same way by `test_terminal_glyph_geometry.py`
  in the `display-grades` job, again at 2x on Linux (`GDK_SCALE=2`) and at
  1.5x on Windows. The Windows runner's display is 100 %, so that step sets
  the test-only `TERMIHUB_TEST_WEBVIEW_SCALE=1.5`, which a `test-bridge` build
  applies as the WebView2 rasterization scale (with monitor-scale tracking
  off). `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--force-device-scale-factor=1.5`
  does not work there: WebView2 kept the page at devicePixelRatio 1. At 1.5x
  the runner's window is only ~685 CSS px wide, so the grade hides the sidebar
  and, when the line still does not fit, prints and grades it as two rows
  (each with a `-`, `:` and `.`) instead of letting it wrap.

- **Assertions** (`layoutAudit.ts`, run inside the page):

  | Kind              | Fails when                                                                                                                                                                   |
  | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `overflow`        | an element sticks out of the surface horizontally (horizontal scrollers excepted)                                                                                            |
  | `clipped-control` | a button/input/switch/tab is cut off by an `overflow: hidden` ancestor or the window edge, or is squeezed to nothing                                                         |
  | `truncated-text`  | ellipsis truncation leaves less than about 4 characters visible                                                                                                              |
  | `text-overlap`    | a visible text line overlaps a control's box (including its focus ring) or another element's text                                                                            |
  | `unstyled-class`  | a class a `app/src/components/ui/` primitive emits is styled somewhere in `app/src/**/*.css`, but no loaded stylesheet defines it                                            |
  | `sideways-scroll` | a scroller at least 120px tall (a page, not a one-row strip) has content wider than itself, so the page scrolls sideways; a shot opts a scroller out with `sidewaysScrollOk` |
  | `console-error`   | the app logs a console error (React warnings included) while the surface renders                                                                                             |
  | `expectation`     | a surface-specific check fails, for example the shortcuts overlay showing more than one shortcut column                                                                      |
  | `expectation`     | an `expectations.ts` layout rule fails: dialog blocks keep a gap, Settings rows keep their layout                                                                            |
  | `expectation`     | a sidebar row check fails: a cut name without its full text, or a row action hidden or clipped on hover or focus                                                             |

  Every surface is a separate soft assertion, so a failure names the surface
  and the window size, and one broken surface never hides the others.

- **Screenshots.** Every surface is screenshotted to
  `tests/visual/test-results/screens/<window>/` and attached to the Playwright
  report. CI uploads all shards' folders together as the
  `visual-check-screenshots` artifact on every run, pass or fail.

## Known bugs: the allowlist

`tests/visual/allowlist.ts` lists the layout bugs that are known and still
open. Each entry names the issue that owns the fix and matches the issue kind,
the surface and the message. The fix PR deletes its entry, which turns the
check into that fix's regression guard. After a complete run,
`globalTeardown.ts` warns about every entry no test used (a GitHub warning
annotation in CI), because its bug looks fixed. Never add an entry without an
open issue. `VISUAL_STRICT=1` ignores the list and shows everything it hides.
`VISUAL_STRICT=<issue>` ignores only the entries for that issue, which is how a fix PR
shows that its fix passes before it deletes them.

## CI

The `Rendered Visual Checks` job in `code-quality.yml` runs post-merge only:
on every push to `develop` and `main` and on
`workflow_dispatch`, never on a PR, so it is not part of the `PR Gate`. A red
`develop` run is the alarm and is fixed right away. It runs as eight parallel
Playwright shards, _Rendered Visual Checks (shard 1/8)_ to _(shard 8/8)_, and
one merge job, _Rendered Visual Checks_, which lists every failure, writes the
test counts and the failed and did-not-run tests to its job summary, uploads the
complete `visual-check-screenshots` artifact and reports stale allowlist
entries (`staleAllowlist.ts`; a single shard holds only part of the usage
records, so it stays silent). The merge job is red when any shard is. See
[CI lanes: rendered visual checks](ci.md#rendered-visual-checks-eight-shards).
Run `pnpm test:visual` locally before pushing a UI change, or dispatch Code
Quality on the branch. The sidebar row and overflow checks are the slowest
part, because they hover every row and boot a fresh app per overflow action.
Each shard is time-bounded, so a degraded runner cannot hold develop's Code
Quality for hours. Playwright's CI `globalTimeout` (45 minutes) ends the shard
with a report, the step stops at 50 and the job at 60 minutes, and the
screenshots are still uploaded. If a shard outgrows them, add a shard rather
than raising the bounds.
`scripts/ci-local.sh` runs the same check as the
`Frontend: rendered visual checks` gate.

The `Terminal Glyph Checks` job runs only the glyph specs on `windows-latest`
and `macos-latest` (DirectWrite and CoreText rasterise the terminal font
differently from Linux) and uploads the graded rows as
`terminal-glyph-rows-<os>`. It runs post-merge only (every push to `develop`
and `main`, and on dispatch), not on a PR and not in the `PR Gate`; the Linux glyph rows still gate a PR inside the visual checks.
