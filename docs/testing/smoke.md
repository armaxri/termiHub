# Smoke tests

The smoke test script (`scripts/smoke-test.sh` / `.cmd`) provides a quick post-install verification that the built app launches, renders its UI, and shuts down cleanly. It is intended to run after `pnpm tauri build` or after installing a release binary.

## Usage

```bash
# Linux — built binary
./scripts/smoke-test.sh ./src-tauri/target/release/termihub

# macOS — installed app bundle
./scripts/smoke-test.sh /Applications/termiHub.app

# Windows — built binary
scripts\smoke-test.cmd src-tauri\target\release\termihub.exe
```

## What It Checks

| Check | Description            | Linux/Windows (WebDriver)                | Linux/Windows (fallback) | macOS                 |
| ----- | ---------------------- | ---------------------------------------- | ------------------------ | --------------------- |
| 1     | App launches           | WebDriver session create                 | Process start            | Run bundle executable |
| 2     | Window/UI visible      | Activity bar element found               | Process stable after 10s | IPC marker in app log |
| 3     | Create local shell     | Click new-connection, fill form, connect | Skipped                  | Skipped               |
| 4     | Terminal I/O           | Send `echo smoke-test-ok`, verify output | Skipped                  | Skipped               |
| 5     | Open Settings          | Click activity-bar-settings              | Skipped                  | Skipped               |
| 6     | Open connection editor | Click new-connection button              | Skipped                  | Skipped               |
| 7     | Clean shutdown         | WebDriver session delete                 | SIGTERM + verify exit    | SIGTERM + verify exit |

## Platform Details

- **Linux/Windows with tauri-driver**: Full 7-check suite using W3C WebDriver protocol via `curl` (no Node.js required). Requires `tauri-driver` installed (`cargo install tauri-driver`).
- **Linux/Windows without tauri-driver**: Falls back to process-based checks — verifies app launches, stays alive, and exits cleanly. UI interaction checks (3-6) are skipped.
- **macOS**: Reads the process name from the bundle's `Info.plist` (`CFBundleExecutable`, which is `termihub` — lowercase, unlike the display name) and runs `Contents/MacOS/<executable>` directly, so the script owns the PID. Check 2 waits for the frontend's first IPC call (`Loading connections and folders`) to appear in the durable app log (`~/Library/Logs/<CFBundleIdentifier>/termihub.log`), the same signal the release smokes use; an `osascript` System Events window query is added as a best-effort extra and skipped when Automation permission is unavailable (e.g. hosted CI runners). The script refuses to run while any instance of the app is already running, so quit termiHub first. UI interaction checks (3-6) are skipped because tauri-driver does not support macOS (no WKWebView driver). See [E2E platform constraint](system-harness.md#platform-support).

## Release Install Smokes (CI)

Every published release is install- and launch-smoked on hosted runners by five
reusable workflows that the Release workflow calls before `mark-latest`, so a failing
smoke keeps the release from becoming GitHub's latest release: Linux x64 and arm64 (which run this
script headless under Xvfb; arm64 also checks the `.rpm` payload, #4934, and x64 installs
the `.rpm` with `dnf` in a Fedora container), macOS arm64 + Intel (DMG), Windows x64 (MSI), and the
Windows arm64 agent binary (checksum, provenance, `--version`). The
macOS and Windows smokes do not use this script — they launch the installed app and
wait for its frontend's first IPC call to reach the backend in the durable app log,
which works without WebDriver or System Events access. See
[Release Install Smokes](../contributing.md#release-install-smokes) for what
each one asserts.
