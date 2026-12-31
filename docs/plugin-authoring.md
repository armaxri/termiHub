# Authoring termiHub plugins

This guide covers everything a third party needs to build and package a termiHub
plugin: the `.termihub-plugin` package format, the `manifest.json` schema, the
permission and extension-point model, the native-backend ABI (and its important
caveat), and how to produce a validated package with the `package-plugin` script.

> **Status.** The plugin _package format_, _manifest validation_ and the
> _packaging tooling_ described here are implemented, and so are the runtime
> **host/loader** (installing, enabling, and executing plugins — wired in
> `app/src-tauri/src/lib.rs`) and the plugin **management UI**. This document is the
> authoring contract for the shipped host.

The worked examples referenced throughout live under
[`examples/plugins/`](../examples/plugins) — one per extension point:

- [`solarized-night-theme/`](../examples/plugins/solarized-night-theme) — a
  JSON-only theme plugin (no native code).
- [`echo-backend/`](../examples/plugins/echo-backend) — a native terminal-backend
  plugin built against [`termihub-plugin-api`](../crates/plugin-api).
- [`log-highlighter/`](../examples/plugins/log-highlighter) — a JavaScript
  protocol parser that colors `ERROR` / `WARN` in terminal output.
- [`clock-widget/`](../examples/plugins/clock-widget) — a JavaScript status-bar
  widget that shows the local time.

## The package format

A plugin is distributed as a single `.termihub-plugin` file: a ZIP archive with a
fixed layout. Only `manifest.json` is required; every other entry is optional and
depends on which extension points the plugin provides.

```text
my-plugin.termihub-plugin (ZIP)
├── manifest.json           # required — plugin metadata and declarations
├── backend/                # optional — native Rust dynamic library,
│   │                       #   one directory per target triple:
│   ├── x86_64-pc-windows-msvc/my_plugin.dll
│   ├── x86_64-unknown-linux-gnu/libmy_plugin.so
│   └── aarch64-apple-darwin/libmy_plugin.dylib
├── frontend/               # optional — JavaScript/CSS assets
│   ├── index.js            #   frontend entry point
│   └── styles.css          #   styles
├── themes/                 # optional — theme JSON files
│   └── dracula.json
└── README.md               # optional — plugin documentation
```

Constraints enforced on install:

- The whole file must not exceed **50 MB**.
- `manifest.json` must exist at the archive root and pass full validation.
- The manifest's `apiVersion` must be compatible with the host (see
  [API-version compatibility](#api-version-compatibility)).
- A package with a native backend must carry the manifest `libraries` map and a
  library for the installing host's target triple; otherwise the install is
  refused (see [Multi-platform packages](#multi-platform-packages)).

## The manifest

`manifest.json` declares the plugin's identity, the platforms and permissions it
needs, and the extension points it provides. JSON keys are `camelCase`, and
**unknown keys are rejected** — a typo fails validation rather than being
silently ignored.

```json
{
  "id": "k8s-exec",
  "name": "Kubernetes Exec",
  "version": "1.2.0",
  "author": "k8s-contrib",
  "description": "Terminal backend for Kubernetes pod exec sessions",
  "license": "MIT",
  "apiVersion": "1.1",
  "platforms": ["windows", "linux", "macos"],
  "permissions": ["terminal", "network", "filesystem"],
  "filesystemPaths": ["${home}/.kube", "/var/log/k8s-exec", "C:\\ProgramData\\k8s-exec"],
  "connectionPolicy": { "maxConnections": 4, "connectTimeoutMs": 10000 },
  "extensions": {
    "terminalBackend": {
      "connectionType": "k8s-exec",
      "displayName": "Kubernetes Exec",
      "configSchema": {
        "type": "object",
        "properties": { "pod": { "type": "string" } },
        "required": ["pod"]
      }
    }
  },
  "settings": {
    "defaultNamespace": {
      "type": "string",
      "default": "default",
      "description": "Default Kubernetes namespace"
    }
  }
}
```

### Fields

| Field                 | Type     | Required          | Notes                                                                                                                                                                                                                                                               |
| --------------------- | -------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                  | string   | yes               | Stable, filesystem-safe identifier; becomes the install directory name. Must be a slug of lowercase letters, digits and single interior hyphens, 1–64 chars (e.g. `k8s-exec`).                                                                                      |
| `name`                | string   | yes               | Human-readable display name.                                                                                                                                                                                                                                        |
| `version`             | string   | yes               | Plugin [semver](https://semver.org) version. Installing an older version, or a different build of the same one, over an installed copy asks the user to confirm.                                                                                                    |
| `author`              | string   | yes               | Plugin author.                                                                                                                                                                                                                                                      |
| `description`         | string   | yes               | Short description.                                                                                                                                                                                                                                                  |
| `license`             | string   | yes               | SPDX-style license identifier.                                                                                                                                                                                                                                      |
| `apiVersion`          | string   | yes               | Plugin ABI version as canonical `"major.minor"` (currently `"1.1"`; theme/JS-only plugins may keep `"1.0"`); must mirror the native library's ABI — see [API-version compatibility](#api-version-compatibility).                                                    |
| `platforms`           | string[] | yes               | Supported desktop platforms: `windows`, `linux`, `macos`.                                                                                                                                                                                                           |
| `permissions`         | string[] | yes               | Requested capabilities (see below). May be empty.                                                                                                                                                                                                                   |
| `filesystemPaths`     | string[] | with `filesystem` | Folders the plugin may read and write through termiHub: absolute paths, or `${home}/…` / `${config}/…`. Only allowed with the `filesystem` permission, which needs at least one entry here or in `filesystemReadPaths` — see [Filesystem paths](#filesystem-paths). |
| `filesystemReadPaths` | string[] | with `filesystem` | Folders the plugin may only read through termiHub, with the same entry rules as `filesystemPaths`. Every write there is refused — see [Read-only folders](#read-only-folders).                                                                                      |
| `connectionPolicy`    | object   | no                | Limits on the network connections a session opens through termiHub: `maxConnections`, `connectTimeoutMs` and `allowLocalNetwork`. Absent keeps the defaults — see [Connection policy](#connection-policy).                                                          |
| `extensions`          | object   | yes               | Extension points provided; **at least one** required.                                                                                                                                                                                                               |
| `settings`            | object   | no                | User-configurable settings, keyed by setting name.                                                                                                                                                                                                                  |
| `updateUrl`           | string   | no                | HTTPS URL of the plugin's [update document](#updates-and-the-01-distribution-model). Enables "Check for updates"; never installs anything by itself.                                                                                                                |

### Permissions

Permissions are a **closed set** of coarse-grained capabilities. An unknown
permission string fails validation, which is what lets the install-time consent
prompt be exhaustive. Request the minimum a plugin actually needs — a theme
plugin, for instance, needs **none**.

| Permission   | Grants                                                                                    |
| ------------ | ----------------------------------------------------------------------------------------- |
| `terminal`   | Creating and managing terminal sessions.                                                  |
| `network`    | Making outbound network connections.                                                      |
| `filesystem` | Reading and writing files (scoped to declared paths; read-only in `filesystemReadPaths`). |
| `ui`         | Rendering UI components in designated slots.                                              |
| `settings`   | Storing and reading plugin-specific configuration.                                        |

### Filesystem paths

A plugin with the `filesystem` permission reaches files only through termiHub's
capability bridge, and only inside the folders it lists in `filesystemPaths`
(read and write) or [`filesystemReadPaths`](#read-only-folders) (read only).
The install dialog shows every listed folder, so list exactly the folders the
plugin needs. Its own private data folder needs no entry: it is always
available (see the host context's `data_dir`).

Each entry must be:

- **Absolute**, in POSIX form (`/var/log/app`) or Windows form
  (`C:\Logs\app`, `D:/captures`, `\\server\share\folder`), **or** start with
  one of the [placeholders](#home-and-config-placeholders) below. One manifest
  serves every platform, so an entry in another OS's form is accepted but
  grants nothing on this one. A relative path, `~/…`, `C:folder` or `\folder`
  is rejected: it would depend on termiHub's working directory. termiHub does
  not expand `~` or environment variables; use `${home}` instead.
- **Normalised**: no `.` or `..` segments.
- **Literal on Windows**: in a Windows-form entry, no folder name that Windows
  would rewrite or treat specially — a name ending in `.` or a space (`C:\data\.. \x`
  would become `C:\x`), a `:` after the drive (an alternate data stream), one of
  `<>"|?*`, or a reserved device name (`CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`,
  `LPT0`–`LPT9`, also with an extension such as `nul.txt`). These are rejected
  on every platform. POSIX-form entries keep such names, since POSIX takes them
  literally.
- **Below a root**: not `/`, `C:\` or a bare network share
  (`\\server\share`). Windows verbatim and device paths (`\\?\…`, `\\.\…`)
  are rejected.
- **Off the system pseudo-filesystems**: not `/proc`, `/sys` or `/dev`, nor
  anything below them (`/proc/self`, `/dev/fd`, `/dev/shm/…`), in any letter
  case. termiHub opens files for the plugin itself, outside the sandbox, so
  these would expose termiHub's own memory, environment and open files.
- **Non-empty**, with no NUL byte.

An entry that breaks one of these rules fails manifest validation, so the
package does not pack or install. When the plugin loads, termiHub also refuses
an entry that is, or contains, the user's home folder (such as `/Users` or
`/home`), any entry that overlaps termiHub's own config or plugins folder, and
any entry that leads onto a pseudo-filesystem through a symlink.
It also refuses the [protected locations](#protected-locations) below.
The install dialog already lists each such entry with the reason and offers no
install action, and the install itself is refused with the same reason, so such
a plugin is never written to disk. A plugin installed before a folder became
protected fails to load with an error naming the entry. A subfolder of the home folder, such as `/Users/me/captures`,
is fine.

Requests are checked the same way at run time. A relative path is refused, and
so is a path that leaves the declared folders through `..` or a symlink. Only
regular files and folders are served: a named pipe (FIFO), socket or device
file inside a declared folder is refused with a permission error.

#### Read-only folders

A plugin that only reads files, such as logs or captures, lists those folders
in `filesystemReadPaths` instead of `filesystemPaths`:

```json
"permissions": ["terminal", "filesystem"],
"filesystemReadPaths": ["/var/log/app", "${home}/captures"]
```

The plugin can read, stat and list files below a read-only folder. Every
write there (`write_file` in any mode, which also covers creating a file) is
refused with a permission error. A folder may also lie inside a read-write
`filesystemPaths` folder, or contain one: a path is writable when a read-write
folder covers it. The entries follow every rule above, including the
placeholders and the protected locations. Either list satisfies the
`filesystem` permission. The install dialog marks each read-only folder
**Read-only**, and the native trust and the update comparison treat a folder
that changes from read-only to read-write as new access.

Read-only access is enforced by termiHub's capability bridge, the only route
to any declared folder: the plugin's process gets no access to declared
folders at all, read-only or read-write, from the OS sandbox (Seatbelt,
landlock or the AppContainer; see [The plugin sandbox](#the-plugin-sandbox)).

#### Protected locations

Every `filesystemPaths` folder is readable **and writable**. Write access to some
locations lets a plugin run code outside the sandbox, so termiHub refuses an
entry that is, contains or lies inside one of them. A `filesystemReadPaths`
entry is held to the same list, since these locations also hold credentials
and configuration. It compares the entry as
written and with symlinks resolved, and ignores letter case on macOS and
Windows. Where the protected item is a file, such as `~/.bashrc`, any folder
that holds it is refused too.

- **termiHub's install folder**: the folder of the termiHub executable, the
  whole `termiHub.app` bundle on macOS, and the folder holding the AppImage on
  Linux. If the executable is a symlink, both the link's folder and the target's
  folder are protected.
- **Every system**: shell startup files in the home folder (`.bashrc`,
  `.bashrc.d`, `.bash_profile`, `.bash_login`, `.bash_logout`, `.profile`,
  `.zshrc`, `.zshenv`, `.zprofile`, `.zlogin`, `.zlogout`, `.cshrc`, `.tcshrc`,
  `.login`, `.kshrc`, `.mkshrc`), `~/.ssh`, `~/.gitconfig`, `~/.config/fish`,
  `~/.config/git`, `~/.config/powershell`, `~/.local/bin` and `~/bin`.
- **macOS**: `~/Library/LaunchAgents`, `~/Library/LaunchDaemons`,
  `~/Library/Application Support/com.apple.backgroundtaskmanagementagent`,
  `/Library/LaunchAgents`, `/Library/LaunchDaemons`, `/Library/StartupItems`,
  `/System/Library/LaunchAgents`, `/System/Library/LaunchDaemons`, the system
  shell files `/etc/profile`, `/etc/bashrc`, `/etc/zshrc`, `/etc/zprofile`,
  `/etc/zshenv` and `/etc/zlogin`, and the scheduled-job folders
  `/etc/periodic`, `/etc/crontab`, `/usr/lib/cron` and `/var/at`.
- **Linux**: in the config folder (`${config}` and `~/.config`): `autostart`,
  `systemd`, `environment.d`, `fish`, `git` and `powershell`. In the home
  folder: `~/.local/share/systemd`, `.xprofile`, `.xinitrc`, `.xsession`,
  `.xsessionrc` and `.pam_environment`. System-wide: `/etc/profile`,
  `/etc/profile.d`, `/etc/bash.bashrc`, `/etc/bashrc`, `/etc/zsh`,
  `/etc/zshrc`, `/etc/zprofile`, `/etc/zshenv`, `/etc/environment`,
  `/etc/xdg/autostart`, `/etc/systemd`, `/etc/init.d`, `/etc/rc.local`, the cron
  files and folders (`/etc/crontab`, `/etc/anacrontab`, `/etc/cron.*`,
  `/var/spool/cron`), `/etc/ld.so.preload`, `/lib/systemd` and
  `/usr/lib/systemd`. So `/etc` as a whole is refused.
- **Windows**: the Startup folders
  (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` and
  `%ProgramData%\Microsoft\Windows\Start Menu\Programs\StartUp`), the
  PowerShell profile folders `Documents\PowerShell` and
  `Documents\WindowsPowerShell`, and the scheduled-task folders
  `C:\Windows\System32\Tasks` and `C:\Windows\Tasks`. Registry Run keys are
  not files, so a plugin cannot reach them through `filesystemPaths`.

A folder beside a protected one stays allowed: `~/Library/Logs/app`,
`~/.config/k8s-exec`, `/var/log/app` and `C:\ProgramData\k8s-exec` are fine.

#### Home and config placeholders

To name a folder inside the user's home or config folder portably, start the
entry with a placeholder. termiHub replaces it with the folder of the user
running termiHub when the plugin loads (never when it is packed):

| Placeholder | Resolves to                                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `${home}`   | The home folder: `$HOME`; `%USERPROFILE%` on Windows.                                                                                     |
| `${config}` | The per-user config folder: `$XDG_CONFIG_HOME` or `~/.config` on Linux, `~/Library/Application Support` on macOS, `%APPDATA%` on Windows. |

So `${home}/.kube` is `/home/alice/.kube` on Linux, `/Users/alice/.kube` on
macOS and `C:\Users\alice\.kube` on Windows. The rules:

- **Only `${home}` and `${config}` exist**, exactly as written. Any other
  `${…}` (`${HOME}`, `${env}`, …) fails validation; it is never kept as a
  literal folder name.
- **The placeholder comes first**, followed by `/` and at least one folder:
  `${home}/.kube`. A placeholder later in the entry (`/data/${home}`) is
  rejected, and so is a bare `${home}` (the whole home folder) or `${config}`
  (which holds termiHub's own settings).
- **Separate folders with `/`**, on every platform. After the placeholder, `\`,
  `:`, `.` and `..` segments are rejected, and so is any folder name a
  Windows-form entry may not use (see **Literal on Windows** above), because
  the placeholder may resolve to a Windows folder.
- **The resolved folder is checked like any other entry**: it must be
  absolute and below a root, may not contain the home folder or overlap
  termiHub's own folders (`${home}/.config` on Linux is refused for that
  reason), and may not leave the placeholder's folder through a symlink
  (`~/.kube` being a symlink to `/etc` fails the load). If this computer has
  no such folder, the plugin fails to load rather than guessing.

The install dialog and the plugin's access summary show the declared entry
and the folder it resolves to (`${home}/.kube → /Users/alice/.kube`). A native
plugin's trust is bound to the **resolved** folder: if the placeholder later
resolves somewhere else (a different home or config folder), termiHub asks for
trust again before loading it.

### Connection policy

The optional `connectionPolicy` object bounds the network connections a plugin
session opens through termiHub's capability bridge (`open_connection`, which
needs the `network` permission). Every field is optional; an absent field, or
an absent object, keeps termiHub's default. Unknown keys are rejected.

| Field               | Type    | Default | Allowed      | Notes                                                                                                                                          |
| ------------------- | ------- | ------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `maxConnections`    | integer | `8`     | `1`–`256`    | How many connections one session may hold open at once. The next `open_connection` is refused with `ResourceLimit` until the plugin drops one. |
| `connectTimeoutMs`  | integer | `30000` | `1`–`600000` | How long, in milliseconds, termiHub waits for each connection to be established before it gives up and returns `Io`.                           |
| `allowLocalNetwork` | boolean | `false` | —            | Lets the plugin reach this computer (`localhost`) and private networks. See [Reachable addresses](#reachable-addresses).                       |

A value outside its range fails manifest validation with an error naming the
field, the value, and the allowed range, for example
`connectionPolicy.connectTimeoutMs must be between 1 and 600000 (got 0)`. Both
`0` values are refused because they make the plugin unusable: a `0` timeout
fails every connect, and a `0` connection limit refuses every
`open_connection`. A plugin that opens no connections should leave out the
`network` permission instead. The upper bounds keep one session from holding
hundreds of sockets or waiting on an unreachable host for more than ten minutes.

The same check runs every time termiHub reads an installed plugin, not only at
install. A plugin installed before these limits existed, with a value now out of
range, is refused with the same error and never started. Ship an update with
valid limits.

```json
"connectionPolicy": { "maxConnections": 2, "connectTimeoutMs": 5000 }
```

The limits apply to each session separately, not to the plugin as a whole.
They are part of the access the user approves when trusting a native plugin, so
changing them in an update asks the user to trust the plugin again.

#### Reachable addresses

termiHub resolves the host of every `open_connection` once and connects only to
addresses it allows, so a name cannot switch to a refused address between the
check and the connection. The same rules guard the HTTP monitor.

| Addresses                                                                                      | Reachable                     |
| ---------------------------------------------------------------------------------------------- | ----------------------------- |
| Public internet addresses                                                                      | Always                        |
| This computer: `127.0.0.0/8`, `::1`                                                            | Only with `allowLocalNetwork` |
| Private networks: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, `fc00::/7` | Only with `allowLocalNetwork` |
| Link-local `169.254.0.0/16` and `fe80::/10`, `0.0.0.0/8`, `::`, `255.255.255.255`              | Never                         |
| Cloud metadata: `169.254.169.254`, `100.100.100.200`, `fd00:ec2::254`                          | Never                         |

An IPv4 address written in IPv4-mapped (`::ffff:a.b.c.d`) or NAT64
(`64:ff9b::a.b.c.d`) form follows the rule for the IPv4 address. A host that
resolves only to refused addresses is refused with `PermissionDenied`, and the
refusal shows up in termiHub like any other denied request.

Set `allowLocalNetwork` only when the plugin really talks to services on the
user's machine or LAN. termiHub shows the setting in the plugin's access
summary, so users see it before they trust the plugin:

```json
"connectionPolicy": { "allowLocalNetwork": true }
```

### Settings

Each entry under `settings` describes one user-configurable value:

| Field         | Type                              | Notes                                          |
| ------------- | --------------------------------- | ---------------------------------------------- |
| `type`        | `string` \| `number` \| `boolean` | The setting's primitive type.                  |
| `default`     | any                               | Default applied when the user has not set one. |
| `description` | string                            | Shown in the settings UI.                      |
| `enum`        | string[]                          | Optional closed set of allowed string values.  |

### API-version compatibility

termiHub has **one** plugin version number: the native plugin **ABI version**,
`major.minor`, currently **1.1** (frozen at 1.0, append-only since — see
[ABI 1.x and the compatibility promise](#abi-1x-and-the-compatibility-promise)).
The manifest's `apiVersion` is a checked **mirror** of it, never an independent
number:

- It must be written as canonical `"major.minor"` (`"1.0"`, not `"1"`).
- It is checked on install and on every start with the ABI rule: **major versions
  must match, and the plugin's minor must not exceed the host's.** An
  incompatible version is reported as its own distinct outcome (the plugin is
  shown as _incompatible_ and auto-disabled) rather than as a malformed package.
- For a plugin with a native `terminalBackend`, the loader additionally requires
  `apiVersion` to **equal** the ABI version the library itself exports. A package
  whose manifest and library disagree is refused with an error naming both —
  and the packager already refuses to build it (see
  [Packaging → The ABI check](#the-abi-check)).

Theme / JS-only plugins have no library, so for them `apiVersion` is checked
against the host with the same rule and nothing else.

## Extension points

A plugin declares one or more extension points under `extensions`. At least one
is required.

```mermaid
flowchart TD
    M[manifest.json<br/>extensions] --> TB[terminalBackend<br/>native Rust cdylib]
    M --> PP[protocolParser<br/>JS output filter]
    M --> TH[theme<br/>JSON color themes]
    M --> SW[statusBarWidget<br/>JS status-bar widget]
```

### `terminalBackend`

Registers a new connection type backed by a native dynamic library (see
[Native backends](#native-backends-and-the-abi)).

> **Default-off, trusted per plugin.** A native backend runs native code, even
> though it runs in its own [sandboxed process](#the-plugin-sandbox), so it does not
> load just because it is installed and enabled. The user must turn on **Settings → Plugins → Native
> Plugins** _and_ explicitly trust the plugin there. The trust
> acknowledgement is bound to a SHA-256 hash of the library file **and** to the
> access the user approved: the manifest's `permissions`, its `filesystemPaths`
> and `filesystemReadPaths` (normalised, so `/data/app/` and `/data/app` are the
> same folder) and its
> `connectionPolicy`. Rebuilding or replacing the library, or shipping a
> manifest that asks for different access, requires trusting the plugin again.
> This includes an update that only narrows access: the host requires an exact
> match, so what the user approved is always exactly what the plugin gets.
> Uninstalling a plugin also removes its trust acknowledgement. Until both
> conditions hold, the host refuses to load the backend, and the Settings row
> shows the plugin as needing re-approval, with the access that was added.

| Field            | Notes                                                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connectionType` | The connection type this backend registers: 1–64 characters of letters, digits, `.`, `_` or `-` (no `:`).                                                |
| `displayName`    | Name shown in the connection-type selector.                                                                                                              |
| `configSchema`   | JSON Schema describing the backend's connection config. The host renders a form from it and hands the resulting JSON to the backend at session creation. |
| `libraries`      | Optional. Target triple → library path under `backend/`, for [multi-platform packages](#multi-platform-packages). Generated by the packer.               |

#### Secret config fields

Mark every secret in your `configSchema` — a password, token or passphrase — as a
`string` property with `"format": "password"` or the standard JSON Schema
`"writeOnly": true`, under any key:

```json
"apiToken": { "type": "string", "title": "API token", "writeOnly": true }
```

The host renders the field masked and treats it as a secret: it keeps the value
with the saved passwords, never writes it to `connections.json`, an external
connection file, an export or a backup, and puts it back into the config your
backend receives at session creation. A secret you do not mark is stored in
plain text like any other setting.

#### Connection type ids

The host registers your backend under a **stable, namespaced id** derived only
from your manifest:

```text
plugin:<plugin id>:<connectionType>      e.g.  plugin:k8s-exec:k8s-exec
```

This is the `type` a user's saved connections, session history and workspaces
store for your backend. It never depends on load order or on which other plugins
are installed, so:

- two plugins declaring the same `connectionType` never collide — each keeps its
  own id;
- a plugin can never shadow a built-in type (`ssh`, `local`, …), and a future
  built-in of the same name can never take over your users' connections;
- saved connections keep resolving to your plugin across restarts.

Consequently, **changing your plugin `id` or `connectionType` in an update
orphans every connection users saved against the old id** — treat both as
permanent once published. (A connection whose plugin is missing is kept, not
deleted — the sidebar marks it with a badge naming your plugin and why it is
unavailable (not installed, disabled, or not trusted), and connecting is refused
with the same message; it works again once the plugin is installed and
enabled.) If two types share a
`displayName`, the selector suffixes the later one with your plugin `name`.

Connections saved before this scheme (when the first plugin to load got the
bare `connectionType` and later ones `<connectionType>-<plugin id>`) are
migrated to the namespaced id automatically when termiHub loads them — including
connections in external connection files and in imported connection and
workspace exports.

### `theme`

Bundles one or more color themes as JSON files under `themes/`.

```json
"theme": {
  "themes": [
    { "id": "solarized-night", "name": "Solarized Night", "file": "solarized-night.json" }
  ]
}
```

Each entry's `file` names a JSON file inside the package's `themes/` directory.
The theme file uses termiHub's portable theme format (`$schema`
`termihub-theme-v1`): a `colorScheme` (`dark` or `light`) and a `colors` map of
theme tokens. The theme's id and display name come from the manifest entry, not
from the file.

Unlike a theme a user imports, a plugin theme is **complete**: it must set every
color token in `app/src/themes/colorTokens.ts` to a non-empty string. There is no
inheritance from a base theme. Only these tokens may be left out:

- `borderInput`, `colorNotice`, `broadcastAccent`, `macroAccent` take the value
  of the built-in Dark or Light theme, matching `colorScheme`;
- `textOnAccent`, `textMutedOnSelection`, `textSecondaryOnSelection` are derived
  from your colors for readable contrast.

A file with a missing token, invalid JSON or another `$schema` value is skipped
and the error is logged; the plugin's other themes still load. See
[`solarized-night.json`](../examples/plugins/solarized-night-theme/themes/solarized-night.json)
for a complete example.

Plugin themes appear in the theme selector under a **Plugins** separator. The
stored setting is `plugin:<pluginId>:<themeId>`. A theme whose name matches a
built-in theme is shown with the plugin's name as a prefix, since built-in
themes keep their names. When the plugin is disabled or uninstalled, a user who
had selected its theme gets the Dark theme.

The terminal keeps text readable: it enforces a 3:1 minimum contrast between
each glyph and the background of its own cell, at render time (xterm.js
`minimumContrastRatio`). Only the text colour of a cell that falls below 3:1 is
adjusted; your theme's colours are never rewritten. ANSI colours are therefore
used exactly as you ship them for backgrounds — so `ansiBlack` can equal
`terminalBg`, and powerline segments or TUI panels painted in ANSI black blend
into the terminal. Any pair that already reaches 3:1 renders exactly as
authored. Powerline and box-drawing glyphs are exempt, and dim text is held to
half the ratio.

### `protocolParser` and `statusBarWidget`

JavaScript extension points (`protocolParser` transforms terminal output;
`statusBarWidget` renders a widget into the status bar). Each names a JS
`entryPoint` inside the package's `frontend/` directory. These are validated for
presence and executed by the shipped frontend plugin host — `protocolParser` and
`statusBarWidget` run in the plugin sandbox (`app/src/plugins/sandbox/`) and render
into the app (e.g. the status bar via `PluginStatusBarWidgets`).

Both run in a sandboxed Web Worker (no DOM, no `window`, no Tauri IPC). The
entry point is wrapped so that `termihub` is the plugin's own API instance:

```js
termihub.registerProtocolParser({
  id: "log-highlighter",
  name: "Log Highlighter",
  // Return the rewritten chunk, or null to pass it through byte-exact.
  transform: (data, sessionId) => (data.includes("ERROR") ? highlight(data) : null),
});

termihub.registerStatusBarWidget({
  id: "clock-widget",
  position: "right",
  // No DOM in the sandbox: return a declarative node the host builds safely.
  render: () => ({ tag: "span", text: "09:05" }),
  dispose: () => clearInterval(timer),
});
```

A widget updates by registering again under the same `id`; `dispose()` runs when
the plugin is disabled or uninstalled. The two samples,
[`log-highlighter`](../examples/plugins/log-highlighter) and
[`clock-widget`](../examples/plugins/clock-widget), are complete, commented
references; `app/src/plugins/examplePlugins.test.ts` loads both through the sandbox
runtime exactly as the app does.

> **Experimental, default-off gate.** Frontend (JavaScript) plugins are only
> weakly isolated, and the manifest `permissions` are not enforced on them. Their
> code therefore only runs when the user turns on **Settings → Plugins → Enable
> frontend (JavaScript) plugins**, which is off by default. With the
> gate off, `protocolParser` and `statusBarWidget` entries are installed but never
> loaded, and turning it off tears down running frontend plugins immediately.
> Theme-only and native-backend plugins are unaffected by this setting. The
> install and update dialog says so too: a plugin with either entry point gets a
> "JavaScript — weakly isolated" warning, and its permission list is headed
> "What it says it uses", because the list does not limit its code.

## Native backends and the ABI

A native terminal backend is a Rust `cdylib` that depends on the
[`termihub-plugin-api`](../crates/plugin-api) crate — the **stable ABI contract**
compiled into both the host and every plugin. Implement the
`PluginTerminalBackend` trait for your session type and export four
`extern "C"` symbols:

| Symbol                           | Purpose                                      |
| -------------------------------- | -------------------------------------------- |
| `termihub_plugin_abi_version`    | ABI version the plugin was built against.    |
| `termihub_plugin_init`           | Fills in the plugin's `PluginInfo` metadata. |
| `termihub_plugin_create_backend` | Builds a session backend from JSON config.   |
| `termihub_plugin_shutdown`       | Process-wide cleanup before unload.          |

```mermaid
sequenceDiagram
    participant Host
    participant Lib as plugin cdylib
    Host->>Lib: termihub_plugin_abi_version()
    Note over Host: refuse: other major, newer minor,<br/>or manifest apiVersion ≠ library ABI
    Host->>Lib: termihub_plugin_init(&mut PluginInfo)
    Note over Host: refuse if PluginInfo ABI ≠ exported ABI,<br/>or the build toolchain ≠ the host's (ABI 1.1)
    Host->>Lib: termihub_plugin_create_backend(config + host context, output, bridge) -> PluginBackend
    loop session
        Host->>Lib: write_input / resize
        Lib-->>Host: output.send(bytes)
    end
    Host->>Lib: close / destroy
    Host->>Lib: termihub_plugin_shutdown()
```

[`echo-backend/src/lib.rs`](../examples/plugins/echo-backend/src/lib.rs) is a
complete, tested implementation of all four symbols. It exports
`termihub_plugin_abi_version` with one line,
`termihub_plugin_api::export_plugin_abi_version!();`, which returns
`CURRENT_PLUGIN_ABI_VERSION.to_packed()` (the version packed into a `u32` as
`major << 16 | minor`) **and** embeds a readable copy of it (the ABI marker) that
the packager checks against your manifest. `PluginInfo::new` fills in the same
value — plus, from ABI 1.1, the build toolchain (see
[below](#the-toolchain-rule-abi-11)).

### What plugin backends can and cannot do in 0.1

A native backend in termiHub 0.1 is **terminal-only** (maintainer decision
2026-09-27). Your connection type gets a full interactive terminal
session and nothing else:

| Surface                                            | Plugin backend in 0.1 | Notes                                                                 |
| -------------------------------------------------- | --------------------- | --------------------------------------------------------------------- |
| Interactive terminal (input, output, resize)       | Yes                   | The whole `PluginTerminalBackend` contract.                           |
| Settings form from `configSchema`                  | Yes                   | See [`terminalBackend`](#terminalbackend).                            |
| Host capability bridge (network, filesystem)       | Yes                   | Scoped to the permissions the user granted.                           |
| File browser (SFTP-style sidebar, transfers)       | No                    | The sidebar file browser is never offered for a plugin connection.    |
| System monitoring (status-bar CPU/memory/disk)     | No                    | The monitoring widget stays hidden for a plugin connection.           |
| Graphical / remote-desktop canvas                  | No                    | Plugin tabs always open as terminal tabs.                             |
| Auto-reconnect after a drop                        | No                    | A dropped plugin session ends; the user can reconnect it manually.    |
| Background sessions (reattach across app restarts) | No                    | Plugin sessions cannot run in the background.                         |
| Port forwarding / tunnels                          | No                    | A plugin connection cannot be used as a tunnel's transport.           |
| Hosting on a remote agent                          | No                    | Plugins load only in the desktop app; agents do not run plugin types. |

The host enforces this rather than trusting the plugin: every plugin connection
type reports terminal-only capabilities (`terminal` and `resize` on; `fileBrowser`,
`monitoring`, `graphical`, `persistent` and `tunneling` off), and the app derives
which panels to offer from those capabilities. A field named `autoReconnect` in
your own `configSchema` is just a setting passed to your backend — it does not
opt your type into the host's reconnect.

**How this can grow.** The ABI is frozen at 1.x and only grows by appending (see
[below](#abi-1x-and-the-compatibility-promise) and ADR-15 in
[`architecture.md`](architecture.md)). Extra surfaces would arrive as **opt-in
capability tables** in a later minor — for example a `PluginFileBrowserVTable` or a
`PluginMonitoringVTable` a plugin exports only if it implements them. Existing
plugins keep loading unchanged and simply keep the terminal-only ceiling. No such
table exists in 0.1; do not design your plugin around one.

### ABI 1.x and the compatibility promise

The current ABI is **1.1**: ABI 1.1 adds the toolchain record and the host
context to 1.0, and new minors only ever append. A
host at ABI `H.h` loads a plugin built for ABI `P.p` only when `P == H` and
`p <= h`:

```mermaid
flowchart TD
    A[plugin ABI P.p, host ABI H.h] --> B{P == H?}
    B -- no --> R1["refused: major P is not supported<br/>(rebuild the plugin, or update termiHub)"]
    B -- yes --> C{p <= h?}
    C -- no --> R2["refused: plugin built for ABI P.p,<br/>this termiHub supports H.h — update termiHub"]
    C -- yes --> L[loads]
```

So a plugin keeps loading across termiHub updates for the whole 1.x line, and a
plugin built for a newer minor is refused with a clear "update termiHub" instead
of misbehaving. Plugins built before the freeze (which exported a bare counter,
`1`–`4`) read as ABI `0.x` and are refused as an unsupported major — rebuild them.

**What a minor may add** (older-minor plugins keep working):

- a callback appended to a **host-owned** table — the capability-bridge vtable
  (`PluginHostBridgeVTable`) or the mediated-stream vtable;
- a field appended to a **host-allocated** struct the host passes by pointer or
  as an out-parameter (`PluginSessionConfig`, `PluginInfo`) — the host reads an
  appended field only when the plugin's ABI supports that minor;
- a new, **optional exported symbol** for new plugin-provided behavior — the host
  resolves it only when the plugin's minor includes it;
- a new `PluginStatus` variant — the host never hands it to a plugin built for an
  older minor (it is downgraded to `Other`).

**What counts as breaking** (needs a new **major**, i.e. every plugin must be
rebuilt): reordering, removing, retyping or resizing an existing field, variant
or symbol; changing its meaning; or growing a struct that is passed **by value**
or owned by the plugin (`PluginBackend`, `PluginBackendVTable`,
`PluginOutputSender`, `PluginHostBridge`, `PluginTcpStream`, `PluginFileMetadata`,
the `Ffi*` carriers). `crates/plugin-api/tests/abi_layout.rs` pins the 1.0 layout so an
accidental break fails CI.

### The toolchain rule (ABI 1.1)

Every type at the boundary is `#[repr(C)]`, but the host's panic containment
and FFI assumptions are validated only for the **exact compiler it was built
with**. So from ABI 1.1 a plugin reports its build toolchain in `PluginInfo`
— `rustc` (`"<release> (<commit-hash>)"`, captured by the SDK's build script)
and `panic_strategy` — and the host loads it **only if both match its own
exactly**:

| Plugin vs host                                         | Outcome                                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| same rustc release **and** commit, same panic strategy | loads                                                                                |
| different rustc (even a patch release)                 | refused, naming both toolchains                                                      |
| built with `panic = "abort"` (host unwinds)            | refused                                                                              |
| claims ABI 1.1 but reports no/garbled toolchain        | refused (fail closed)                                                                |
| built for ABI 1.0 (no toolchain record)                | refused, unless the user explicitly accepts an unverified toolchain when trusting it |

`PluginInfo::new` fills the record in automatically — you only have to **build
with the right compiler**. termiHub releases are built with the Rust version in
[`.github/rust-version`](../.github/rust-version) (currently the one CI pins);
build your plugin with exactly that toolchain (`--toolchain release` in the
packaging script, below) and keep the default `panic = "unwind"`. For a local
host you built yourself, use the same toolchain that built it.

A plugin built for ABI **1.0** predates the record, so termiHub cannot verify
it. It still loads and behaves exactly as before — but only after the user,
when trusting it under **Settings → Plugins → Native plugins**, explicitly
accepts the unverified toolchain (the row explains the risk). Rebuild such a
plugin for 1.1 to drop that step. See ADR-15 in
[architecture.md](architecture.md) for the rationale.

### The host context (ABI 1.1)

From ABI 1.1, `termihub_plugin_create_backend` also receives a **host
context**. Read it — only from a plugin built for 1.1 or later, i.e. every
plugin built against the current SDK — with `(*config).context()`, which
returns an owned `HostContext`:

| Field                      | What it is                                                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host_version`             | The termiHub version (e.g. `"0.1.0"`).                                                                                                                                                                  |
| `data_dir`                 | A private directory the host created for this plugin (`<plugins>/.data/<id>`, user-only permissions). Shared by all sessions, kept across updates, removed on uninstall.                                |
| `services.log(level, msg)` | Log into termiHub's Log Viewer and log file under the `plugin` target, tagged `[<plugin id>]`. Messages over 8 KiB are truncated; control characters are replaced. Rate-limited per plugin (see below). |
| `services.is_cancelled()`  | A sticky flag the host sets when the session is torn down (before `close`) or the plugin is disabled/unloaded. Poll it in worker loops and stop when it flips.                                          |

**Log rate limit.** The host rate-limits each plugin's log lines with a token
bucket shared by all of the plugin's sessions: a **burst of 100 lines**, then
**20 lines per second** sustained. Lines over the limit are dropped, and
`services.log` still returns `Ok` for them — a dropped line is not an error
your plugin should handle. The host instead logs one warning,
`[<plugin id>] N log lines suppressed (host log rate limit exceeded)`, per
suppression window (at most once per second, on your plugin's next log call
or when it is unloaded). The limits are host policy and may be tuned; log
diagnostics, not per-byte traffic.

The plugin-level settings are **not** duplicated in the context: they stay in
`PluginSessionConfig::settings_json` (ABI 1.0).

`PluginHostServices` is reference-counted by the host: keep it (or clones of it)
in your backend and worker threads for as long as you need; every call stays
safe even after the session ends. The context struct and its strings are only
borrowed for the `create_backend` call — `context()` copies them for you.

```rust
let ctx = unsafe { (*config).context() }; // Option<HostContext>
if let Some(ctx) = &ctx {
    ctx.services.info("session starting");
}
// …spawn a reader thread that checks ctx.services.is_cancelled()…
```

A plugin built for ABI 1.0 never receives a context (nor a data directory)
and must not read it.

### The plugin sandbox

termiHub never loads a native backend into its own process. Each enabled native
plugin runs in its own helper process, `termihub-plugin-runner`, which ships with
termiHub and is checked against a digest built into the app before it starts. The
runner loads your unchanged library and speaks the same 1.x ABI to it, so your
plugin needs no rebuild and no code change: the ABI is not bumped. Before any of
your code is mapped, the runner is confined by the operating system:

| OS      | Confinement                                                                                                                              |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Linux   | `no_new_privs`, landlock (files; TCP on Linux 6.7+), a seccomp filter, and a private user + network namespace where the system allows it |
| macOS   | A Seatbelt profile the runner applies to itself                                                                                          |
| Windows | A per-plugin Less-Privileged AppContainer with no capabilities, inside a job object                                                      |

**What your plugin may do directly:**

- read its install folder, the system libraries and the system's TLS trust
  store (on Windows a read-only snapshot of it, see
  [TLS and certificate roots](#tls-and-certificate-roots));
- read and write its private data folder (`<plugins>/.data/<id>`, the
  `data_dir` of the [host context](#the-host-context-abi-11)). `HOME` and
  `TMPDIR` point inside it (on Windows also `TMP`, `TEMP` and `USERPROFILE`), so
  temporary files land where the plugin may write. A plugin built for ABI 1.0
  has no data folder and so can write nowhere;
- talk to termiHub over its terminal I/O and the capability bridge.

**What fails:**

- **Files outside those folders.** Direct `std::fs` access to anything else
  (your home folder, `~/.ssh`, termiHub's configuration) fails with a permission
  error. Paths are matched after symlinks are resolved, so use the data folder
  path termiHub hands you.
- **Network sockets of your own.** Direct `std::net` use fails: `socket` /
  `connect` / `bind` return `EPERM` on Linux, the network is denied on macOS,
  and on Windows Winsock cannot start inside the AppContainer, so `std::net`
  panics on first use. Reach the network only through the bridge.
- **Starting programs.** `fork`, `exec` and `std::process::Command` fail (on
  Windows with `ERROR_CHILD_PROCESS_BLOCKED`); on Linux `execve`, `ptrace`,
  mounts, `io_uring` and similar escape primitives end the runner.
- **Devices, the clipboard, the GUI and the SSH agent.** None are reachable.
- **Watching files and other processes.** inotify fails with `ENOSYS` on Linux,
  so a file-watching library must fall back to polling its data folder. Other
  processes' information (the process list, their arguments, environment and
  memory) is not reachable on any OS.

**Use the capability bridge** for everything your declared
[permissions](#permissions) grant. `open_connection` needs `network`;
`read_file`, `write_file`, `stat_path` and `list_dir` need `filesystem` and a
path inside the declared roots. termiHub checks each request against the
permissions, the path scope and the connection policy (including the
[reachable addresses](#reachable-addresses)), then performs it. For an
approved `open_connection` termiHub connects and hands your plugin the connected
socket, which works normally; use it only through the stream the bridge returns
(its `Read` / `Write`), never by converting it to a `std::net` socket. Large
`read_file` / `write_file` calls move in 512 KiB pieces, so a `write_file` larger
than that is not atomic. A large `list_dir` arrives in pages taken from one
snapshot of the directory and is returned whole; a directory of more than
1,048,576 entries (or 16 MiB of names) is refused with `ResourceLimit`. Refusals
return `PermissionDenied` (or `ResourceLimit`).

#### TLS and certificate roots

The bridge hands your plugin a plain connected socket, so TLS happens inside
the sandbox and your plugin verifies the server certificate itself. Use the
operating system's roots, so the user's corporate or self-signed CAs work too
— do not bundle `webpki-roots` as the only source, and never disable
verification:

| OS      | What the sandbox allows                                                                                                                                                                                                                                                                                              | Load roots with                                                                           |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Linux   | Read-only: the distribution CA bundles and hashed folders (`/etc/ssl/certs`, `/etc/ssl/cert.pem`, `/etc/pki/tls/certs`, `/etc/pki/ca-trust/extracted`, `/etc/ca-certificates`, `/usr/share/ca-certificates`, `/usr/local/share/ca-certificates`, `/var/lib/ca-certificates`) and the OpenSSL / crypto-policies files | `rustls-native-certs`, `rustls-platform-verifier`, or OpenSSL's default verify paths      |
| macOS   | The platform verifier: `SecTrustEvaluateWithError` reaches the per-user trust daemon (`trustd`), which applies the system, admin and user trust settings. Read-only: `/etc/ssl/cert.pem` (the system roots only)                                                                                                     | `rustls-platform-verifier`, `native-tls`, or `security-framework`'s `SecTrust` evaluation |
| Windows | A read-only snapshot of the system roots, written by termiHub before each start and named by `SSL_CERT_FILE`. The system certificate stores and the CryptoAPI chain engine stay denied inside the Less-Privileged AppContainer, so the platform verifier does not work                                               | `rustls-native-certs` (reads `SSL_CERT_FILE`), or OpenSSL with `SSL_CERT_FILE`            |

On Windows the sandbox was probed directly (#4606): `CertOpenSystemStore("ROOT")`,
the local-machine `ROOT` store and `CertGetCertificateChain` all fail with
`ERROR_ACCESS_DENIED` inside the Less-Privileged AppContainer. The
`lpacCryptoServices` capability does not change that, and `registryRead` would
also open `HKCU\Software` (other applications' saved sessions), so termiHub
grants neither. Instead, termiHub (outside the sandbox) exports the system roots
into a PEM file before every start of your plugin (#4811), grants your plugin
read access to it and sets `SSL_CERT_FILE` to its path:

- **What it holds:** the certificates of the current-user and local-machine
  `ROOT` and `AuthRoot` stores that are valid for server authentication and not
  expired, minus everything in the `Disallowed` stores (matched by certificate
  or by public key). Public certificates only; intermediates (the `CA` store)
  are not included, since every certificate in the file becomes a trust anchor.
- **Where:** `<plugins>/.tls-roots/<id>/system-roots.pem`, outside your data
  folder. Your plugin can read it but not change it or add files next to it.
- **How to use it:** call `rustls_native_certs::load_native_certs()` — it reads
  `SSL_CERT_FILE` instead of the system store — and add the certificates to a
  `rustls::RootCertStore`. OpenSSL-based code honours `SSL_CERT_FILE` too.
  `rustls-platform-verifier`, `native-tls` (SChannel) and `webpki-roots`-only
  setups do not use it; the first two fail inside the sandbox.
- **Freshness:** a root the user adds takes effect at the next start of your
  plugin (re-enabling it, an idle restart, or restarting termiHub). Roots that
  Windows has not downloaded yet (automatic root update fetches some on first
  use) are not in the file.

If the export fails, your plugin starts without `SSL_CERT_FILE` and termiHub
logs a warning; `load_native_certs()` then reports an error.

On macOS, enumerating the trust anchors (`SecTrustCopyAnchorCertificates`,
`SecTrustSettingsCopyCertificates`, which `rustls-native-certs` uses) needs the
keychain, which stays closed: it fails inside the sandbox, so evaluate trust
with the platform verifier instead. Reading the CA store reveals which roots the
user trusts (for example a company CA); nothing else under `/etc` is readable.

**Limits and crashes.** A crash, hang or runaway allocation ends only your
plugin's sessions, never termiHub. The runner is limited to 512 MiB of address
space on Linux (a 1 GiB resident-size cap on macOS, 512 MiB of committed memory
on Windows), 256 open descriptors (not on Windows) and no child processes. It
must answer the host's ping within 10 s, so do not block `write_input` /
`resize` / `close` for long. Three crashes are restarted; the fourth within 10
minutes switches the plugin off ("Switched off after 3 crashes") until the user
switches it on again from its page in Plugins, which also shows the last exit
reason (such as the signal) so the user can judge whether to.

**Linux details.** System calls outside the allow-list fail with `ENOSYS`. Each
refused `socket` / `connect` / `bind`-style call is reported to termiHub's log as
`Denied{syscall}` (at most one line per call per second) through a `SIGSYS`
handler the runner owns: do not block `SIGSYS` in your threads (a refused call on
such a thread ends the runner), and installing your own `SIGSYS` handler fails
with `EPERM`. inotify calls answer `ENOSYS`. The user, network and mount
namespace (no network interface up; your uid and gid stay the same; the home
folder replaced by an empty read-only folder in which only your install and
data folders exist, so other files there cannot even be `stat`ed) is skipped
where the system does not allow unprivileged user namespaces, without changing
the isolation level. Without it, landlock still stops your plugin from opening
files outside its folders, but not from reading their metadata (`stat`,
`readlink`, `access`) — so do not rely on file metadata outside your folders
either way. The working directory is your data folder (or `/` without one).

**macOS details.** Of the system values (`sysctl`), only the CPU, memory, page
size, CPU-feature (`hw.optional.*`) and OS version / host name values a runtime
needs are readable (`kern.proc.*`, `kern.procargs2`, boot time and hardware
identifiers are not). Information about other processes (`proc_pidinfo`,
`proc_listallpids`, …) is denied. The one Mach service your plugin can reach is
the certificate trust daemon.

**Reduced isolation.** If a layer is unavailable — mostly a Linux kernel without
landlock (older than 5.13), which still gets the system-call filter but no file
confinement — termiHub reports reduced isolation and loads the plugin only after
the user accepts it for that exact build (Settings → Plugins → _Load with reduced
isolation…_). Where the namespace layer works, the masked home folder keeps the
user's files out of reach even then. Where it does not, and Yama does not restrict
`ptrace` either (`kernel.yama.ptrace_scope` 0, or no Yama), the plugin could
write into the memory of termiHub or another of the user's programs through
`/proc`, so termiHub refuses to start it: the sandbox setup fails. If the sandbox cannot be set up at all, the plugin does not load:
there is no fallback to running it without a sandbox, and no setting to turn the
sandbox off.

**What users see.** Settings → Plugins shows each plugin's isolation, process
status and access summary (on Linux, the warning and the files chip say exactly
which of the user's files stay reachable in the current configuration); a crash ends the plugin's sessions with an overlay
that names the cause, and a refused bridge request shows a rate-limited toast
plus a Log Viewer entry.

The sandbox limits what a plugin can reach, not what it draws in its own
terminal, so native plugins stay default-off and each one still needs the
user's trust acknowledgement, bound to the library hash and the approved access. The design is ADR-19 in
[`architecture.md`](architecture.md).

### The SDK is internal for 0.1

`termihub-plugin-api` is **not published** (it stays `publish = false`) for the
0.1 release. The ABI above is frozen, but the SDK crate that implements it is
only obtainable by building inside this repository — as the in-repo example and
test fixture do, via a `path` dependency. Treat native-plugin authoring as
**internal** for 0.1: there is no supported `crates.io` or `git`+`tag`
dependency line yet, and publishing the SDK (with its version tied to the ABI
major/minor) is a later decision. Theme and JS-only plugins need no SDK.

### The ABI caveat — read this

**Rust has no stable ABI.** The in-memory layout of `String`, slices, trait
objects and most enums can change between compiler versions and even builds. A
native plugin is therefore only sound to load when it was:

1. built against an ABI version the target host accepts — **the same major, and a
   minor no newer than the host's** (see above); the host calls
   `termihub_plugin_abi_version` first and **refuses anything else**; and
2. built with **exactly the host's Rust toolchain** — same rustc release and
   commit, same panic strategy. From ABI 1.1 the host checks this and refuses a
   mismatch (see [the toolchain rule](#the-toolchain-rule-abi-11)).

Consequences for authors:

- Everything crossing the boundary is `#[repr(C)]` or an opaque handle — never
  pass Rust's own `String`, `Vec`, `&[T]` or `dyn Trait` across it directly. The
  `termihub-plugin-api` types (`FfiStr`, `FfiString`, `PluginBackend`, …) exist
  precisely so you don't have to.
- A native library only runs on the platform it was built for. One package can
  carry every platform's library — see
  [Multi-platform packages](#multi-platform-packages); the host loads only the
  one for its own target triple.
- CI packages the `echo-backend` example on Linux, Windows and macOS, installs
  and loads each package with the real host, and merges them into one
  multi-platform package (`.github/workflows/plugin-packaging.yml`).

## Packaging

Use the `package-plugin` helper from the repository root. It validates the
manifest, builds the backend `cdylib` if the source is a Rust crate, stages the
compiled library into `backend/<target-triple>/`, zips the layout above, and **round-trip
validates** the result against the same checks the host applies on install.

```bash
# JSON-only plugin (no native code):
./scripts/package-plugin.sh examples/plugins/solarized-night-theme --out dist --no-build

# Native backend plugin (builds the cdylib for this machine, then packages):
./scripts/package-plugin.sh examples/plugins/echo-backend --out dist

# …built with the exact rustc termiHub releases use (.github/rust-version):
./scripts/package-plugin.sh examples/plugins/echo-backend --out dist --toolchain release
```

For a native backend the script prints the rustc it builds with — the record
the plugin will report — and warns when that is not the release rustc.
`--toolchain <ver>` builds with any installed rustup toolchain
(`cargo +<ver>`); `release` is shorthand for `.github/rust-version`.

JavaScript plugins need no build step either — package them with `--no-build`
the same way (e.g. `examples/plugins/log-highlighter`). On Windows use
`scripts\package-plugin.cmd` with the same arguments. The output is named
`<id>-<version>.termihub-plugin`.

```mermaid
flowchart LR
    A[plugin source dir] --> B{Cargo.toml?}
    B -- yes --> C[cargo build --release per target<br/>stage cdylib into backend/triple/]
    B -- no --> D[use source tree]
    C --> E[termihub-plugin-pack]
    D --> E
    E --> F[validate manifest]
    F --> F2[check each backend library's<br/>ABI marker = apiVersion]
    F2 --> G[zip §1 layout]
    G --> H[validate produced package]
    H --> I[(&lt;id&gt;-&lt;version&gt;.termihub-plugin)]
```

### The ABI check

Before writing anything, the packager checks every native library under
`backend/<triple>/` against the manifest `apiVersion`. The
library's ABI is authoritative, so a disagreement fails packaging with an error
naming both versions:

```text
error: manifest `apiVersion` is "1.0" but `backend/aarch64-apple-darwin/libecho_backend.dylib` exports
plugin ABI 1.1; set `apiVersion` to "1.1" (the library's ABI is authoritative)
```

The packager **reads** the version from the ABI marker that
`export_plugin_abi_version!` embeds; it never loads the library. That keeps your
plugin's code from running inside the packaging step, and it works for every
target from any machine — a Windows `.dll` built with `--target` on Linux is
checked the same way as the host's own library, and every slice of a macOS
universal binary must agree.

The scan only counts a copy of the marker's magic bytes when a well-formed
version follows it, so a stray copy elsewhere in your library (string data,
debug info) is ignored rather than reported as a second, conflicting version.

A library **without** the marker (one that hand-writes
`termihub_plugin_abi_version`) cannot be checked. It is still packaged, with a
warning:

```text
warning: cannot verify manifest `apiVersion` "1.1" against `backend/x86_64-unknown-linux-gnu/libmy_plugin.so`:
the library embeds no ABI marker. …
```

Such a package is only refused later, when termiHub loads it. To get the check,
use `export_plugin_abi_version!()` — or, if you must compute the version at run
time, keep your function and add
`termihub_plugin_api::embed_plugin_abi_marker!(<the same AbiVersion>);`. The
marker is packaging metadata only: the host never reads or requires it.

### Multi-platform packages

A `.termihub-plugin` carries its native backend for one or more platforms. Each
library lives under `backend/<target-triple>/`, and the terminal backend's
`libraries` map in the manifest names the library for every triple:

```json
"terminalBackend": {
  "connectionType": "echo",
  "displayName": "Echo (example)",
  "configSchema": {},
  "libraries": {
    "x86_64-unknown-linux-gnu": "backend/x86_64-unknown-linux-gnu/libecho_backend.so",
    "aarch64-apple-darwin": "backend/aarch64-apple-darwin/libecho_backend.dylib",
    "x86_64-pc-windows-msvc": "backend/x86_64-pc-windows-msvc/echo_backend.dll"
  }
}
```

You never write the map by hand: the packer derives it from the `backend/<triple>/`
tree and injects it into the packaged manifest (a map you do declare must match
the tree exactly). Each triple directory holds exactly one library with that
platform's extension. Every package with a native backend carries the map, even
for a single platform: the packer refuses a library placed directly in
`backend/`, and the host refuses a native package without the map at install
and at load, telling you to re-package it with `termihub-plugin-pack`
(`scripts/package-plugin.sh`).

**How the host picks a library.** At install and load the host looks up **its
own** Rust target triple (e.g. `aarch64-apple-darwin`) in the map and ignores
every other entry. Matching is exact, so build for the triples termiHub itself
ships for (Windows uses `x86_64-pc-windows-msvc`, not `-gnu`):

- The native-plugin trust acknowledgment is bound to the SHA-256 of that
  **selected** library, and a signed package's digest check re-verifies those
  exact bytes before loading. Trusting a plugin on one platform never authorizes
  another platform's binary.
- A package whose map has no entry for the host's triple is refused at install
  with _"plugin `…` is not available for this platform (…)"_, listing the
  platforms it does ship. Nothing is extracted. The install dialog explains this
  up front: it says the package is not available for this computer and lists the
  platforms it does support, with no install action.
- The install dialog and the plugin detail panel list a native package's
  **Supported platforms** by friendly name (_macOS (Apple Silicon)_, _Windows x64_,
  _Linux ARM64_, …; any other triple is shown as-is) and mark _This computer_.
  A friendly name's tooltip shows its target triple.

**Building one.** Without `--target`, `package-plugin` builds for this machine
and stages the library under its triple. Build every target on one machine when
you have the cross-toolchains (`rustup target add <triple>` plus a linker for
it):

```bash
# One package with several platforms (`host` = this machine's triple):
./scripts/package-plugin.sh examples/plugins/echo-backend --out dist \
  --target host --target aarch64-unknown-linux-gnu
```

Or build each platform natively on its own machine (the usual route for macOS
and Windows) and merge the per-platform packages:

```bash
# On each OS:
./scripts/package-plugin.sh examples/plugins/echo-backend --target host --out dist-$(uname -s)
# Then, anywhere, with the per-OS packages gathered in one place:
./scripts/package-plugin.sh --out dist \
  --merge linux/echo-backend-1.0.0.termihub-plugin \
  --merge macos/echo-backend-1.0.0.termihub-plugin \
  --merge windows/echo-backend-1.0.0.termihub-plugin
```

The merge refuses inputs that differ in anything but their native libraries
(manifest fields, README, themes/frontend files), a platform that appears twice,
and packages without native libraries.
It re-hashes every platform entry of the result against its input and prints
them. Input signatures are dropped — sign the merged package (`--sign`). To list
any package's platform entries and their SHA-256:

```bash
cargo run -q -p termihub-core --features plugin --bin termihub-plugin-pack -- \
  --inspect dist/echo-backend-1.0.0.termihub-plugin
```

A pre-built `backend/<triple>/` tree (e.g. libraries from your own release
pipeline) is packaged as-is with `--no-build`.

### What gets packaged

Only the manifest and the well-known parts of the layout are included:
`manifest.json`, `README.md`, and the `backend/`, `frontend/` and `themes/`
subtrees if present. Crate scaffolding (`Cargo.toml`, `app/src/`, `target/`) and
editor dotfiles are ignored, so you can package a backend crate directory
directly without staging a clean tree by hand.

## Signing your plugin

Signing is **optional but recommended**. A signed package lets the host verify,
offline, that it was built by the holder of a specific key and has not been
altered since — covering the _entire_ payload, not just the manifest. Unsigned
packages still install (behind the existing untrusted-source acknowledgement), so
signing is additive and backward-compatible.

A signed package carries one extra root entry, `signature.json`: a per-entry
SHA-256 digest map of every other file plus a single Ed25519 signature over a
canonical form of that map. The signature survives the packer's deterministic
re-zip because it signs _content_, not byte offsets.

**1. Generate a keypair once** (guard the private key — it _is_ your publisher
identity, and it cannot be recovered if lost):

```bash
cargo run -p termihub-core --features plugin --bin termihub-plugin-keygen -- \
    --out acme.key --label "ACME Terminals"
# prints the public key and its fingerprint, e.g. sha256:ab12…9f0e
```

Publish the printed **fingerprint** next to your plugin (release page, repo,
website) so users can compare it on first install.

**2. Sign at package time** with `--sign`, or sign an already-built package:

```bash
# Package and sign in one step:
./scripts/package-plugin.sh examples/plugins/echo-backend --out dist --sign acme.key

# Or sign a package you already built:
cargo run -p termihub-core --features plugin --bin termihub-plugin-sign -- \
    --key acme.key dist/echo-backend-1.0.0.termihub-plugin
```

On Windows use `scripts\package-plugin.cmd … --sign acme.key`.

**How the host treats it at install:**

| Package state                                   | Install gate                                               |
| ----------------------------------------------- | ---------------------------------------------------------- |
| Signed by a **trusted** key (bundled or pinned) | **Verified** — no untrusted-source warning.                |
| Signed by an **unknown** key                    | Shows the fingerprint; user can **trust it** (pin) once.   |
| **Unsigned**                                    | The existing untrusted-source acknowledgement (unchanged). |
| **Signature invalid** (tampered)                | **Blocked**, no override.                                  |

"Invalid" covers a digest mismatch, a signed entry missing from the archive, an
archive entry the signature does not cover, a malformed `signature.json`, and a
`keyId` that is not the SHA-256 of the embedded public key. A broken signature
is treated as tampering, never as "unsigned". A `signature.json` with a newer
`formatVersion` is blocked with a message to update termiHub. The signed payload
starts with a domain-separation tag (`termihub-plugin-signature/v1`), so a
plugin signature cannot be replayed for another purpose.

First-party termiHub plugins are signed with a publisher key compiled into the
app (a **bundled** publisher, listed as **termiHub (first-party)**), so they
verify without a prompt. That entry cannot be revoked, and no other key can be
pinned under its fingerprint (see
[ADR-18](architecture.md#adr-18-compiled-in-first-party-plugin-publisher-key)).

Every other publisher is trusted on first use: accepting the fingerprint pins
the key in the trust store, and later packages signed with it verify silently.
**Settings → Plugins → Trusted publishers** lists every trusted key with its
label, fingerprint and source; a user-pinned key can be revoked, after which
its packages show as signed-but-unknown again. Re-signing a package with a
different key than a user pinned re-prompts them (a key rotation they must
re-confirm), rather than trusting a silent swap.

### Keep signing updates with the same key

termiHub remembers which key signed each **installed** plugin and compares it
with the key that signed an update (whether the user installs the file by hand
or through the update check). Keep signing every release of a plugin with the
same key:

| Installed copy → update          | What the user sees                                                          |
| -------------------------------- | --------------------------------------------------------------------------- |
| Key A → key A                    | Installs normally.                                                          |
| Unsigned → key A                 | Installs normally; key A is remembered for the next update.                 |
| Unsigned → unsigned              | Installs after the usual untrusted-source acknowledgement.                  |
| Key A → **key B**                | **"The publisher key changed"** — both fingerprints, explicit confirmation. |
| Key A → **unsigned**             | **"No longer signed"** — strongly worded, explicit confirmation.            |
| Installed signer cannot be found | Treated like a key change: explicit confirmation.                           |

These prompts cannot be skipped: the backend refuses the replace until the user
confirms, and confirming requires ticking an acknowledgement and clicking the
button (Enter does not confirm). If you must rotate your key, announce the new
fingerprint through a channel your users already trust before shipping the
first release signed with it. A publisher-key change that is also a downgrade
is confirmed in the same prompt.

## Updates and the 0.1 distribution model

For 0.1 there is **no plugin store** and termiHub **never installs or updates a
plugin automatically**. **Settings → Plugins → Add a plugin** offers all three
routes side by side: **Browse…** lists the curated **plugin index** (see
[Getting listed in the plugin index](#getting-listed-in-the-plugin-index)),
**From file…** installs a local `.termihub-plugin` file (also in the Plugins
view as **Install from file…**), and **From URL…** downloads an HTTPS package
checked against its SHA-256. All three end in the same install dialog. Installing a newer file over an
installed plugin upgrades it; an older version or a different build of the same
version asks for confirmation first.

When the package replaces an installed copy (an update or a re-install), the
install dialog compares its access with the installed version's: what it asks
for that the installed version did not — permissions, `filesystemPaths` and
read-only `filesystemReadPaths` folders (declared form and resolved folder) and
`connectionPolicy` — appears under a
_"This update asks for more access"_ banner, and what it no longer requests is
listed below. The comparison uses the same canonical access a native plugin's
trust is bound to, so a folder written differently but resolving to the same
place is not a change. Ask only for what a release needs: every addition is
shown to the user on update.

An update keeps the installed copy's on/off state: a plugin the user switched
off stays off, and the dialog says so. An enabled terminal backend is reloaded
in place, which ends its open sessions — the dialog says how many first. Stored
settings that no longer fit the new version's `settings` schema are reset to
their defaults, and termiHub names them after the update, so keep a setting's
key and type stable across releases where you can.

A plugin can additionally publish an **update check** by setting `updateUrl` in
its manifest to an HTTPS URL serving this JSON document:

```json
{
  "latestVersion": "1.3.0",
  "downloadUrl": "https://example.com/my-plugin-1.3.0.termihub-plugin",
  "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "minHostAbi": "1.0",
  "changelogUrl": "https://example.com/my-plugin/CHANGELOG"
}
```

| Field           | Required | Notes                                                                                        |
| --------------- | -------- | -------------------------------------------------------------------------------------------- |
| `latestVersion` | yes      | The newest published version, as [semver](https://semver.org).                               |
| `downloadUrl`   | yes      | HTTPS URL of the package for `latestVersion`.                                                |
| `sha256`        | yes      | SHA-256 of that package file, 64 hex digits.                                                 |
| `minHostAbi`    | yes      | The plugin ABI (`"major.minor"`) that version needs — normally the same as its `apiVersion`. |
| `changelogUrl`  | no       | HTTPS URL of release notes, linked from the "Update available" notice.                       |

The document is validated strictly: unknown fields, a malformed version,
digest or ABI, and any non-`https://` URL are rejected, and it may be at most
64 KiB.

```mermaid
sequenceDiagram
    actor User
    participant UI as Plugins view
    participant Host as termiHub backend
    participant Srv as updateUrl server
    User->>UI: Check for updates (or the opt-in daily check)
    UI->>Host: check_plugin_updates
    Host->>Srv: GET updateUrl (HTTPS only, ≤ 64 KiB, timeouts)
    Host-->>UI: up to date / update available / needs newer termiHub
    User->>UI: Download & install…
    UI->>Host: download_plugin_update
    Host->>Srv: GET downloadUrl (HTTPS only, ≤ 50 MB)
    Note over Host: verify SHA-256, plugin id and version
    Host-->>UI: verified package file
    UI->>User: normal install dialog (trust, permissions, version change)
    User->>UI: confirm
```

What the host guarantees:

- **Opt-in and never silent.** Checks run only when the user clicks **Check for
  updates** or turns on **Settings → Plugins → Check for Plugin Updates
  Automatically** (off by default; once a day). A check only reports; the
  update is installed through the same install dialog as a manual install, with
  its signature/trust banner, permission list and confirmations. A native
  backend's library hash changes with every build, so an updated native plugin
  must be trusted again before it loads. The same applies when an update keeps
  the library but changes the manifest's `permissions`, `filesystemPaths`,
  `filesystemReadPaths` or `connectionPolicy`.
- **Only strictly newer versions are offered** — the check can never lead to a
  downgrade. A newer version whose `minHostAbi` this termiHub cannot load is
  shown as "needs a newer termiHub" and cannot be downloaded.
- **HTTPS only, bounded.** Plain HTTP, embedded credentials and redirects to a
  non-HTTPS URL are refused; redirects are capped at 3; the document and the
  package are size-capped and every request has connect and overall timeouts.
- **Verified download.** The package must match the published `sha256` and
  carry the same plugin `id` and the advertised `latestVersion`, or it is
  discarded. Sign your packages (see below) so users also see who built the
  update.

**Updates from the plugin index.** A plugin listed in the
[plugin index](#getting-listed-in-the-plugin-index) gets update checks too, with
or without an `updateUrl`: **Check for updates** in the Plugins view (and the
opt-in daily check) also fetches the index in the backend. An installed plugin
whose index entry is strictly newer **and** installable on this computer
(compatible ABI, a package for this platform, no toolchain mismatch) shows the
same update badge, and its detail panel says "Update available (plugin index)".
Its **Download & install…** runs the verified index download and opens the
normal install dialog. Clicking **Settings → Plugins → Add a plugin → Browse…**
to load the index records the same offers.

**Which source wins.** Each source only ever offers a strictly newer, compatible
version. When a plugin has both an `updateUrl` and an index entry and both offer
an update, the **strictly greater version wins**; on equal versions the
plugin's own `updateUrl` wins (it is the publisher's channel and carries the
changelog link). If only one source offers an update, that one is shown. Keep
both in step when you publish a release.

Publishing an update: build and (ideally) sign the new package, upload it,
compute its digest (`shasum -a 256 my-plugin-1.3.0.termihub-plugin`), then
update the JSON document. Keep `updateUrl` stable across versions.

### Getting listed in the plugin index

termiHub's plugin browser (**Settings → Plugins → Add a plugin → Browse…**)
reads a curated JSON index. The default index
is [`docs/plugin-index/index.json`](plugin-index/index.json) in this repository, served from
the stable `main` branch; it starts empty. To get a plugin listed, open a pull
request against `develop` that adds one entry to `plugins`:

```json
{
  "schemaVersion": 1,
  "plugins": [
    {
      "id": "my-plugin",
      "name": "My Plugin",
      "description": "One paragraph about what it does.",
      "author": "Jane Doe",
      "version": "1.2.0",
      "homepage": "https://example.com/my-plugin",
      "minHostAbi": "1.1",
      "native": true,
      "toolchain": { "rustc": "1.98.0 (88d9e12ae)", "panicStrategy": "unwind" },
      "packages": [
        {
          "platforms": ["aarch64-apple-darwin", "x86_64-unknown-linux-gnu"],
          "url": "https://example.com/my-plugin-1.2.0.termihub-plugin",
          "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
        }
      ]
    }
  ]
}
```

| Field         | Required | Notes                                                                                                           |
| ------------- | -------- | --------------------------------------------------------------------------------------------------------------- |
| `id`          | yes      | Your manifest `id`. Unique within the index.                                                                    |
| `name`        | yes      | Display name, ≤ 128 characters, no control characters.                                                          |
| `description` | yes      | ≤ 1024 characters; line breaks allowed. Shown as plain text.                                                    |
| `author`      | yes      | Display only — the package signature, not this field, identifies the publisher.                                 |
| `version`     | yes      | Your manifest `version` ([semver](https://semver.org)). The downloaded package must carry exactly this version. |
| `homepage`    | no       | HTTPS project page.                                                                                             |
| `minHostAbi`  | yes      | The plugin ABI (`"major.minor"`) this version needs — normally its `apiVersion`.                                |
| `native`      | no       | `true` when the package ships a native backend (default `false`).                                               |
| `toolchain`   | no       | Native only: the `rustc` (`"<release> (<commit-hash>)"`) and `panicStrategy` your library was built with.       |
| `packages`    | yes      | 1–16 packages. Each lists its target triples (or `["any"]` without native code), an HTTPS `url` and `sha256`.   |

A triple may appear in only one package; a
[multi-platform package](#multi-platform-packages) simply lists several
triples. Native plugins must list concrete triples, not `any`. The index is
validated strictly: unknown fields, a malformed value, a non-`https://` URL or
a duplicate `id` reject the **whole index**, so run the tests before opening the
PR (`cargo test -p termihub-core --features plugin plugin_index`, which parses
the shipped `docs/plugin-index/index.json`).

What users see and what termiHub guarantees:

- Nothing is fetched until the user clicks **Browse…** (Settings → Plugins →
  Add a plugin), **Check for updates**, or turns on the daily update check. Each entry
  shows its ABI, platform and toolchain compatibility with the user's
  termiHub, and whether it is installed or has an update.
- **Install** downloads the package in the backend (HTTPS only, at most 3
  redirects and only to HTTPS, 50 MB cap, timeouts) into a private temp file
  and checks its SHA-256 **before** anything opens it. The package must then be
  the listed `id` and `version`, and it opens in the normal install dialog —
  signature/trust banner, permissions, native-trust acknowledgement and the
  version/signer-change confirmations all apply. Native plugins stay off
  until the user enables native plugins and trusts yours.
- The default index is **signed** with the termiHub plugin-index key
  (`docs/plugin-index/index.json.sig`, see ADR-17 in `docs/architecture.md`): release
  builds only accept it when the signature verifies over the exact bytes, and
  Browse shows **Signature verified**. Index signing does not replace package
  signing — **sign your package** so users see who built it.

Changing `docs/plugin-index/index.json` invalidates `docs/plugin-index/index.json.sig`. You do not
need the signing key: the **Plugin Index Signature** check on your PR fails,
and a maintainer commits the fresh signature it produces (job summary or the
`plugin-index-signature` artifact) to your PR before merging.

When you publish a new version, open a PR that updates `version`, `url` and
`sha256` (and `toolchain` if it changed). Users with an older version then see
**Update available** in Browse Plugins. The `updateUrl` update check above
works independently of the index.

Users can point **Settings → Plugins → Plugin index URL** at another HTTPS
index in the same format (for example an internal company index). A custom
index may be unsigned — Browse then shows an **Unsigned index** notice. termiHub
looks for `<index URL>.sig` (`.sig` appended to the URL path): if one is
served it must be a valid signature from the termiHub plugin-index key, or the
index is rejected, so do **not** publish a `.sig` made with your own key.

### Settings across versions

A plugin's user settings are stored by the host, keyed by the setting names the
manifest declares under `settings` — the declared schema **is** the settings
version. When an installed plugin is replaced by a different version, the host
reconciles the stored values with the **new** manifest:

- a value whose key is still declared and still fits its `type` (and `enum`) is
  **kept**;
- a value whose key is no longer declared, or whose type or allowed values
  changed so it no longer fits, is **dropped**, and the new `default` applies.

So never change the meaning or type of an existing setting in place: add a new
key (it starts at its default) and stop declaring the old one. There is no
plugin-side migration callback in 0.1.

## Testing your plugin

- **Manifest / packaging:** `package-plugin` fails loudly if the manifest is
  invalid or the produced archive would not validate, so a successful run is your
  first check.
- **JavaScript extensions:** load your `frontend/index.js` through the sandbox
  runtime the way `app/src/plugins/examplePlugins.test.ts` does for the samples,
  then assert on `applyParsers` output or the emitted widget nodes.
- **Native backend logic:** give your `cdylib` crate a `crate-type` of
  `["cdylib", "rlib"]` and unit-test the backend through the safe host-side
  wrapper (`LoadedBackend`) with an `mpsc`-backed `PluginOutputSender` — no
  dynamic library required. See the tests in
  [`echo-backend/src/lib.rs`](../examples/plugins/echo-backend/src/lib.rs).
- **The full packaged path:** termiHub's own CI packages the echo example on
  Linux, Windows and macOS, installs the `.termihub-plugin`, loads it through the
  real plugin host and runs a session (connect, echo, disconnect, unload) —
  see [`crates/core/tests/plugin_package_load.rs`](../crates/core/tests/plugin_package_load.rs).
  Mirror it for your own plugin to catch packaging and trust-gate problems before
  your users do.
- **Through the sandbox:** termiHub always runs your backend in a sandboxed
  `termihub-plugin-runner` process (see [The plugin sandbox](#the-plugin-sandbox)),
  so test it that way. A debug build of termiHub finds the cargo-built runner by
  itself once you build it with `cargo build -p termihub-plugin-runner`; to use
  another runner binary, point `TERMIHUB_PLUGIN_RUNNER` at it (debug builds and
  tests only). [`crates/core/tests/plugin_runner_e2e.rs`](../crates/core/tests/plugin_runner_e2e.rs)
  drives the echo example through the runner, and
  [`crates/core/tests/plugin_runner_bridge.rs`](../crates/core/tests/plugin_runner_bridge.rs)
  the capability bridge.
