# Webview Security

termiHub ships a deliberately tight webview Content-Security-Policy and a scoped Tauri capability
set. This page documents the posture, the deliberate relaxations and the reasoning behind each, so
maintainers and auditors can see they are considered trade-offs. Credential handling is in
[Credentials](credentials.md); the plugin sandbox is in [Plugins](plugins.md); the overall threat
model and reporting policy are in [`SECURITY.md`](../../SECURITY.md).

## Content-Security-Policy and capability scoping

### The policy

The CSP lives in `app/src-tauri/tauri.conf.json` (`app.security.csp`), declared as a **directive map**
so a platform overlay can patch a single directive without restating the rest. Tauri layers the
config as RFC 7396 JSON merge patches: base → `tauri.<platform>.conf.json` → any `--config`
overlay. The effective policy on macOS and Linux is:

```text
default-src 'self';
script-src 'self' plugin://localhost 'wasm-unsafe-eval';
style-src 'self';
style-src-attr 'unsafe-inline';
img-src 'self' data: blob:;
font-src 'self';
connect-src 'self' ipc:;
worker-src 'self';
child-src 'self';
object-src 'none';
frame-src 'none';
base-uri 'self';
form-action 'none'
```

On Windows, `app/src-tauri/tauri.windows.conf.json` replaces `script-src` and `connect-src`, swapping
the WebKit custom-scheme origins for their WebView2 forms: `plugin://localhost` becomes
`http://plugin.localhost` and `ipc:` becomes `http://ipc.localhost`. Tauri's injected IPC script
(`convertFileSrc` in `tauri/scripts/core.js`) builds `http://<scheme>.localhost/…` on Windows and
Android and `<scheme>://localhost/…` everywhere else, so each platform lists only the origin its
webview actually uses.

The system-test build has **no** config overlay. Its CSP is the production policy of the platform
it runs on, widened at startup by the test bridge (`relax_csp_if_test_bridge` in
`app/src-tauri/src/utils/test_bridge.rs`), which appends only the loopback `ws://127.0.0.1:*` and
`ws://localhost:*` bridge sources to `connect-src`. The widening is compiled in only with
`--features test-bridge` and runs only when `TERMIHUB_TEST_BRIDGE_PORT` is set, so no release
bundle can carry it. (A `--config` overlay cannot do this per platform: JSON merge patch replaces
the whole `connect-src` array.)

At runtime Tauri appends a per-load `'nonce-<random>'` to `style-src` (see
[the style relaxation](#the-deliberate-relaxations) below), so the header the webview receives
carries `style-src 'self' 'nonce-…'`.

The baseline is strict: `default-src 'self'`, **no** `unsafe-eval`, **no** inline or remote
`script-src` hosts (only this platform's local plugin origin), **no** `'unsafe-inline'` for
`<style>` elements, `object-src 'none'`,
`frame-src 'none'`, `base-uri 'self'`, and `form-action 'none'`. There is no path by which remote
content can be loaded or arbitrary JavaScript evaluated.

**Guard.** `app/src/security/cspConfig.test.ts` computes the effective policy for each platform (and
for the test build, applying the runtime bridge widening) exactly as Tauri builds it, and fails
on any directive or source that is not on its reviewed allow-list, each entry carrying the reason
below. Adding a source means adding it there with a reason **and** documenting it here. Because
the guard is a vitest suite, the PR change classifier runs the frontend suite for any
`app/src-tauri/tauri*.conf.json` change.

### The deliberate relaxations

1. **`script-src 'wasm-unsafe-eval'` — required by two WebAssembly consumers.**
   - [Shiki](https://shiki.style/) highlights the External-Files editor
     (`app/src/utils/monacoCustomLanguages.ts`, via `@shikijs/monaco`). `createHighlighter` from `shiki`
     uses the Oniguruma regex engine compiled to WebAssembly: the build emits the base64-inlined
     `onig.wasm` as a lazy `wasm-*.js` chunk that `monacoCustomLanguages` imports.
   - `@xterm/addon-image` (`app/src/components/Terminal/inlineImages.ts`) decodes SIXEL graphics with a
     WebAssembly decoder (`WebAssembly.instantiate` / `WebAssembly.compile` in its chunk).

   This is a **WASM-compilation-only** relaxation — it permits `WebAssembly.compile`/`instantiate`
   and does **not** enable JavaScript `eval` or `new Function`. Removing it would mean switching
   Shiki to its JavaScript regex engine (less grammar-compatible) **and** dropping SIXEL support.

2. **`style-src-attr 'unsafe-inline'` — inline style _attributes_ only; `<style>` elements are
   nonce-gated.**
   Several bundled libraries create `<style>` elements at runtime (verified in the production
   bundle): xterm.js (the renderer's dimension and theme stylesheets), Monaco (per-editor and
   decoration rules, plus a shadow-root sheet), sonner (its toast stylesheet, at module
   evaluation), and `react-remove-scroll` / `react-colorful`. Their contents are dynamic, so they
   have no ahead-of-time hash, and sonner and xterm offer no nonce hook. They are allowed by a
   **nonce** instead of `'unsafe-inline'`:
   - Tauri's build step stamps every `<style>` in `app/index.html` with a placeholder nonce; on each
     page load its asset protocol replaces it with a fresh random value and appends
     `'nonce-<value>'` to `style-src` in the CSP header (`tauri::manager::set_csp`).
   - `app/src/security/styleNonce.ts` reads that nonce off the boot `<style id="termihub-boot-style">`
     (through the `nonce` IDL property, which survives the browser's nonce hiding) and patches
     `Document.prototype.createElement` / `createElementNS` so every **script-created** `<style>`
     carries it. `main.tsx` imports it before the app, and Vite emits it as its own `csp-boot`
     chunk so it evaluates before the vendor chunks that create stylesheets. `<style>` markup that
     arrives through `innerHTML` or the HTML parser gets no nonce, so an HTML-injection stylesheet
     (CSS attribute-selector exfiltration, UI redress) is blocked.
   - **No `style-src-elem` directive**: Tauri appends the nonce to `style-src` only, and a
     `style-src-elem` would override it for elements.

   What still needs `'unsafe-inline'` is **attributes**: Monaco's view lines and xterm's DOM
   markup carry `style="…"` attributes (via `innerHTML` and `setAttribute("style", …)`), and CSP
   nonces and hashes cannot cover attributes (`'unsafe-hashes'` would need a hash per dynamic
   value). That relaxation is confined to `style-src-attr`. An attribute style cannot use
   selectors, load a stylesheet or run script; its residual risk is limited UI redress after an
   HTML injection, which `script-src` already limits. Scripted CSSOM writes — `element.style.x`,
   `setProperty` (termiHub's theme engine, `app/src/themes/engine.ts`), React `style` props,
   `insertRule`, and the constructable stylesheet `react-resizable-panels` adopts — are exempt
   from `style-src` and need nothing.

   `style-src-attr` needs Safari/WebKit 15.4+ (WebKitGTK
   2.36+) or Chromium 75+; every webview termiHub supports has it.

### Capability scoping: `fs` and `opener`

The fs plugin is granted only what the frontend uses, and everything else goes through typed
backend commands:

| Permission                 | What it allows                                               |
| -------------------------- | ------------------------------------------------------------ |
| `fs:allow-read-text-file`  | `readTextFile` — command only, **no static scope**           |
| `fs:allow-write-text-file` | `writeTextFile` — command only, **no static scope**          |
| `fs:deny-default`          | Denies the webview-data folders even if a pick lands in them |

The webview holds **no opener permission** at all; see "External links" below.

- **Dialog-picked paths (imports / exports).** Every native open/save dialog goes through
  `app/src/services/nativeDialog.ts`. A real pick makes the dialog plugin add that one path to the fs
  plugin's **runtime** scope, so the follow-up `readTextFile` / `writeTextFile` is allowed — and
  nothing else is. This covers all the flows that read or write a user-chosen file from the
  webview: connection, backup, older password export, theme, grammar, automation, workspace,
  network-tool result, terminal-output, log and cheat-sheet export / import. In the test-bridge
  build the dialog is stubbed and the test-bridge-only `test_allow_dialog_path` command makes the
  same grant (`app/src-tauri/src/commands/test_dialog.rs`); a release build has no command that widens
  the fs scope.
- **Saving a user-chosen file.** `writeTextFile` truncates the target before it writes, so a crash,
  a full disk or a dropped share leaves a partial file over the user's previous one. Backups
  (`save_backup_file`) and the JSON exports — connections, external connection files, themes,
  keyboard shortcuts, workspaces and automations (`save_export_file`) — are therefore saved by the
  backend (`app/src-tauri/src/utils/export_save.rs`): written to a temp file next to the target,
  flushed, read back and checked, then renamed over it. These commands write only a path the save
  dialog granted. Only trivially re-created files still use `writeTextFile`: log, network-tool
  result and terminal-output exports and the cheat sheet. `app/src/services/writeTextFileGuard.test.ts`
  keeps that list.
- **App-owned paths (config, logs, data, the portable `data/` directory).** The webview gets
  **no** fs-plugin access to them at all — no `$APPCONFIG` / `$APPDATA` / `$APPLOG` scope and no
  portable-directory grant. The backend owns those files and the frontend reaches them only through
  typed commands, so a static scope would be pure excess. Portable mode therefore needs no special
  case.
- **Local files in the file browser.** These were never the fs plugin's job: listing, reading,
  writing, copying and renaming go through the `local_*` commands. The byte-based (remote agent)
  copy legs of the local ↔ session engine copy in the backend too
  (`session_upload_local_file` / `session_download_to_local_file`).
- **"Open in File Manager".** The webview has neither `opener:allow-open-path` (which opens
  _any_ path with its default handler — an executable, a script, an app bundle) nor the unscoped
  `reveal_item_in_dir`. The file browser calls `local_open_folder`
  (`app/src-tauri/src/files/open_folder.rs`), which accepts only an existing, absolute local
  **directory** (symlinks judged by their target) and reveals a launching bundle such as
  `Foo.app` or a Windows `name.{CLSID}` shell folder in its parent instead of opening it.

- **External links.** The webview does not call the opener plugin's `openUrl`. The plugin starts the desktop's launcher
  (`xdg-open`) with the app's own environment, and from an AppImage that is the image's private
  `LD_LIBRARY_PATH`, `GTK_*`, `GIO_MODULE_DIR` and `XDG_DATA_DIRS`, which the browser inherited.
  Every link goes through `openExternalUrl` (`app/src/services/openExternalUrl.ts`; untrusted links
  through `safeOpenExternal`, which checks the scheme first) to the `open_external_url` command
  (`app/src-tauri/src/utils/open_external.rs`). The command accepts only `http:`, `https:` and
  `mailto:`, starts the launcher with the host's environment from an AppImage
  (`termihub_core::util::host_env`) and opens the link through the plugin, from Rust, on
  every other install. ESLint and `app/src/services/openExternalUrl.guard.test.ts` fail on any file
  under `app/src/` that names the plugin again.

**Guard.** `app/src/security/capabilityConfig.test.ts` fails on any permission that is not on its
reviewed allow-list, on any static fs scope and on any opener permission; it also rejects a dynamic
import of either plugin. ESLint (`no-restricted-imports` in `.config/eslint.config.js`) allows only
`readTextFile` / `writeTextFile` from the fs plugin and nothing from the opener. The nightly
`tests/system/tests/test_native_dialogs.py` exercises the export / import flows end to end under
this capability.

### CSP source review

Every source, reviewed against the production bundle (`pnpm build`, `dist/assets`):

| Directive / source                   | Decision                   | Evidence                                                                                                                                                                                                     |
| ------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `script-src 'wasm-unsafe-eval'`      | Keep                       | Shiki's `onig.wasm` chunk and `@xterm/addon-image`'s SIXEL decoder instantiate WebAssembly                                                                                                                   |
| `script-src plugin://localhost`      | Keep, **macOS/Linux only** | WebKit form of the `plugin` URI scheme (`app/src-tauri/src/plugin_protocol.rs`); the frontend-plugin sandbox worker `importScripts` from it                                                                  |
| `script-src http://plugin.localhost` | Keep, **Windows only**     | WebView2 form of the same scheme. On WebKit it is an ordinary loopback URL, so listing it there trusted any local server on port 80                                                                          |
| `style-src 'unsafe-inline'`          | **Not granted**            | Runtime `<style>` from xterm, Monaco, sonner and `react-remove-scroll` carry Tauri's per-load nonce (`app/src/security/styleNonce.ts`)                                                                       |
| `style-src-attr 'unsafe-inline'`     | Keep                       | `style="…"` attributes in Monaco's and xterm's generated markup; nonces and hashes cannot cover attributes                                                                                                   |
| `img-src data:`                      | Keep                       | Monaco's stylesheet embeds `data:` SVG/PNG backgrounds                                                                                                                                                       |
| `img-src blob:`                      | Keep                       | `@xterm/addon-image` shows inline images through blob URLs                                                                                                                                                   |
| `font-src data:`                     | **Not granted**            | No shipped font is a `data:` URL; Geist, Meslo and codicon load as bundled files                                                                                                                             |
| `connect-src ipc:`                   | Keep, **macOS/Linux only** | WebKit form of Tauri's IPC protocol: the IPC script fetches `ipc://localhost/<cmd>`                                                                                                                          |
| `connect-src http://ipc.localhost`   | Keep, **Windows only**     | WebView2 form of the IPC protocol (`http://ipc.localhost/<cmd>`). On WebKit it is an ordinary loopback URL                                                                                                   |
| `worker-src` / `child-src blob:`     | **Not granted**            | Every worker loads from a bundled `'self'` file: Monaco's via `MonacoEnvironment.getWorker`, the plugin sandbox via `new URL(…, import.meta.url)`. `child-src 'self'` stays for engines without `worker-src` |

### Native file drag-out (no drag capability granted)

Dragging file-browser rows out to Finder / Explorer / a GTK file manager uses CrabNebula's
[`drag`](https://crates.io/crates/drag) crate (Apache-2.0 OR MIT) — the engine behind
`tauri-plugin-drag` — **directly**, not the plugin. The plugin would add a
`drag:allow-start-drag` capability that lets the webview start an OS drag of any path _or arbitrary
pasteboard data_. Instead the webview only reaches four typed app commands
(`app/src-tauri/src/files/drag_out.rs`, `commands/files.rs`):

- `drag_out_start` accepts **file paths only** (never pasteboard data), each absolute, `..`-free
  and existing, capped at 1000 entries. It grants nothing the webview could not already reach via
  the local file-browser commands, and the drop itself still needs the user's physical gesture.
- `drag_out_create_staging` makes a **private** staging directory (`0700` on Unix; the per-user
  app cache dir on Windows) for remote entries and returns one target path per entry. An entry is
  a list of name segments, so a remote folder tree is laid out in one call — at most 10 000
  entries, 32 levels deep, folders created private up front. Every segment is sanitized to a single
  path component, so a hostile server name such as `../../.bashrc` can never escape it. SFTP / FTP /
  Docker files are then downloaded into those paths through the transfer queue.
- `drag_out_stage_session` stages rows of a **byte-based** session (remote agent), whose files
  are staged by the backend. The webview sends only remote paths and names; the backend reads
  each file (recursing into folders, never following symlinked ones) through the session and
  writes it into a staging directory it creates and owns — the destination is never
  webview-supplied. It is capped at 10 000 entries, 32 levels and 1 GiB (those backends return
  whole files in memory), and a failed staging discards its directory.
- `drag_out_discard_staging` deletes only a directory **this process created** — any other path
  is refused. All of the process's staging directories are removed at app teardown, and ones left
  by a crash are swept (older than 24 h) the next time staging is used.

### Threat-model note

termiHub is a local desktop terminal application; it does not load remote web content into its
webview and has no server-side surface. Against that model, the residual risk from the three
relaxations above is low: `'wasm-unsafe-eval'` does not enable JS `eval`, `'unsafe-inline'` applies
only to inline style attributes (`style-src-attr` — styling, not script execution, and no
selectors), and the fs plugin reaches only paths the user picked in an OS dialog. Each is a
deliberate, documented trade-off.
