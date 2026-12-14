# Manual and guided-manual tests

Manual checks verify what no script reaches before a release. The project rule
is **automate where possible**: an item stays manual only when it genuinely
cannot be automated (a real OS store or window, real hardware, a paint-timing or
subjective visual grade). Every manual item is a guided-manual pytest; there is
no prose checklist to keep in sync.

Manual-test counts are deliberately **not** committed here, so PRs that add or
automate different manual tests never conflict on a shared count row. The
`@pytest.mark.manual` tests are the only source of truth; list them with
`./pytest.sh --collect-only -q -m manual` from `tests/system/`.

## Native input the bridge cannot drive

The bridge injects synthetic DOM events inside the webview, so three things
never go through it. OS pointer drag-and-drop: Tauri takes OS file drops in the
native window and reports physical screen coordinates. IME composition: the OS
input method owns the preedit and the candidate window. Real window focus: only
the OS can move focus to another app and back. OS file drops are graded
automatically (see [Native file drop grades](native-lanes.md#native-file-drop-grades)),
and so are the connection and editor-tab drags, the tab tear-off, dead keys,
Caps Lock and the app-switch focus check, with real OS input (see
[Real OS input grades](native-lanes.md#real-os-input-grades)).
**[`test_guided_native_input.py`](../../tests/system/tests/test_guided_native_input.py)**
(guided-manual, all release-gating) covers the rest.

| Area          | Items          | What it checks                                                                                                                                                                                                        |
| ------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drag-and-drop | MT-NIN-03 … 04 | Pane hit-testing across displays with different scale factors, drop in and drag out under Wayland (quoting, the file-browser drop, X11 and drag-out are automated, #4936; a scale-2 display, #4997; the tab tear-off) |
| IME           | MT-NIN-10 … 16 | Native preedit and candidate window per platform (IMK / TSF / IBus-Fcitx5 under Wayland and X11), the real IME's Enter / Escape order in the editor and form fields, dead keys, the OS emoji picker                   |
| Focus         | MT-NIN-20 … 24 | Focus survives an app switch, returns after a native Save dialog, first click into an inactive window (macOS differs), per-window keyboard routing, remote-desktop key release on blur                                |

**IME commit behaviour is automated.** The `compose` bridge verb replays
an input method's DOM sequence (`keydown` 229, `compositionstart`,
`compositionupdate` + `input` per preedit, `compositionend`) in each OS webview,
updating the control's value as an IME does.
[`test_ime_composition.py`](../../tests/system/tests/test_ime_composition.py)
asserts the commit reaches the shell, and Monaco's saved file, exactly once — no
preedit leak, no duplicate or partial commit — and
`src/testbridge/composition.test.ts` pins the same replay against the real xterm
per PR. MT-NIN-10 … 14 gate only what no script reaches: the native preedit
and candidate window, and the real IME's key order.

**Glyph layout is automated too.**
[`test_terminal_glyph_shaping.py`](../../tests/system/tests/test_terminal_glyph_shaping.py)
prints CJK, combining marks, RTL and an emoji ZWJ sequence in a real shell and
asserts xterm's cell model through `readTerminalCells`: wide CJK cells with a
spacer, marks attached to their base, logical-order RTL, every joiner kept on
its emoji (Unicode 11 widths do not join ZWJ sequences). It also waits for the
DOM renderer to paint each sample and saves `glyphs.png` for visual review;
`src/testbridge/terminalCells.test.ts` pins the cell model per PR. How the
WebGL renderer paints them with each OS's font fallback stays a human judgement (MT-UI-46), made from a native WebGL | DOM capture.

### Why not WebDriver (`tauri-driver`)

WebDriver cannot reach what this matrix needs. It cannot start a drag outside
the page, and Tauri receives OS file drops in the native window before the
webview sees them. The W3C spec has no IME composition commands. A session
cannot move OS focus to another app and back. And `tauri-driver` has no macOS
WKWebView driver at all ([tauri-apps/tauri#7068](https://github.com/tauri-apps/tauri/issues/7068)),
where the IMK and focus quirks live. It would automate only the in-app dnd-kit
drags, at the cost of a second driver stack. OS-level input injection
(`xdotool`/`ydotool` on Linux, `SendInput` on Windows, `CGEvent` on macOS) is
what automates the native pipeline: see
[Real OS input grades](native-lanes.md#real-os-input-grades) and
[Native file drop grades](native-lanes.md#native-file-drop-grades). It still
cannot drive a real IME candidate window, so that stays on the release gate.

## Release-gating manual checklist

This is the **single** manual gate for a release. Run it on each target OS (macOS, Linux, Windows); items scoped to one OS are marked.

Every item is a guided-manual pytest (`@pytest.mark.manual`): the harness does all the setup and asks only for the irreducible look, click or physical step. From `tests/system/`: `./pytest.sh --manual -s` (or `./scripts/run-guided-manual.sh -k <suite>` from the repo root), which writes a sign-off report to `tests/reports/`. Platform-scoped tests run only on their OS (override with `--manual-platform`). See [Guided-manual tests in the Python harness](#guided-manual-tests-in-the-python-harness) for how they work.

- [ ] `test_guided_native_input.py` — MT-NIN-03 … 04 (file drops across displays with different scales, under Wayland; MT-NIN-02 is automated, #4997; MT-NIN-01/05/06 are automated), MT-NIN-10 … 14 and 16 (IME, emoji picker; commit-once automated), MT-NIN-24 (remote-desktop key release; MT-NIN-22/23 are automated, #4979; MT-NIN-21, the Save-dialog focus, is automated). MT-NIN-07/15/20/30/31 are graded with real OS input
- [ ] `test_guided_credentials.py` — MT-CRED-11 … 16 (Touch ID / Windows Hello / polkit export and biometric unlock). MT-CRED-01/02/03 and MT-CRED-18 are automated in `test_os_credential_store.py`, MT-CRED-17 (dialog spacing) in the rendered visual checks: check the integration lane is green on all three OSes instead
- [ ] `test_guided_app_os.py` — MT-SHI-04 … 06 (one glance at the OS context menu; the artifacts are automated in `test_shell_integration_artifacts.py`). MT-SHI-01/03 (WSL spawn picker, saved-distro spawn) are graded on the WSL lane: check `wsl-live.yml` is green instead. MT-WIN-01 … 04 and MT-SHI-02 are graded with real OS events by PID; MT-FB-30/31 (large folder, drag out) are automated; MT-APP-05 (MobaXterm import) is graded against a committed fixture in `test_mobaxterm_import.py`
- [ ] `test_guided_remote_desktop.py` — MT-RD-01 … 09 (real Windows RDP host, local displays, audio, OS clipboard pastes; MT-RD-10 is automated, #4936, and MT-RD-11/12) and MT-RD-13 (repaint, against the Docker fixtures)
- [ ] `test_guided_look_and_feel.py` — MT-UI-40, 46 (legibility and font choice, judged with a native Dark | Light / WebGL | DOM contact sheet attached; the theme, layout and scrollbar items are automated since #4930, the repaint, inline images and startup flash since #4937). MT-UI-53 (sidebar rows: tooltips, hover/focus actions and overflow actions) and MT-UI-54/55 (Settings layout) are graded by the rendered visual checks and MT-UI-56 (imported workspace confirmations) by unit tests plus a visual surface
- [ ] `test_guided_shells_and_tools.py` — MT-LOCAL-03/31 (WSL flash, Git install; MT-LOCAL-08 key repeat is graded with real HID events), MT-SSH-51/52 (X11 install on the real desktop per OS; MT-SSH-50 is automated), MT-NET-21 (latency charts)
- [ ] `test_guided_rust_live_smokes.py` — MT-RUST-01 (macOS: Podman machine routing; start a Podman machine when asked) and MT-RUST-02 (every OS: USB identity of a plugged-in serial adapter; only lists ports, never opens one). The harness runs each ignored core test and grades its output
- [ ] `test_real_hardware.py` — physical serial adapter (MT-SER-09 physical variant), serial line control on that adapter (Send break, DTR, RTS, Pulse DTR, and the RTS lock under hardware flow control, #6762; watch the lines with LEDs, a meter or a board that resets on DTR, or wire the adapter DTR→DSR and RTS→CTS and set `TERMIHUB_SERIAL_LOOPBACK_LINES=1` so the harness reads DSR / CTS back and asserts the levels), the same adapter on an agent host (the agent reopens it in place, #5396; the step that plugs a second, different adapter can be skipped, which records it as not tested with the reason and goes on with the reopen and Cancel checks), agent deploy and sessions on a real Windows / arm64 host, MT-AGENT-28 Docker session from a Windows agent. Name the device / hosts with `TERMIHUB_SERIAL_DEVICE`, `TERMIHUB_AGENT_SERIAL_DEVICE` (the adapter's path on the `TERMIHUB_REAL_AGENT_HOST` host), `TERMIHUB_REAL_AGENT_HOST` (with `TERMIHUB_REAL_AGENT_KEY` / `TERMIHUB_REAL_AGENT_AUTH` for key auth, below), `TERMIHUB_WINDOWS_AGENT_HOST` and `TERMIHUB_RDP_HOST` (the RDP suite); a test whose variable is unset skips and says what to set.

  The real-host agent walk asserts what the Raspberry Pi checklists (#470/#473) asked a person to check. These are: the deployed binary matches the host's `uname -m` (its ELF machine) and is statically linked (`ldd` / `file`); its `--version` is the checkout's agent version; the file browser lists the home and a scratch folder through the agent, with a create, check and delete round trip; and the status bar shows plausible CPU, memory and disk numbers. Point it at any SSH host with one command, from the repo root. You answer only the password prompt and one look at a full-screen program after a resize:

  ```bash
  TERMIHUB_REAL_AGENT_HOST=pi@raspberrypi.local:22 \
    ./tests/system/pytest.sh --manual -s -k real_host_agent_deploy
  ```

  The agent is saved with password auth by default. For a host that accepts only your SSH key, choose key auth; it applies to every walk on the `TERMIHUB_REAL_AGENT_HOST` host, including the agent-hosted serial adapter:
  - `TERMIHUB_REAL_AGENT_KEY=~/.ssh/id_ed25519` saves the agent with key auth and that private key file. termiHub reads the file in place; the harness only checks that it exists.
  - `TERMIHUB_REAL_AGENT_AUTH=key` without a key path uses the first of `~/.ssh/id_ed25519`, `id_ecdsa` and `id_rsa` that exists.
  - `TERMIHUB_REAL_AGENT_AUTH=password` forces password auth even when a key is set.

  An unknown method or a missing key file fails the test with a message saying what to fix. You then answer only the host-key prompt, and the key's passphrase if it has one:

  ```bash
  TERMIHUB_REAL_AGENT_HOST=pi@raspberrypi.local:22 \
  TERMIHUB_REAL_AGENT_KEY=~/.ssh/id_ed25519 \
    ./tests/system/pytest.sh --manual -s -k real_host_agent_deploy
  ```

The macOS quit paths (Dock Quit, AppleScript `quit`, Log Out) are sent as Apple events to the test instance's PID, never to termiHub by name, so an installed copy running beside it is never touched.

## Test environment setup

- Build the release app with `pnpm tauri build`
- For SSH/Telnet testing: Docker containers from `tests/docker/` (see [tests/docker/README.md](../../tests/docker/README.md))
- Pre-generated SSH test keys in `tests/fixtures/ssh-keys/`
- For serial port tests: host-side virtual serial ports via `socat` + echo server, set up by `scripts/test-system-linux.sh` (see also `examples/serial/`)
- Test on each target OS (macOS, Linux, Windows) for cross-platform items

## Guided-manual tests in the Python harness

Guided-manual tests are **first-class `pytest` tests** in the Python system-test harness (`tests/system/`). Each one does all the automatable setup through the existing mixins — launch the app, build connections/state — and then prompts the operator for only the irreducibly-manual step (a native OS dialog, xterm-canvas color fidelity, cursor blink). The operator does just the un-automatable bit, and the test shares the harness's app/agent orchestration, fixtures, and reporting. They are the **only** place manual tests live.

A guided test is marked `@pytest.mark.manual` and mixes in `ManualUi`, whose verbs (`manual_step`, `manual_confirm`, `manual_observe`) print the instruction + expected result and record pass/fail/skip.

```bash
# From tests/system/. Without --manual these tests SKIP, so CI / AI-agent /
# normal runs stay green:
./pytest.sh -m manual                         # lists/skips manual tests
./pytest.sh --manual -k guided_look_and_feel -s   # walk an operator through one suite
./pytest.sh --manual --manual-platform=windows -s   # select platform-scoped items
```

A `--manual` run that could not show a single prompt stops before it starts, with the reason: stdin is not an interactive terminal, or the test app is not built (`scripts/run-guided-manual.sh` builds it first).

At the end of a `--manual` session a `manual-<ts>-<platform>-<arch>.{json,md}` report (pass/fail/skip + notes, platform, timestamps) is written to [`tests/reports/`](../../tests/reports/). Copy an existing suite such as [`test_guided_look_and_feel.py`](../../tests/system/tests/test_guided_look_and_feel.py) as a template, and see the harness [README](../../tests/system/README.md#guided-manual-tests---manual).

Guided-manual suites:

| Suite                                                                                         | Covers (manual IDs)                                                                                  | The human step                                                                                                                                                     |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`test_guided_native_input.py`](../../tests/system/tests/test_guided_native_input.py)         | MT-NIN-03..04/10..14/16/21..24                                                                       | the native OS drag across displays or under Wayland, IME composition, emoji picker or the focus step (harness asserts the saved name and the focus)                |
| [`test_guided_credentials.py`](../../tests/system/tests/test_guided_credentials.py)           | MT-CRED-11..16                                                                                       | answer the Touch ID / Windows Hello / polkit sheet                                                                                                                 |
| [`test_guided_app_os.py`](../../tests/system/tests/test_guided_app_os.py)                     | MT-SHI-04..06                                                                                        | the Dock / app-menu quit, an OS context menu (harness runs `termiHub spawn` through the instance's private rendezvous)                                             |
| [`test_guided_remote_desktop.py`](../../tests/system/tests/test_guided_remote_desktop.py)     | MT-RD-01..09/13                                                                                      | connect a real Windows RDP host (`TERMIHUB_RDP_HOST`), judge the session, paste into the OS file manager                                                           |
| [`test_guided_look_and_feel.py`](../../tests/system/tests/test_guided_look_and_feel.py)       | MT-UI-40/46/53                                                                                       | judge legibility and fonts from the saved native contact sheet                                                                                                     |
| [`test_guided_shells_and_tools.py`](../../tests/system/tests/test_guided_shells_and_tools.py) | MT-LOCAL-03/31, MT-SSH-51/52, MT-NET-21                                                              | watch the WSL tab open, the X window, the chart                                                                                                                    |
| [`test_guided_rust_live_smokes.py`](../../tests/system/tests/test_guided_rust_live_smokes.py) | MT-RUST-01/02                                                                                        | start a Podman machine if none is running, plug in a USB serial adapter (harness runs and grades the ignored Rust tests)                                           |
| [`test_real_hardware.py`](../../tests/system/tests/test_real_hardware.py)                     | MT-SER-09 (physical), serial line control, MT-AGENT-26 (Docker half)/28, #470/#473/#474/#477 residue | provide the serial adapter or real host and unplug / look (harness asserts echo, serial line markers and ticks, shells, agent binary, files, monitoring, reattach) |

## Output-stream flash and flood grades

Four former guided checks run as plain integration tests (part of #4927):

| ID          | Test                                                                                  | Runs on                    | What it asserts                                                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MT-LOCAL-05 | `test_output_flash_and_flood.py::test_ssh_connect_paints_no_setup_flash`              | Linux (Docker SSH fixture) | the raw output tap shows no painted text wiped before the prompt, and no shell-integration setup text anywhere in the stream                                                                                              |
| (companion) | `test_output_flash_and_flood.py::test_local_shell_start_paints_no_flash`              | all                        | the same no-flash and no-setup-text grades on the default local shell (also proves the tap on every WebView engine)                                                                                                       |
| MT-LOCAL-32 | `test_output_flash_and_flood.py::test_output_flood_stays_bounded_and_ctrl_c_stops_it` | all (Git Bash on Windows)  | after an ungraded 30 s warm-up flood, `yes` for 30 s: RSS growth of the app plus its WebView processes, p95 bridge round trip, time from Ctrl+C until output stops and until a command answers, no `write data discarded` |
| MT-LOCAL-33 | `test_performance.py::test_perf_03b_every_tab_renders_and_hidden_tabs_release_webgl`  | all                        | each of 40 tabs paints its text when shown, hidden tabs hold no WebGL context, and the Log Viewer never logged `webgl context lost`                                                                                       |
| MT-LOCAL-30 | `test_windows_shells.py::test_cmd_output_paints_in_order`                             | Windows                    | three 400-file `git status` listings in cmd.exe are unbroken blocks with the prompt after them; `dir /s` over `System32\drivers` finishes within its bound                                                                |

The raw output tap is the bridge verb `readTerminalOutput` (see
[test-bridge.md](../test-bridge.md)); the memory sampler finds the WebView processes
from the app's own PID only (descendants on Linux and Windows, WebKit XPC
services by their responsible PID on macOS), never by app name. MT-LOCAL-03
(the WSL variant) stays guided: no CI lane runs the desktop app against a real
WSL distribution.

**Thresholds.** Every run records each measured value as a
`measure:<test>:<name>` line in its `[termihub-test-timing]` summary (per OS,
with the threshold as `deadline`), so they can be re-sized from CI evidence with
`scripts/system-test-timing.py`. Current values, sized from the bulk integration
lane (2 xdist workers on macOS/Windows): six recorded flood rounds per OS
(dispatch runs 40053707527 and 40059671630), after three rounds per OS had
passed looser provisional bounds in run 40047063122:

| Measurement (MT-LOCAL-32 unless noted)              | Observed max (Linux / macOS / Windows) | Threshold (Linux / macOS / Windows) |
| --------------------------------------------------- | -------------------------------------- | ----------------------------------- |
| RSS growth over the 30 s flood, app + WebView (MiB) | 173.5 / 338.2 / 85.4                   | 350 / 600 / 200                     |
| p95 bridge round trip during the flood (s)          | 4.71 / 3.14 / 1.94                     | 10 / 7 / 5                          |
| Ctrl+C → output stopped (s)                         | 3.55 / 0.67 / 3.76                     | 8                                   |
| Ctrl+C → a command answers (s)                      | 4.84 / 2.38 / 5.28                     | 12                                  |
| `dir /s` over `System32\drivers` (s, MT-LOCAL-30)   | — / — / 1.06                           | 15                                  |

The memory grade compares the median RSS of the first and last 5 s of the
flood, so one GC spike does not decide it; it catches runaway growth, not a
slow leak: between runs the growth swings from −185 to +338 MiB on macOS
(WKWebView process attribution, memory compression) and up to ~170 MiB on
Linux.

**Warm-up flood (#6353).** On macOS a single flood on a fresh app measures
WKWebView filling a high-water mark it keeps, not a leak. Across 47 develop
nightly rounds on the bulk-macos lane (runs 43429470285 to 49022969329), growth
over one flood was bimodal: 27 rounds grew 53–322 MiB and 20 grew 418–646 MiB,
two of them over the 600 MiB bound (both absorbed by the rerun). The high
rounds all ended at 1277–1449 MiB in total, whatever they started from. The
two reruns started at 1555 and 1524 MiB, right after a failed flood, and a
second flood added only 4.3 and 74.8 MiB. Linux (56 rounds, −16 to 202 MiB)
and Windows (51 rounds, 12 to 178 MiB) are unimodal. The test therefore floods
once ungraded (`warmup_*` measurements), then grades the growth of a second
flood against the same bounds. A real leak grows on every flood and still
fails. Re-size the bounds once the nightlies have recorded enough rounds of
the new measurement. `end_by_process_mib` shows which process holds the
memory at the end. The guided check's "prompt back within about a second" is not what CI
runners deliver under a flood (1.3–5.3 s observed), so the bound is on the
measured spread instead.

<!-- -->

> **MT-CRED-01/02/03 — OS credential stores (PR #956).** Automated since #4929
> by [`test_os_credential_store.py`](../../tests/system/tests/test_os_credential_store.py),
> which reads the macOS Keychain, Linux Secret Service or Windows Credential
> Manager directly in a throwaway store (see
> [OS credential stores in the harness](native-lanes.md#os-credential-stores-in-the-harness)).

New irreducibly-manual checks are written as guided-manual pytest tests (epic [#913](https://github.com/armaxri/termiHub/issues/913)).

## Native window capture grades

The DOM `screenshot` verb never sees the xterm WebGL canvas, the inline-image
layer or the native window before the web view's first paint. These grades
capture the test app's own window through the OS instead and check its pixels
(part of #4927; on macOS the text grades read the WebGL canvas in-process, see
below):

| ID               | Test                                                                                         | What it asserts                                                                                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MT-SSH-02 (both) | `test_native_capture_grades.py::test_ansi_16_colours_paint_their_palette_colour`             | each of the 16 ANSI backgrounds and `█` foregrounds paints the colour `readTerminalCells` resolves from the theme                                                                   |
|                  | `test_native_capture_grades.py::test_256_colour_swatches_paint_without_gaps`                 | five 256-colour swatches paint the xterm cube colours, with no background-coloured pixel between cells                                                                              |
| #4970            | `test_native_capture_grades.py::test_webgl_readback_paints_the_ansi_palette`                 | the WebGL readback the macOS grades use shows each ANSI background in its palette colour, on every OS                                                                               |
| MT-UI-31         | `test_native_capture_grades.py::test_box_drawing_strokes_are_continuous`                     | every border of a drawn box has an unbroken pixel row / column across the cell boundaries                                                                                           |
| MT-SER-01/02     | `test_native_capture_grades.py::test_nerd_font_glyphs_render_from_the_bundled_font`          | Powerline / Nerd Font glyphs have ink and a different shape from an unassigned codepoint (tofu); no runner has a Nerd Font                                                          |
| MT-SSH-01        | `test_native_capture_grades.py::test_agnoster_prompt_has_no_black_rectangle`                 | the Agnoster `user@host` segment (ANSI black background) paints the terminal background, not a black rectangle                                                                      |
| MT-UI-01 (02/03) | `test_native_paint_grades.py::test_cold_launch_paints_no_white_frame`                        | captured in a loop from the relaunched process's first window frame, no Dark cold-launch frame is mostly near-white                                                                 |
| MT-UI-42         | `test_native_paint_grades.py::test_zoom_unzoom_and_split_repaint_without_scrolling`          | after zoom, un-zoom and a split, every viewport row with text has ink and every empty row none, without scrolling                                                                   |
| MT-UI-44         | `test_native_paint_grades.py::test_inline_images_paint_scroll_and_repaint_on_both_renderers` | a SIXEL and an iTerm2 image paint their colour, vanish when scrolled out and repaint when scrolled back, on WebGL and DOM                                                           |
| #6380            | `test_terminal_glyph_geometry.py::test_hyphen_and_colon_paint_true_on_both_renderers`        | with the default font, each `-` paints under 60 % of its cell touching no neighbour and each `:` carries a period's ink, on WebGL and DOM; again at 1.5x on Windows and 2x on Linux |

**How the window is found.** Only by the PID the harness launched, never by an
application name, bundle id or window title (the maintainer runs an installed
termiHub on the same machine): on Linux/Xvfb `xdotool search --pid` and `xwd`;
on macOS `CGWindowListCopyWindowInfo` filtered by owner PID and
`screencapture -l <window id>`; on Windows `EnumWindows` /
`GetWindowThreadProcessId` and `PrintWindow` of the client area. The helpers
are `termihub_harness/window_capture.py` (capture and image parsing) and
`termihub_harness/pixel_grades.py` (cell fill, ink, line continuity, glyph
masks, near-white), both unit-tested in the machinery lane. The terminal's cell
grid is mapped onto the capture with the `screenRect` and `page` fields of
`measureTerminal`; `readTerminalCells` reports each cell's resolved `fg`/`bg`
and `bold`. A failing grade saves the capture with the judged cells outlined
under `tests/system/artifacts/`.

They run in the nightly lane's serial `display-grades` job on Linux, macOS
and Windows, not the bulk lane: each needs the app window alone and
unoccluded, because macOS stops painting a WKWebView hidden behind another
xdist worker's window. On macOS the harness also makes the test app frontmost
(by its PID) before grading.

**macOS grades the WebGL readback.** On the hosted macOS runners no
window server image contains the xterm WebGL canvas. Probe runs tried
`screencapture -l <window>` and `-R <region>`, `CGWindowListCreateImage` with
every image option, and ScreenCaptureKit (`SCScreenshotManager` with a
desktop-independent window filter): all of them show the DOM, the inline-image
canvas and the window chrome, but the terminal area is bare background. The
canvas itself does hold the right pixels, read back inside the app. So on macOS
the text grades read the WebGL renderer's own frames through the bridge
(`readTerminalWebglFrame`, see [test-bridge.md](../test-bridge.md)) and map the
cell grid onto them; Linux and Windows grade the capture. The readback reads
without forcing a repaint: it returns the last frame the renderer drew on its
own, so the MT-UI-42 repaint grade still fails when the renderer stops drawing.
`test_webgl_readback_paints_the_ansi_palette` grades the readback on every OS,
so the path macOS relies on is cross-checked where the capture agrees, and the
MT-UI-46 contact sheet uses the readback for its WebGL half on macOS.

The residual on macOS: the readback is the canvas, not the composited window,
so something drawn over the terminal (a stray overlay) or a compositing fault
in the window server is not seen there. Linux and Windows grade the composited
window; on macOS that last step is only seen on a real Mac.

A developer machine without the capture tooling (`xdotool` / `x11-apps` on
Linux, Screen Recording permission for the terminal on macOS) skips these
tests; the nightly lane installs the tooling, and an unexpected skip fails its
skip guard.

**Still judged by a person.** MT-UI-40 (legibility of toasts, badges, banners
and transfer rows in Light and Dark) and MT-UI-46 (which font each script falls
back to) need taste, not a threshold. The guided tests attach a native
Dark | Light or WebGL | DOM contact sheet instead of a DOM screenshot.

## X11 / GUI forwarding

SSH X11 forwarding renders a remote GUI app as a native window on the machine
running termiHub; the local X server is provisioned per platform (epic #1047,
[X Server Provisioning](../architecture.md#x-server-provisioning-ssh-x11-forwarding),
[ADR-10](../architecture.md#adr-10-per-platform-x-server-provisioning)).

| Layer                                                                                                                                    | Coverage                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Per-platform decision, adopt/spawn lifecycle, session refcount, consent gate, Linux gap classifier, VcXsrv/XQuartz install, cancellation | Rust unit tests (`src-tauri/src/terminal/xserver/*`, `core/src/backends/ssh/x11.rs`)                                                |
| Setup dialog, connect-time consent, X Servers rows                                                                                       | Vitest (`XServerSetupDialog`, `XServerConnectConsent`, `OpenConnectionsModal.xservers`)                                             |
| Forwarded channel, `DISPLAY`, graceful degradation                                                                                       | `core/tests/ssh_x11.rs`, `test_ssh.py::TestSshX11Display` against the `ssh-x11` fixture                                             |
| In-container Xvfb render (`render-check.sh`)                                                                                             | `core/tests/ssh_x11.rs::x11_fixture_render_check_maps_a_window` runs it over a termiHub SSH session (integration-fixtures workflow) |
| Real X client (`xdpyinfo`) over `x11-req`, cookie swap (only the fake cookie remote, the real one local)                                 | `core/tests/ssh_x11_req.rs` against the `ssh-x11` fixture and a private runner Xvfb (integration-fixtures workflow)                 |
| A forwarded X11 client's window on the app's display (Linux Xvfb)                                                                        | `test_ssh.py::TestSshX11Display` window grade via `xdotool search` (MT-XPLAT-03, MT-SSH-15)                                         |
| A running X server adopted without a setup prompt (Linux Xvfb)                                                                           | `test_ssh.py::TestSshX11Display::test_running_x_server_is_adopted_without_a_setup_prompt` (MT-SSH-50)                               |
| Wayland-only session without XWayland guides the XWayland install                                                                        | `test_ssh_x11_wayland.py` under a headless weston, its own CI step (MT-SSH-50)                                                      |
| Per-OS install UX on the operator's display, no orphan server                                                                            | Release gate: MT-SSH-51 (macOS, XQuartz), MT-SSH-52 (Windows, VcXsrv via winget)                                                    |

## Theme, layout and scrollbar grades

Fifteen look-and-feel checks an operator used to judge by eye are graded by the
integration lane instead (step 3 of #4927). They read what the WebView
resolved and judge it with WCAG maths, so no screenshot comparison is involved:

| Suite                                                                                       | Grades                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`test_theme_grades.py`](../../tests/system/tests/test_theme_grades.py)                     | MT-UI-02..09 (Light reaches every chrome surface, AA text), MT-UI-05 (System follows an OS light/dark flip live), MT-UI-13 (one visible edge between sidebar and panel), MT-UI-41 (thumbs visible at rest in every theme), MT-UI-49/52 (editor follows the theme, live), MT-UI-50 (latency chart and Save Theme re-colour live)                   |
| [`test_layout_grades.py`](../../tests/system/tests/test_layout_grades.py)                   | MT-UI-16 (no strip under the last row), MT-UI-35/36 (thumb only with scrollback, same gutter in both modes), MT-UI-45 (sidebar laid out at first contact, three cold launches), MT-UI-47/48 (zoom overlay leaves Escape to the program; its menu is live above the scrim), MT-UI-51 (thumb right of the text, horizontal bar clears the last row) |
| [`test_terminal_command_marks.py`](../../tests/system/tests/test_terminal_command_marks.py) | MT-UI-43 (green/red OSC 133 gutter bars, no overlap, jump highlight)                                                                                                                                                                                                                                                                              |

Three sub-steps need a real pointer or keyboard, which the bridge cannot
synthesise, so the rendered visual checks grade them (see "Real input"
above): MT-UI-41's hover brightening, MT-UI-47's Tab containment and MT-UI-48's
refresh-interval menu above Open Connections.

MT-NET-21 stays guided, but the harness first checks that the chart drew its
trace and the legend reads ms; the operator only judges readability.

The building blocks:

- `termihub_harness/colors.py` parses computed colours (`rgb()`, `rgba()`,
  `color(srgb …)`, hex tokens) and computes the WCAG contrast ratio, mirroring
  `src/themes/contrast.ts`. A translucent colour such as a scrollbar thumb is
  composited onto its surface first.
- `measure_terminal` also reports the gutter thumb's geometry and computed
  colour, the text area's right edge, the last row's bottom, the container and
  xterm theme backgrounds, the horizontal bar height and the rendered
  decorations (OSC 133 bars, prompt flash).
- Monaco's root and gutter carry `editor-surface` / `editor-gutter`, and the
  latency chart canvas carries `latency-chart-canvas` for `sample_canvas`.
- `termihub_harness/os_appearance.py` flips the OS appearance for MT-UI-05:
  System Events `appearance preferences` on macOS, `AppsUseLightTheme` plus a
  `WM_SETTINGCHANGE` broadcast on Windows, and a private `xsettingsd` on the
  Linux Xvfb display (installed on the integration runner). It acts only on a
  GitHub runner, or locally when you set `TERMIHUB_ALLOW_OS_APPEARANCE=1`, and
  it always restores the appearance it found. On Linux it refuses a display
  that already has an XSETTINGS manager, so it can never re-theme a desktop
  session. Without the opt-in a local run skips MT-UI-05. On a macOS runner
  that refuses System Events automation, the test skips with that reason; on
  Linux and Windows CI a toggle that cannot act fails the test.

## Manual test ids

Manual items carry an id of the form `MT-<AREA>-<n>` (for example `MT-UI-40`).
Each id is named in the docstring of exactly one test: a guided-manual
(`@pytest.mark.manual`) test while it still needs a person, or the automated
test, release-smoke script, frontend unit test or rendered visual check that
grades it, listed in `AUTOMATED_IDS` of
[`test_manual_corpus.py`](../../tests/system/tests/test_manual_corpus.py).
That test runs in the normal (non-integration) lane and fails when an id is
named nowhere or listed in both places, so `AUTOMATED_IDS` is the map from an id
to the test that grades it.

An ignored Rust test whose `#[ignore]` reason names `manual: MT-<AREA>-<n>`
must use an id defined on this page and walked by a guided-manual test (see
[Ignored tests](rust.md#ignored-tests-every-ignore-is-bound)).
