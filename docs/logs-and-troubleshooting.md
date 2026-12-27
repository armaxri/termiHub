# Logs and Troubleshooting

When something misbehaves, termiHub keeps two kinds of logs to help you diagnose it or file a useful bug report.

## Reporting a problem: Export Diagnostics

To attach logs to a bug report, use the gear menu at the bottom of the Activity Bar → **Export diagnostics…**. It shows exactly which files it will include, then saves a zip wherever you choose: the recent application log files, local crash reports, and your app version, build and platform. Every file in it is **redacted** first: passwords, tokens, keys, host names, IP addresses, usernames and home directory paths are masked. Session transcripts, terminal content, connection settings and saved passwords are never included. Nothing is uploaded; you decide whether to share the file.

The dialog also lists every saved remote agent. A connected agent's crash reports and log files can be included; an agent that is not connected is named with **Connect agent**, and is listed as soon as it connects. A listing that fails says why, with **Retry**.

Every crash screen offers **Report a problem…** and **Export diagnostics…**. A report opened there includes the crash's error message and the top of its stack, redacted the same way, as "What happened?" in the issue form; the report shows it before anything opens. After the whole window crashed, Export diagnostics shows the same file list, for this computer only: remote agents are not included.

## The in-app Log Viewer

Click the **Log viewer** icon (the text-file icon at the bottom of the Activity Bar) to open a live log tab. From there you can:

- **Filter** by level (Error / Warning / Info / Debug) and **search** the messages (<kbd>Cmd</kbd>+<kbd>F</kbd> / <kbd>Ctrl</kbd>+<kbd>F</kbd> focuses the search). The matched part of each entry is highlighted. When the search matches nothing, the Log Viewer names the query and offers **Clear search**; **Show all levels** turns every level back on and keeps the search.
- **Copy** a single entry or all visible entries to the clipboard.
- **Save to file** to export the visible entries. Copied and saved entries have passwords, tokens and keys masked, but unlike the diagnostics bundle they keep host names, usernames and paths.

The Log Viewer shows the most recent entries of the current session only; it is cleared when the app closes.

## The persistent log file

termiHub also writes a durable, size-capped log file that survives restarts and crashes. **Export diagnostics** includes a redacted copy of it. The raw file itself is **not redacted**: it can contain host names, usernames and file paths, so review it before sharing it and prefer the diagnostics bundle for bug reports. It lives in your platform's conventional location:

| Platform | Log file                                            |
| -------- | --------------------------------------------------- |
| macOS    | `~/Library/Logs/com.termihub.app/termihub.log`      |
| Windows  | `%LOCALAPPDATA%\com.termihub.app\logs\termihub.log` |
| Linux    | `~/.local/share/com.termihub.app/logs/termihub.log` |

In portable mode (a `portable.marker` file or `data/` folder next to the executable; for the Linux AppImage next to the `.AppImage` file, on macOS next to `termiHub.app`) the log lives in the portable folder instead, at `data/logs/termihub.log`. Session transcripts and crash reports beside it follow the same rule. Setting the `TERMIHUB_LOG_DIR` environment variable before launch overrides both locations.

The rest of what termiHub writes on its own follows portable mode too: caches (downloaded agent binaries, plugin downloads, drag-out staging, copies of remote files opened in VS Code) go to `data/cache/`, the web view's data to `data/webview/` (Windows and Linux), and temporary files (X server cookies, RDP clipboard files) to `data/tmp/`, which is emptied at start and exit. On macOS the web view's data folder cannot be moved, so a portable copy keeps web view data in memory only. termiHub stores nothing there, so nothing is lost. macOS itself may still keep its own per-app state (such as saved window state) under `~/Library`, and actions you start that change the system on purpose (registering a shell integration or file-manager menu entry, storing a secret in the OS keychain) write where the OS expects them.

The file is rotated automatically and capped at roughly 15 MB total (the current file plus two archives named `termihub.1.log` / `termihub.2.log`), so it can never grow without bound. Passwords, key material, and terminal contents are never written to it.

The remote agent keeps its own logs on the host it runs on, in the `logs/` folder of its config directory (on Linux `~/.config/termihub-agent/logs/`, or under `$XDG_CONFIG_HOME` when set). Each agent process writes its own file, named `termihub-agent-<role>-<pid>.log`, and all agent log files together are capped at roughly 20 MB. `TERMIHUB_AGENT_FILE_LOG` raises the agent's file log level the same way `TERMIHUB_FILE_LOG` does for the app.

## Controlling how much is logged

By default the file records **Info** level and above — enough to be readable without drowning in per-keystroke noise. When you are chasing a bug, raise the detail:

- **In the app:** open **Settings → General → Diagnostics → Log file verbosity** and choose a level (Off, Error, Warning, Info, Debug, Trace). The change applies immediately and is remembered across restarts. Debug is usually the right level for a bug report; set it back to Info when you are done.
- **With an environment variable:** set `TERMIHUB_FILE_LOG` before launching to override the level at startup — e.g. `TERMIHUB_FILE_LOG=debug`. This wins over the in-app setting for that run. A support case that truly needs SSH internals can pass an explicit directive such as `TERMIHUB_FILE_LOG="debug,russh=debug"`; otherwise low-level SSH packet logging is kept out of the file even at Debug/Trace.
