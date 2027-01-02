# Keyboard Shortcuts & Conflict Avoidance

This document explains the conflict-avoidance rules behind termiHub's default
keybindings, the terminal-focus pass-through behavior, and the trade-offs
involved. For the full list of bindings, open **Settings → Keyboard**
inside the app or press <kbd>Ctrl</kbd>+<kbd>F1</kbd> (Win/Linux) /
<kbd>Cmd</kbd>+<kbd>K</kbd> <kbd>Cmd</kbd>+<kbd>S</kbd> (macOS) — or bare
<kbd>F1</kbd> anywhere except in a focused terminal.

## Why conflict avoidance matters

termiHub intercepts application shortcuts in two places **before** they reach
the embedded terminal:

1. xterm's `attachCustomKeyEventHandler` (only fires while the terminal pane
   has focus).
2. The global `window` keydown listener (`useKeyboardShortcuts`).

Any combo bound to an app action therefore **does not reach the local shell or
the remote SSH session**. A shortcut that overlaps with a common
readline / tmux / vim key silently swallows the user's keystroke — and the
remote shell never sees it.

The defaults are deliberately chosen so that the most heavily-used shell keys
remain available. macOS shortcuts use the `Cmd` modifier, which does not exist
in the shell's keymap, so the conflict surface there is small. Windows/Linux
shortcuts use `Ctrl+Shift+…` and `Alt+Shift+…` to stay out of the
single-modifier readline / tmux range.

On macOS termiHub names and orders keys as the Mac menu bar does: the Alt key
is **Option**, and modifiers come in the order Ctrl, Option, Shift, Cmd
(⌃⌥⇧⌘), so `Option+Cmd+W` is ⌥⌘W. Windows and Linux use `Ctrl+Shift+Alt+Key`.
The shortcut search finds a key by either name (`alt`, `option`, `opt`, `⌥`).

## Windows / Linux defaults vs. the keys termiHub avoids

| termiHub action         | Default (Win/Linux)  | Avoided                                                                          |
| ----------------------- | -------------------- | -------------------------------------------------------------------------------- |
| Toggle sidebar          | `Ctrl+Shift+B`       | `Ctrl+B` — tmux default prefix                                                   |
| Close tab               | `Ctrl+Shift+W`       | `Ctrl+W` — readline `delete-word-backward`, vim `<C-w>` window prefix            |
| Close tab group         | `Ctrl+Shift+F4`      | `Ctrl+Shift+Q` — quits many Linux apps; `Ctrl+Shift+W` is Close tab              |
| Split right             | `Alt+Shift+\`        | `Ctrl+\` — sends `SIGQUIT` (force-kill)                                          |
| Split down              | `Alt+Shift+-`        | (paired with Split right)                                                        |
| Close panel             | `Alt+Shift+W`        | `Ctrl+W` / `Alt+W` — readline word keys; `Ctrl+Shift+W` is Close tab             |
| Focus panel ↑↓←→        | `Alt+Shift+<Arrow>`  | `Ctrl+Alt+<Arrow>` — GNOME/KDE workspace switching, Intel driver screen rotation |
| Show keyboard shortcuts | `Ctrl+F1`            | `Ctrl+K Ctrl+S` chord — `Ctrl+K` is readline `kill-to-end-of-line`               |
| Go to command ↑↓        | `Ctrl+Shift+<Up/Dn>` | `Ctrl+<Up/Down>` — word/paragraph movement in shells and editors                 |

macOS keeps the more conventional single-modifier forms (`Cmd+B`, `Cmd+W`,
`Cmd+\`, `Cmd+K Cmd+S`, `Option+Cmd+<Arrow>`) because `Cmd` does not appear in the
shell keymap and cannot collide with `Ctrl+<key>` shell shortcuts. Close panel
is `Option+Cmd+W` there, next to Close tab (`Cmd+W`) and Close tab group
(`Cmd+Shift+W`).

**Move tab to panel ↑↓←→** moves the active tab into the panel on that side,
keeping its session. On macOS it is `Option+Shift+Cmd+<Arrow>`, the Focus
panel chord plus Shift. On Windows/Linux it ships unbound:
`Ctrl+Alt+Shift+<Arrow>` moves the window to another workspace on GNOME and KDE.
Bind it in Settings → Keyboard if you want it.

**Grow / Shrink panel width / height** resize the active panel by 24 px, down
to the panel's smallest size. On macOS they are `Ctrl+Cmd+<Arrow>`: Right and
Left grow and shrink the width, Down and Up grow and shrink the height. On
Windows/Linux they ship unbound: `Alt+Shift+<Arrow>` is Focus panel,
`Ctrl+Shift+<Arrow>` is Go to previous/next command and word selection, and
`Ctrl+Alt+<Arrow>` switches workspaces. Bind them in Settings → Keyboard or run
them from the command palette.

### Keys every keyboard layout can press

Some defaults use a key that German and French keyboards type only with
<kbd>Option</kbd>/<kbd>AltGr</kbd> (`\`, `[`, `]`) or as a dead key (`` ` ``).
On French AZERTY (Windows/Linux) `-` is on the 6 key, where Shift types `6`,
so `Alt+Shift+-` can't be pressed there. Those actions keep their key and get
a second one built from a letter or a named key, which works on every layout:

| Action                       | Default (macOS / Win+Linux)            | Also (macOS / Win+Linux)                                       |
| ---------------------------- | -------------------------------------- | -------------------------------------------------------------- |
| New terminal                 | `` Cmd+Shift+` `` / `` Ctrl+Shift+` `` | `Cmd+T` / `Alt+Shift+N`                                        |
| Split right                  | `Cmd+\` / `Alt+Shift+\`                | `Cmd+D` / `Alt+Shift+D`                                        |
| Split down                   | `Cmd+Shift+\` / `Alt+Shift+-`          | `Cmd+Shift+D` / `Alt+Shift+O`                                  |
| Next / previous tab group    | `Cmd+Shift+]` `[` / `Ctrl+Shift+]` `[` | `Cmd+Shift+PageDown` `PageUp` / `Ctrl+Shift+PageDown` `PageUp` |
| File browser: back / forward | `Cmd+[` `]` / `Alt+Left` `Right`       | `Cmd+Left` `Right` / —                                         |

Menus, tooltips and the command palette name the second key next to the
first, e.g. ``Ctrl+Shift+` / Shift+Alt+N``; the shortcuts overlay and Settings →
Keyboard list every key. `` Cmd+Shift+` `` is also macOS's "previous window"
key on US layouts, so `Cmd+T` is the dependable New terminal key on a Mac.
Rebinding an action replaces both keys. A test keeps every default pressable
on US, German and French layouts.

### Chords termiHub keeps clear of

- **Close tab group is `Ctrl+Shift+F4`** on Windows/Linux, not `Ctrl+Shift+Q`.
  `Ctrl+Shift+Q` is the usual Linux "quit" chord, so pressing it out of habit
  must not close a whole tab group. macOS uses `Cmd+Shift+W`.
- **`Cmd+W` on macOS is Close tab only.** The File ▸ Close Window and
  Window ▸ Close Window menu items have no accelerator. Close a window with the
  red title-bar button or either Close Window menu item.
- **`Alt+T` reaches the terminal** (readline `transpose-words`). The
  notification list does not use it; jump into the list with `Option+Cmd+T`
  (macOS) or `Ctrl+Shift+F8` (Windows/Linux), or with <kbd>F6</kbd> (see
  [Notification keys](#notification-keys)).

## Terminal text size and interface size

As in other terminals, the plain zoom keys change the **text size of the focused
terminal**; the same keys with <kbd>Shift</kbd> change the **interface size**
(sidebar, tabs, dialogs and terminals together):

| Action                      | macOS         | Windows / Linux |
| --------------------------- | ------------- | --------------- |
| Increase terminal text size | `Cmd+=`       | `Ctrl+=`        |
| Decrease terminal text size | `Cmd+-`       | `Ctrl+-`        |
| Reset terminal text size    | `Cmd+0`       | `Ctrl+0`        |
| Increase interface size     | `Cmd+Shift+=` | `Ctrl+Shift+=`  |
| Decrease interface size     | `Cmd+Shift+-` | `Ctrl+Shift+-`  |
| Reset interface size        | `Cmd+Shift+0` | `Ctrl+Shift+0`  |

- The terminal text size changes in steps of 1 px, for that tab and this session
  only; other tabs and the saved font size stay as they are. Reset returns to the
  effective setting (the connection's font size, else Settings → Appearance).
  The new size shows briefly in the terminal's bottom-right corner, above the
  **Latest output** pill when that is shown. While the size differs from the
  setting, it also names the reset key ("Text 15 px · Ctrl+0 resets").
- The same three actions are under **Text size ▸** in the tab menu and the
  terminal's right-click menu, which shows the tab's size while it differs.
- `Cmd`+wheel (macOS), `Ctrl`+wheel (Windows, Linux) and a trackpad pinch over a
  terminal step its text size the same way: wheel up or pinch out for bigger. While
  the program in the terminal has mouse reporting on (tmux, vim with mouse on), the
  wheel stays the program's. The tab and terminal menus offer the same three
  actions, Reset only while the size differs.
- While a tab's text size differs from the setting, the tab shows it ("13 px")
  after the corner level has faded; click it for **Reset to 13 px**, which offers Undo.
- The interface size is saved as Settings → Accessibility → Interface size. While
  it is not 100 %, the status bar shows it ("Interface 120 %"); click it for a menu of sizes
  with the current one ticked, **Increase interface size**, **Decrease interface size** and **Reset interface size**.
- **German and other layouts**: <kbd>Ctrl</kbd>+<kbd>+</kbd> (the unshifted "+"
  key) increases the text size — the shortcuts overlay and Settings → Keyboard
  say so next to `Ctrl+=` — and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>0</kbd>
  resets the interface size even though it types "=". When two bindings differ
  only by Shift, the exact match wins over the Shift-tolerant one.
- **Increase interface size on a layout with its own "+" key** (German, Austrian,
  Spanish, Italian, Portuguese): press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>+</kbd>
  (<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>+</kbd> on macOS). It types "\*" there, and
  is matched by the physical "+" key, so <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>8</kbd>
  and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>]</kbd> on a US layout stay free.
  On French layouts "+" already needs Shift, so the listed key is the natural one.
- **Swiss German and other layouts where "+" needs Shift on a digit key** (Swiss
  Shift+1, Hungarian Shift+3): <kbd>Ctrl</kbd>+<kbd>+</kbd>, which you press as
  <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>1</kbd> (<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>1</kbd>
  on macOS), increases the **terminal text size**, like <kbd>Ctrl</kbd>+<kbd>-</kbd> and
  <kbd>Ctrl</kbd>+<kbd>0</kbd> next to it. **Increase interface size has no
  natural key there**: use <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Numpad +</kbd>, the
  command palette, or rebind it under Settings → Keyboard.
- **French AZERTY (Windows/Linux)**: **Decrease interface size has no natural key**
  there. "-" is the 6 key, and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>6</kbd> stays
  with the terminal because it sends <kbd>Ctrl</kbd>+<kbd>^</kbd> (vim's alternate
  file). Use <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Numpad -</kbd>, the command
  palette, or rebind it. French on macOS has its own "-" key and is not affected.
- **Numpad on every layout**: <kbd>Ctrl</kbd>+<kbd>Numpad +</kbd> /
  <kbd>Numpad -</kbd> change the terminal text size, and with <kbd>Shift</kbd> the
  interface size.

## Terminal toolbar actions

Every terminal toolbar control and "…" menu row runs a keybinding action, so
its tooltip or menu row names the shortcut — the platform default or your own
binding. Each action has one name: the toolbar, its "…" menu, the terminal and
tab menus, the gear menu, the file editor's right-click menu, the serial rows,
the command palette and **Settings → Keyboard** all use it. A toggle
row says what a click does now ("Stop broadcasting input", "Unpin tab"). The
palette and **Settings → Keyboard** also find some actions by a second name,
such as "Save file" for **Save**.

| Toolbar control          | macOS                                                | Windows / Linux                                                  |
| ------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------- |
| New terminal             | `` Cmd+Shift+` `` / `Cmd+T`                          | `` Ctrl+Shift+` `` / `Alt+Shift+N`                               |
| Split right / Split down | `Cmd+\` / `Cmd+Shift+\` (or `Cmd+D` / `Cmd+Shift+D`) | `Alt+Shift+\` / `Alt+Shift+-` (or `Alt+Shift+D` / `Alt+Shift+O`) |
| Close panel              | `Option+Cmd+W`                                       | `Alt+Shift+W`                                                    |
| Merge panels             | unbound                                              | unbound                                                          |
| Even out panels          | unbound                                              | unbound                                                          |
| Toggle sidebar           | `Cmd+B`                                              | `Ctrl+Shift+B`                                                   |
| Broadcast input          | `Cmd+Shift+B`                                        | `Alt+Shift+B`                                                    |
| Log session output       | unbound                                              | unbound                                                          |
| Record automation        | unbound                                              | unbound                                                          |
| Run automation…          | unbound                                              | unbound                                                          |

Session logging, recording and running ship **unbound**: no free combo reads
naturally for them without taking a key that shells, tmux or vim use, and they
are occasional actions. Bind them in **Settings → Keyboard** (they
are listed as "Log session output", "Record automation" and
"Run automation…"); the "…" menu row and the running-action chip then show the
binding. All three also run from the command palette. "Run automation…" opens the
run picker, or stops the running automation the toolbar chip names: one that is
typing keys, or a step-by-step run in the active terminal.

## Serial line control

| Action                    | macOS             | Windows / Linux   |
| ------------------------- | ----------------- | ----------------- |
| Send break                | unbound (palette) | unbound (palette) |
| Assert DTR                | unbound (palette) | unbound (palette) |
| Assert RTS                | unbound (palette) | unbound (palette) |
| Pulse DTR (reset board)   | unbound (palette) | unbound (palette) |
| Echo input locally        | unbound (palette) | unbound (palette) |
| Serial: line ending CR    | unbound (palette) | unbound (palette) |
| Serial: line ending LF    | unbound (palette) | unbound (palette) |
| Serial: line ending CR+LF | unbound (palette) | unbound (palette) |

The serial line actions ship **unbound**, so every key reaches the
device on the other end of the line. They run from the terminal "…" menu, the
terminal context menu and the command palette while a serial tab is active;
bind them in Settings → Keyboard. Send break also runs on a telnet tab, where
it sends a telnet break (`IAC BRK`), so one binding serves both. Echo input locally and the line ending switch
the active serial tab only; the connection editor's **Local echo** switch and
**Terminal ▸ Line ending** set where a new tab starts.

## Telnet

| Action        | macOS             | Windows / Linux   |
| ------------- | ----------------- | ----------------- |
| Are you there | unbound (palette) | unbound (palette) |

Are you there sends a telnet Are You There (`IAC AYT`) on the active telnet tab; a live server
answers in the terminal. It ships **unbound** and runs from the terminal "…" menu, the terminal
context menu and the command palette while a telnet tab is active; bind it in Settings → Keyboard.

## Function keys belong to the terminal program

Terminal programs rely on bare function keys — <kbd>F1</kbd> is help in htop,
Midnight Commander, nano and vim, <kbd>F6</kbd> is Rename/Move in
Midnight Commander. So a default bound to a function key without
<kbd>Ctrl</kbd>, <kbd>Alt</kbd>/<kbd>Option</kbd> or <kbd>Cmd</kbd> **yields to a focused
terminal**: the key goes to the program, and a modifier variant does the same
job from inside the terminal.

| Action                                                          | Bare key (outside terminals) | Also from a terminal (macOS / Win+Linux)                     |
| --------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------ |
| Show keyboard shortcuts                                         | `F1`                         | `Cmd+K Cmd+S` / `Ctrl+F1`                                    |
| Focus next / previous region ([F6](#moving-between-regions-f6)) | `F6` / `Shift+F6`            | `Cmd+Esc` or `Cmd+F6` / `Ctrl+F6` (add `Shift` for previous) |

The shortcuts overlay lists each pair on one row, "Show keyboard shortcuts"
with `F1` and `Ctrl+F1` "in terminals", so no action appears twice. A key that
is not set reads "Not set", as plain text, in the overlay's search results and in
Settings → Keyboard alike. A rebound key on one of these actions still yields while a terminal has focus.
In Settings each key keeps its own row so it can be changed, but both rows of a
pair carry the action's one name and sit together: the modifier key says it
also works in a focused terminal, and every yielding row says that a focused
terminal keeps its key. The recorder enforces the rule for every
other action: it refuses a plain function key and asks for a modifier.

## Latest output

When you scroll up to read earlier output, the terminal stops following new
output. While output keeps arriving below, a **Latest output** pill at the
bottom-right of the terminal says how many new lines arrived. Click it, or use
the shortcut below or the palette's **Scroll to latest output**, to jump back
to the bottom. The pill hides once you are at the bottom, and clicking it
leaves the keyboard focus in the terminal. With screen reader mode on, "New
output below" is announced once each time you scroll up.

| Action                  | macOS     | Windows / Linux  |
| ----------------------- | --------- | ---------------- |
| Scroll to latest output | `Cmd+End` | `Ctrl+Shift+End` |

## Command navigation and command output (OSC 133)

When the shell emits **OSC 133** semantic-prompt marks, termiHub knows where
each prompt, command and command output starts and ends. termiHub's shell
integration (the per-connection **Shell Integration** toggle) emits them for
bash, zsh, PowerShell and fish 3.x, and prompt marks only for cmd; fish 4+ and
other shell integrations (starship, VS Code's scripts, …) emit them natively.

| Action                     | macOS          | Windows / Linux   |
| -------------------------- | -------------- | ----------------- |
| Go to previous command     | `Cmd+Up`       | `Ctrl+Shift+Up`   |
| Go to next command         | `Cmd+Down`     | `Ctrl+Shift+Down` |
| Select last command output | unbound (menu) | unbound (menu)    |
| Copy last command output   | unbound (menu) | unbound (menu)    |

- Going to a command scrolls its prompt to the top of the viewport and briefly
  highlights its row; repeated presses keep walking from the command last gone
  to. "Next" past the last prompt returns to the bottom. Searching for
  "prompt" in the palette or Settings ▸ Keyboard also finds them.
- Each finished command gets a thin green (exit code 0) or red (non-zero) mark
  in the left gutter next to its prompt. Turn it off with **Settings →
  Terminal → Command marks → Show command marks**.
- **Copy last command output** and **Select last command output** are in the
  terminal menu's **Output ▸** submenu and the palette; bind a key in
  **Settings → Keyboard**. While the shell sends no marks, the menu rows and the
  palette entries of all four actions are off and say, in the same words, how to
  turn the shell hook on: for the connection, or for new sessions in
  **Settings → Terminal**. The palette rows also say **Enter: edit connection**
  or **Enter: open settings**: Enter or a click opens the connection's shell
  hook switch, or **Settings → Terminal** when the tab has no saved
  connection. Copy says what it did: "Copied 3
  lines", that the last command printed nothing, or why the copy failed.
- **Click a mark** (or focus it and press Enter) for that command's menu:
  **Copy output**, **Select output**, **Copy command**, **Go to previous
  command** and **Go to next command** with their keys, and its exit code and
  run time. Previous and Next go to the command before or after that one; at
  the first or last command the row is off and says so. Right-clicking inside a marked command's rows adds the same **Copy
  output** and **Select output** to the terminal menu, so any earlier command's
  output is two clicks away. On a link or path inside the command, the link's
  rows lead the menu and the command's rows sit in **Output ▸** as **Copy this
  command's output** and **Select this command's output**.
- **No marks, no change:** if the shell emits no OSC 133, the palette entries are
  disabled and the Go to previous / next command keys are passed through to the shell exactly as
  before.
- Marks live in the terminal buffer: a prompt that scrolls out of the scrollback
  (or is cleared) is forgotten, and marks are not restored after a reconnect.

## Moving between regions (F6)

<kbd>F6</kbd> moves keyboard focus to the next region of the window and
<kbd>Shift</kbd>+<kbd>F6</kbd> to the previous one, wrapping around — the same
keys VS Code and browsers use. The regions are the app shell's landmarks, in
this order:

| Region        | Landmark | Focus lands on                                    |
| ------------- | -------- | ------------------------------------------------- |
| Activity bar  | `nav`    | The active activity-bar item                      |
| Sidebar       | `aside`  | The sidebar's first control                       |
| Terminal area | `main`   | The active terminal, or the active tab otherwise  |
| Notices       | `region` | The first action of the bottom banner             |
| Update        | `region` | The update popup's main action                    |
| Restore       | `region` | The first action of the restore-safety notice     |
| Notifications | `region` | The newest toast's action, else its first control |
| Transfers     | `region` | A failed transfer's Retry, else its first control |
| Status bar    | `footer` | The first status-bar control                      |

| Action                                     | macOS                            | Windows / Linux | Works while a terminal has focus |
| ------------------------------------------ | -------------------------------- | --------------- | -------------------------------- |
| Focus next region                          | `F6`                             | `F6`            | No — the key goes to the program |
| Focus previous region                      | `Shift+F6`                       | `Shift+F6`      | No — the key goes to the program |
| Focus next region (also from terminal)     | `Cmd+Esc` / `Cmd+F6`             | `Ctrl+F6`       | Yes                              |
| Focus previous region (also from terminal) | `Cmd+Shift+Esc` / `Cmd+Shift+F6` | `Ctrl+Shift+F6` | Yes                              |

- **A focused terminal keeps F6.** Bare <kbd>F6</kbd> / <kbd>Shift</kbd>+<kbd>F6</kbd>
  are passed through to the program running in the terminal (Midnight
  Commander, editors, …), so they never move focus out of a terminal. Use
  <kbd>Ctrl</kbd>+<kbd>F6</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F6</kbd>
  there instead; those work everywhere. The shortcuts overlay lists both on
  one row and marks the modifier variant "in terminals".
- **The terminal says how to leave it.** A screen reader hears the leave keys
  each time a terminal takes focus ("Press Ctrl+F6 to move to the next area,
  Ctrl+Shift+F6 to go back."). The first time in a session that a terminal
  takes focus from the keyboard, a small chip in its top-right corner shows
  "Ctrl+F6 leaves the terminal". It goes away when the terminal loses focus
  or after a few seconds, and does not come back in that session. Both name
  the current key after a rebinding.
- macOS uses <kbd>Cmd</kbd> rather than <kbd>Ctrl</kbd> for the variants that
  work in a terminal, because <kbd>Ctrl</kbd>+<kbd>F6</kbd> is the system's
  "move focus to the floating window" key.
- **On a Mac keyboard, F-keys need <kbd>fn</kbd>.** The top row sends
  brightness, Do Not Disturb and other media keys unless <kbd>fn</kbd> is held
  (or **System Settings ▸ Keyboard** says otherwise), so <kbd>Cmd</kbd>+<kbd>F6</kbd>
  alone does not reach termiHub. <kbd>Cmd</kbd>+<kbd>Esc</kbd> /
  <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>Esc</kbd> do the same without <kbd>fn</kbd>,
  inside a terminal and outside it, so the terminal's leave chip and its
  screen-reader description name them on macOS ("Cmd+Esc leaves the
  terminal"). They are no macOS shortcut (<kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>Esc</kbd>
  is Force Quit). <kbd>Ctrl</kbd>+<kbd>Option</kbd>+<kbd>Tab</kbd> was not
  used: <kbd>Ctrl</kbd>+<kbd>Option</kbd> is the VoiceOver key, and
  VO+<kbd>Tab</kbd> passes the next key through. Where a macOS hint shows an
  F-key — the shortcuts overlay, Settings ▸ Keyboard, a leave key rebound to an
  F-key — it adds "hold fn for F6 on a laptop keyboard".
- Regions that are not on screen — a collapsed sidebar, a hidden activity bar
  or status bar — are skipped. Notices (a crash-report banner) and Transfers
  (the Transfers panel) are visited only while they show, and so are the
  update popup and the notice shown after a backup restore.
- The update popup never takes focus when it appears. A screen reader says
  that an update is available and which key reaches it. <kbd>Escape</kbd>
  inside the popup closes it and returns focus to where it was; the version
  chip in the status bar opens it again.
- Toasts (Notifications) are visited only while one shows. <kbd>F6</kbd> lands
  on the newest toast's button, such as **Retry**. A screen reader hears the
  toast, then the toast hotkey that jumps straight to it from anywhere
  (`Ctrl+Shift+F8`, or `Option+Cmd+T` on macOS). <kbd>Escape</kbd> inside the toasts
  returns focus to where it was; see [Notification keys](#notification-keys).
- Focus inside a dialog stays there; the keys do nothing until the dialog
  closes.
- All four actions can be rebound in **Settings → Keyboard**. A
  rebound **Focus next region** / **Focus previous region** key still goes to
  the terminal program while a terminal has focus.

## Moving items without dragging

Tabs, saved connections, connection folders, remote agents, network monitors and favorites can be
moved from the keyboard as well as by dragging. These keys act on the focused item only, so they never reach a
terminal.

| Action                                 | macOS                  | Windows / Linux         |
| -------------------------------------- | ---------------------- | ----------------------- |
| Move focused tab left / right          | `Cmd+Shift+Left/Right` | `Ctrl+Shift+Left/Right` |
| Move focused connection up / down      | `Cmd+Shift+Up/Down`    | `Ctrl+Shift+Up/Down`    |
| Move focused folder up / down          | `Cmd+Shift+Up/Down`    | `Ctrl+Shift+Up/Down`    |
| Move focused remote agent up / down    | `Cmd+Shift+Up/Down`    | `Ctrl+Shift+Up/Down`    |
| Move focused network monitor up / down | `Cmd+Shift+Up/Down`    | `Ctrl+Shift+Up/Down`    |
| Move focused favorite up / down        | `Cmd+Shift+Up/Down`    | `Ctrl+Shift+Up/Down`    |

A connection moves within its own folder. To move it to another folder, open its
context menu (right-click, <kbd>Shift</kbd>+<kbd>F10</kbd> or the Menu key) and
pick **Move to folder**.

A folder moves among the folders next to it the same way. Its context menu offers
**Move to folder** (every folder except itself and its subfolders, plus the top level),
**Move up** and **Move down**; you can also drag a folder onto another folder, or onto
the empty space of the tree to move it to the top level. A folder cannot go inside
itself or one of its subfolders, or next to a folder with the same name; the move is
refused with the reason. After a move, an **Undo** toast moves it back.

In the Remote Agents section, an agent's context menu also offers **Move up**
and **Move down**. A saved connection on an agent has **Move to folder** in its
context menu, listing that agent's folders and its top level.

## Links in terminal output

| Action                         | macOS                | Windows / Linux      |
| ------------------------------ | -------------------- | -------------------- |
| Open a link                    | `Cmd`+click          | `Ctrl`+click         |
| Open link / Copy link address  | Right-click the link | Right-click the link |
| Open a file path in the editor | `Cmd`+click          | `Ctrl`+click         |
| Open file / Copy path          | Right-click the path | Right-click the path |

A plain click on a link does not open it. Hovering a link shows its address and
the key that opens it.

## Paste, and right-click in apps that use the mouse

| Action                              | macOS               | Windows / Linux     |
| ----------------------------------- | ------------------- | ------------------- |
| Paste                               | `Cmd+V`             | `Ctrl+Shift+V`      |
| Paste (quick action) / context menu | Right-click         | Right-click         |
| Same, while the app uses the mouse  | `Shift`+right-click | `Shift`+right-click |

Some terminal programs turn on **mouse reporting** — full-screen TUIs such as
Claude Code, `htop`, `vim` with `mouse=a`, or `tmux` with `mouse on`. While a
program has mouse reporting on, a plain right-click is sent **to that program**
and termiHub does not paste or open its menu. Otherwise the click would be
handled twice: Claude Code, for example, pastes on right-click itself, so
termiHub pasting as well would insert the text twice.

Hold `Shift` while right-clicking to get termiHub's own behavior (quick
copy/paste or the context menu) in such a program. That click is not sent to
the program. This is the same convention Windows Terminal, GNOME Terminal and
iTerm2 use. When the program has mouse reporting off (a normal shell prompt),
right-click behaves the same with or without `Shift`, except under **Quick
copy/paste** (below).

With **Quick copy/paste** (Settings ▸ Terminal ▸ Right-click behavior, the
default on Windows), a plain right-click copies the selection or pastes. The
terminal menu (link and path rows, Find, Split, Clear, Reset, Output) stays one
gesture away: `Shift`+right-click, a right-click on a link or file path, or the
keyboard Menu key / `Shift+F10` opens it. The Menu key never pastes.

## Terminal-focus pass-through

Even with safer defaults, a user can still **rebind** an action to a
shell-reserved key, or hit one of the small number of less-common conflicts.
To protect against that, termiHub adds a focus-aware pass-through:

> When a terminal pane has keyboard focus, key events that match a
> "shell-reserved" pattern are passed straight through to the PTY and never
> matched against app shortcuts.

This applies on every platform. It is **on by default** and can be toggled in
**Settings → Keyboard → "Pass through shell keys when terminal is
focused"**.

The set of shell-reserved keys is:

- `Ctrl+<single letter>` — full readline / emacs / tmux / vim range
- `Ctrl+\` (SIGQUIT), `Ctrl+[` (Esc), `Ctrl+]` (telnet/screen escape)
- `Alt+<single letter>` — readline word-motion (`Alt+b`, `Alt+f`, …)

Combos that include `Shift`, `Meta`/`Cmd`, or non-letter keys (Tab, Arrow,
function keys) are **not** considered shell-reserved — they are safe targets
for app shortcuts.

```mermaid
flowchart TD
    K[keydown event] --> F{Terminal pane<br/>focused?}
    F -- no --> M[Match app shortcut]
    F -- yes --> S{Shell-reserved<br/>combo?<br/>Ctrl+letter, Ctrl+\\,<br/>Alt+letter, ...}
    S -- yes --> P[Pass through<br/>to PTY]
    S -- no --> M
    M --> A{Action found?}
    A -- yes --> D[Dispatch action]
    A -- no --> P
```

## SSH-to-remote implications

Because pass-through fires before app-shortcut matching, the local termiHub
never swallows keys the **remote** shell, tmux, or editor expects. The most
common cases this protects:

- Remote `bash`/`zsh` readline (`Ctrl+W`, `Ctrl+K`, `Ctrl+U`, …)
- Remote `tmux` prefix (`Ctrl+B`)
- Remote `vim` (`Ctrl+W` window prefix, `Ctrl+]` jump-to-tag)
- Killing a stuck remote process with `Ctrl+\` (SIGQUIT)

Pass-through is symmetric across host platforms: a Linux desktop SSH-ing to a
Windows host, a macOS desktop SSH-ing to a Linux host, etc. all behave the
same way.

## Remote desktop (VNC / RDP): keyboard capture

While a remote-desktop canvas has focus, it sends **every** key to the remote
machine — including <kbd>Tab</kbd> and termiHub's own shortcuts — so you can use
the remote desktop as if you were sitting at it. A highlighted border shows
while the canvas holds the keyboard. A "Keyboard goes to the remote" hint
appears at the bottom for a few seconds after each capture and then fades, so
it never hides the remote's taskbar or dock; the toolbar keeps saying where the
keys go. Screen readers announce the capture in the same words.

To give the keyboard back to termiHub, press the **release chord** — by default
<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd> (on macOS the Alt key is
<kbd>Option</kbd>). The chord is never sent to the remote machine; any keys
still held there are released. Holding an extra modifier on top of the chord
still releases. The chord is shown in the canvas's description, the on-focus
hint, the remote-desktop toolbar and the shortcuts overlay (under
**Remote desktop**), always reflecting your current binding.

The release chord is a **modifier-only** chord and can be rebound in
**Settings → Keyboard → Remote desktop → Release Remote Desktop
Keyboard**. Because it is the only keyboard way out of the canvas, termiHub
refuses any binding that could trap you:

- Hold **at least two** modifier keys (<kbd>Ctrl</kbd>, <kbd>Alt</kbd>/<kbd>Option</kbd>,
  <kbd>Shift</kbd>, <kbd>Cmd</kbd>), then release them — the largest set held at
  once becomes the chord. A single modifier is rejected.
- Pressing a non-modifier key while recording is rejected; the chord must be
  modifiers only.
- The chord cannot be cleared: there is no **Clear shortcut** button and
  <kbd>Backspace</kbd> is refused. **Reset to default** restores
  <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>.
- An unusable stored value (for example from a hand-edited settings file or an
  imported shortcuts file) is ignored and the default chord applies.

### The ⌘ Command key on macOS

On macOS, <kbd>Cmd</kbd> reaches the remote machine as <kbd>Ctrl</kbd> by
default, so <kbd>Cmd</kbd>+<kbd>C</kbd>, <kbd>Cmd</kbd>+<kbd>V</kbd>,
<kbd>Cmd</kbd>+<kbd>A</kbd> and <kbd>Cmd</kbd>+<kbd>Z</kbd> copy, paste, select
all and undo on a Windows remote. <kbd>Control</kbd> still sends
<kbd>Ctrl</kbd>. The toolbar's keyboard hint says **⌘ = Ctrl**, and its **Send
Windows key** button presses the Windows key.

While the canvas holds the keyboard, the macOS menu's own ⌘ shortcuts do not
act in termiHub: <kbd>Cmd</kbd>+<kbd>Q</kbd>, <kbd>Cmd</kbd>+<kbd>H</kbd> and
<kbd>Cmd</kbd>+<kbd>M</kbd> reach the remote as <kbd>Ctrl</kbd>+<kbd>Q</kbd>,
<kbd>Ctrl</kbd>+<kbd>H</kbd> and <kbd>Ctrl</kbd>+<kbd>M</kbd>, as in Microsoft
Remote Desktop. To quit, hide or minimise termiHub, release the keyboard first
with the release chord, or use the menu bar.

To send <kbd>Cmd</kbd> as the Windows (Super) key instead, choose **Windows
key** in **Settings → Keyboard → ⌘ Command key in remote desktops sends**. The
setting applies to every remote desktop and takes effect at once. Other
platforms have no ⌘ key, so the setting is not shown there.

## Remote desktop actions

| Action                    | macOS             | Windows / Linux   |
| ------------------------- | ----------------- | ----------------- |
| Send Ctrl+Alt+Del         | unbound (palette) | unbound (palette) |
| Send Windows key          | unbound (palette) | unbound (palette) |
| Remote desktop clipboard  | unbound (palette) | unbound (palette) |
| Remote desktop files      | unbound (palette) | unbound (palette) |
| Scaling: Fit to tab       | unbound (palette) | unbound (palette) |
| Scaling: 1:1 pixel        | unbound (palette) | unbound (palette) |
| Scaling: Match window     | unbound (palette) | unbound (palette) |
| Full screen               | unbound (palette) | unbound (palette) |
| Disconnect remote desktop | unbound (palette) | unbound (palette) |

The remote desktop toolbar's actions also run from the command palette while
a connected remote desktop tab is active, and each one does exactly what its
toolbar button does. Send Windows key is listed only where the toolbar offers
it (macOS, with ⌘ sent as Ctrl), and Remote desktop files only where the
toolbar shows Files. They ship **unbound**, so every key still
reaches the remote machine; bind them in **Settings → Keyboard → Remote
desktop**. A key you bind works while the canvas holds the keyboard too: it
runs the action and is not sent to the remote. It never fires in a terminal
or any other tab.

## Keys inside lists and tabs

Besides the global shortcuts, many widgets answer to their own keys while they
have focus: a tab, a Services row, a tree row, the command palette. They are
bound to the focused widget, so they never reach a terminal, and they cannot be
rebound. The shortcuts overlay (<kbd>F1</kbd>) lists them all in its **In lists
and tabs** group, for the platform you are running on. The sections below list
the same keys; both come from one table in the code (`app/src/services/localKeys.ts`),
which is also what the widgets announce to screen readers.

## Activity bar keys

The activity bar has one Tab stop: the active view's item (the first item while
the sidebar is collapsed). <kbd>Tab</kbd> from it goes straight to the sidebar,
and <kbd>F6</kbd> lands on it as before. When an item has focus:

| Key                                 | Action                                                    |
| ----------------------------------- | --------------------------------------------------------- |
| <kbd>↑</kbd> / <kbd>↓</kbd>         | Move to the item above / below, in a bar at the side      |
| <kbd>←</kbd> / <kbd>→</kbd>         | Move to the item on the left / right, in a bar at the top |
| <kbd>Home</kbd> / <kbd>End</kbd>    | Move to the first / last item                             |
| <kbd>Enter</kbd> / <kbd>Space</kbd> | Show the item's view, or open the Settings menu           |

## Session tab keys

The tab strip has one Tab stop: the active tab. When a tab has focus:

| Key                                                                         | Action                                              |
| --------------------------------------------------------------------------- | --------------------------------------------------- |
| <kbd>←</kbd> / <kbd>→</kbd> / <kbd>Home</kbd> / <kbd>End</kbd>              | Move to another tab                                 |
| <kbd>Enter</kbd> / <kbd>Space</kbd>                                         | Show the tab; a terminal tab takes focus            |
| <kbd>Delete</kbd> / <kbd>Backspace</kbd>                                    | Close the tab, after the same confirmation as its X |
| <kbd>F2</kbd>                                                               | Rename the tab in place                             |
| <kbd>Shift</kbd>+<kbd>F10</kbd> / the Menu key                              | Open the tab's context menu                         |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>←</kbd> / <kbd>→</kbd> | Move the tab left / right                           |

<kbd>Enter</kbd> / <kbd>Space</kbd> only moves focus into a terminal; other tabs keep
focus, and <kbd>Tab</kbd> moves into their panel. Closing a tab with a live session asks
first, exactly as its **X** does (see [Closing tabs](#closing-tabs)).

The tab-group chips above the strip are a tab list too, with one Tab stop: the
shown group's chip. **N more** and **New tab group** are their own Tab stops after
it. When a chip has focus:

| Key                                                                         | Action                          |
| --------------------------------------------------------------------------- | ------------------------------- |
| <kbd>←</kbd> / <kbd>→</kbd> / <kbd>Home</kbd> / <kbd>End</kbd>              | Move to another chip in view    |
| <kbd>Enter</kbd> / <kbd>Space</kbd>                                         | Show the tab group              |
| <kbd>F2</kbd>                                                               | Rename the tab group in place   |
| <kbd>Delete</kbd> / <kbd>Backspace</kbd>                                    | Close the tab group             |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>←</kbd> / <kbd>→</kbd> | Move the tab group left / right |

## Moving tabs between panels

With two or more panels open, a tab moves into another panel without dragging:

- The tab's context menu has **Move to ▸**, which lists the other panels
  by where they sit ("Right", "Top left", or "Pane 3" when two share a place)
  and the tab each one shows.
- **Move tab to panel left / right / above / below** move the active tab from
  the keyboard or the command palette.
- **Merge panels** (in the toolbar's "…" menu and the command palette) moves
  every tab of the active panel into the panel next to it and removes the
  split. No session ends.

## Seeing and sizing panels

With two or more panels open, the active panel (the one the toolbar, the
sidebar and the panel shortcuts act on) has a frame around it and a tinted tab
strip. The toolbar's layout buttons name it: **Close panel 2 of 3**, **Split
panel 2 of 3 right**.

- Double-click a divider to give the two panels beside it the same size.
- **Grow panel width**, **Shrink panel width**, **Grow panel height** and
  **Shrink panel height** (the command palette; `Ctrl+Cmd+<Arrow>` on macOS)
  resize the active panel by 24 px from the keyboard, even while a terminal
  has focus. They act on the nearest split around the panel in that direction,
  and a screen reader hears the panel's new share.
- A focused divider also takes the arrow keys.
- **Even out panels** (in the toolbar's "…" menu and the command palette) gives
  every panel of each split the same size.
- A panel can't be dragged narrower than 160 px or lower than 96 px, so its tab
  strip and a few terminal rows stay usable.

Closing a panel that holds sessions or unsaved editors asks first, and leads
with **Merge into …**, which keeps them all. **Close and end N sessions** is the second choice. Only **Never** in **Ask before closing a live
session** closes such a panel without asking.

## Closing tabs

**Ending a shell closes its tab.** When you end a local, WSL or Docker shell on
purpose (`exit`, <kbd>Ctrl</kbd>+<kbd>D</kbd>), its tab closes, with the usual
**Reopen** toast. That holds after a failed or interrupted command too: bash,
zsh and fish then end with that command's status (1 after a `grep` without a
match, 130 after <kbd>Ctrl</kbd>+<kbd>C</kbd>), and termiHub reads from the
shell's command marks (OSC 133) that the shell ended at its prompt. A shell
that exits with an error of its own, `exit 3` typed on purpose, a dropped
connection, an SSH logout and a serial or telnet session keep their tab and its
"Session ended" strip, so you can see what happened. Without shell integration,
only exit code 0 closes the tab. To keep every tab open, set
**Settings → Safety prompts → When a shell exits normally** to **Keep the tab
open**.

**Closing a tab asks only while a program runs.** With **Ask before closing a
live session** on **Only when a program is running** (the default), closing a
shell that sits at its prompt closes at once. Closing one that runs a program
asks, and names the program: "“make” is still running in “build”. Closing the
tab ends it." Closing a panel, tab group or window counts the running programs
apart from the other sessions, and a window whose shells all sit at their
prompt closes without asking.

termiHub knows a program runs from the shell's command marks (OSC 133), which
the connection's **Shell integration** setting turns on. A local shell on macOS
or Linux that does not send them is asked of the operating system instead:
whether the shell itself or another program (and which) holds the terminal.
Any other shell that does not send them (cmd and local shells on Windows, an
SSH host shell without integration) still asks every time: termiHub never
assumes a session is idle when it cannot tell. A program
started in the background (`sleep 100 &`) does not count as running. The other
choices (**Always**, **Only for keyboard shortcuts**, **Only for mouse closes**,
**Never**) ask whatever the session is doing.

## Services list keys

In the Services sidebar, the keys act on the focused row. <kbd>Space</kbd> takes the
same step as the row's run button, whichever it shows now: **Start**, **Stop**,
**Retry** after an error, or **Restart** while saved changes wait for a restart.

| Key                                                                         | Action                                                                         |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>Home</kbd> / <kbd>End</kbd>              | Move to another row                                                            |
| <kbd>Space</kbd>                                                            | Start, stop, retry or restart the service — whatever its run button offers now |
| <kbd>Enter</kbd>                                                            | Edit the service                                                               |
| <kbd>Delete</kbd>                                                           | Delete the service                                                             |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Move the service, or a folder, up or down within its group                     |
| <kbd>←</kbd> / <kbd>→</kbd>                                                 | Close or open a folder; from a service in a folder, go to the folder           |

## Saved-item list keys

The lists of saved items (Automations, Schedules, Workspaces, Services, Recent,
Network monitors and Plugins) act on the focused row. Every row has one menu: the
right-click menu, the row's **…** button and <kbd>Shift</kbd>+<kbd>F10</kbd> open
the same items, in the same words in every list.

| Key                                                                         | Action                                                                                     |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>Home</kbd> / <kbd>End</kbd>              | Move to another row                                                                        |
| <kbd>Enter</kbd>                                                            | Open the item's editor, or launch it where launching is its main action                    |
| <kbd>Space</kbd>                                                            | Run or stop an automation, switch a schedule on or off, or pause, resume or stop a monitor |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Enter</kbd>                             | Automations: run the automation, as Space does                                             |
| <kbd>Shift</kbd>+<kbd>F10</kbd> / the Menu key                              | Open the row's menu (the same menu as right-click and its … button)                        |
| <kbd>F2</kbd>                                                               | Rename the item in place                                                                   |
| <kbd>Delete</kbd> / <kbd>Backspace</kbd>                                    | Delete the item, after the same confirmation (and Undo) as the menu's Delete…              |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Move the item up / down, where the list keeps your order                                   |

<kbd>Space</kbd> runs the row's run control, as on a connection or a service: it runs an
automation, or stops it while it runs, switches a schedule on or off (switching one on
the first time still asks you to confirm it), and starts, pauses, resumes or stops a network
monitor, as its hover button does. The menu shows the key on that item.

<kbd>F2</kbd> works wherever the item has a name you can change; <kbd>Delete</kbd> and
the menu's **Delete…** ask first (unless you chose not to be asked) and offer Undo.
Automations, Schedules and Workspaces keep the order you give them: drag a row onto
another, or use the move keys or the menu's **Move up** / **Move down**, as in the
Connections tree. The order is saved.

In the lists with folders (Automations, Workspaces and Services), <kbd>←</kbd> closes a
folder and, from a row inside one, goes to its folder; <kbd>→</kbd> opens a folder. On a
folder, <kbd>Enter</kbd> opens or closes it, <kbd>F2</kbd> renames it, <kbd>Delete</kbd>
deletes it (what it held moves a level up) and the move keys move it among its sibling
folders.

In the workspace editor's layout designer, a tab moves with the same move keys on its
handle: past the first or last tab of its panel it moves into the panel before or after.
Dragging the handle onto another tab or panel moves it there.

## Processes dialog keys

In **View processes** (the host menu of the status bar's monitoring figures), the
keys act on the focused process row. Every row has one menu: the right-click menu,
the row's **…** button, <kbd>Shift</kbd>+<kbd>F10</kbd> and the Menu key open the
same items: **Send signal…**, **Copy PID** and **Copy row**.

| Key                                                            | Action                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------- |
| <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>Home</kbd> / <kbd>End</kbd> | Move to another row                                                 |
| Typing a name                                                  | Jump to the next process whose name starts with it                  |
| <kbd>Shift</kbd>+<kbd>F10</kbd> / the Menu key                 | Open the row's menu (the same menu as right-click and its … button) |
| <kbd>Delete</kbd> / <kbd>Backspace</kbd>                       | Ask **Send signal to process?** with SIGTERM preselected            |

## Automation step keys

In the automation editor, a step's handle (the grip at the start of its row) answers
to the same move keys as the saved-item lists, plus two that take a step into or out
of a condition or loop:

| Key                                                                         | Action                                                             |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Move the step up / down in its list                                |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>←</kbd>                | Move the step out of its condition or loop, to just after it       |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>→</kbd>                | Move the step into the end of the condition or loop right above it |
| <kbd>Delete</kbd>                                                           | Delete the step (Undo brings it back)                              |

The step's **…** menu has the same moves with their keys beside them: **Move up**,
**Move down**, **Move out**, **Move into** the condition or loop right above, and
**Move to** any list of the automation (its steps, a condition's Then or Otherwise, a
loop's Do). **Wrap in condition** and **Wrap in loop** put the step into a new
container that takes its place. You can also drag a step by its handle into any list,
or out of one. After a delete, **Undo** brings the step back.

## Command palette keys

The command palette (<kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>P</kbd>) keeps focus in its
search field. While it is open:

| Key                                                                                                      | Action                                                                                        |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>PageUp</kbd> / <kbd>PageDown</kbd> / <kbd>Home</kbd> / <kbd>End</kbd> | Move to another result                                                                        |
| <kbd>Enter</kbd>                                                                                         | Run or open the highlighted result; with no match, connect to a typed host or search Settings |
| <kbd>Alt</kbd>+<kbd>Enter</kbd>                                                                          | On a connection that is already open, open another session (Enter goes to its tab)            |
| <kbd>Backspace</kbd>                                                                                     | With an empty search in a sub-list, go back to the main list                                  |
| <kbd>Shift</kbd>+<kbd>F10</kbd> / the Menu key                                                           | On a Recent result, open its menu (Remove from history, Clear history…)                       |
| <kbd>Delete</kbd>                                                                                        | With an empty search, remove the highlighted Recent result (Undo brings it back)              |
| <kbd>Esc</kbd>                                                                                           | Close the palette                                                                             |

<kbd>PageUp</kbd> / <kbd>PageDown</kbd> move the highlight by the rows that fit in
the list as it is shown, and stop at the first and last result. Quick connect's
suggestions, the workspace editor's connection picker and the key file field's
list page the same way.

When nothing matches, <kbd>Enter</kbd> searches Settings for what was typed. When the
search reads as a host (`db01.example.com`, `10.0.0.5`, `admin@db01`, `db01:2222`),
the palette offers the Connections search's two buttons: "Connect to …" first, and
<kbd>Enter</kbd> takes that (an SSH quick connect, as in Recent sessions), then "Save as
new connection…", which opens a new SSH connection with the host, and the user and port
when typed, filled in.

The palette also lists every **open tab** of the window, in any panel or tab group,
with where it is and its status. <kbd>Enter</kbd> on one brings its group, panel and
tab to the front and focuses it. A saved connection that already has an open tab
goes to that tab too, and says where it is; <kbd>Alt</kbd>+<kbd>Enter</kbd> (or
<kbd>Alt</kbd>+click) opens another session instead. **Go to tab…** (unbound; bind
it under **Settings → Keyboard**) opens the palette on the open tabs alone.
**Move tab to tab group…** (also unbound) opens it on the window's other tab groups
and **New tab group**; <kbd>Enter</kbd> moves the active tab there.

### Palette commands you can give a key

Every command the palette runs can get a key. The ones below ship with **no
key**: **Settings → Keyboard** lists each as "Not set" in its group (the **Not
set** chip lists them on their own), and finds
it by the same words the palette does ("ssh" finds New connection…). Once
bound, the key runs the command from anywhere, and it shows wherever the
command is offered: the palette row, the gear menu, the activity bar's
tooltips and **More** menu, the Connections **New** menu, Leave workspace, the
notification bell, the transfers item, the Network tools' launchers and the
start screen's buttons. A picker's key opens the palette on that picker, as
**Go to tab…** does.

| Group                 | Commands                                                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| General               | Review plugin updates, Leave workspace, Customize layout…, Open connections, Recent notifications                                                                   |
| Connections           | New connection…, Quick connect…, New remote agent…, Import from another tool…, Restore from backup…                                                                 |
| Connections (pickers) | Browse files on…, Toggle favorite…, New service…, Use SSH connection as remote agent…                                                                               |
| Navigation / split    | Show connections, Show file browser, Show recent sessions, Show workspaces, Show automations, Show network tools, Show plugins, Open transfer view…, Show transfers |
| Terminal (pickers)    | Move tab to window…, Move all tabs to window…                                                                                                                       |
| Network tools         | Ping host…, Traceroute…, Ping sweep…, Port check…, DNS lookup…, Wake-on-LAN…, View open ports                                                                       |
| Help                  | Documentation, Release notes for this version, Report a problem…, Log viewer, Crash reports…, Export diagnostics…, About termiHub, Updates                          |

A key bound to a view a setting turned off, to **Review plugin updates** while
none waits, or to **Leave workspace** outside a workspace does nothing.

## File transfer list keys

Each pane of the file transfer view is a multi-selectable list, with the Files
sidebar's filter box, Name / Modified / Size sort headers and a hidden-files toggle
above it. Right-click a row for the File browser's file menu, led by **Copy to** the other
pane (<kbd>F5</kbd>); double-click a file to open it in the editor; drop
rows from the other pane onto a folder row to copy them into that folder. When a
pane's list has focus:

| Key                                                                                                      | Action                                                                                                                |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>PageUp</kbd> / <kbd>PageDown</kbd> / <kbd>Home</kbd> / <kbd>End</kbd> | Move to another row (add Shift to extend the selection)                                                               |
| <kbd>Space</kbd>                                                                                         | Select or unselect the row                                                                                            |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>A</kbd>                                                              | Select all rows                                                                                                       |
| <kbd>Enter</kbd>                                                                                         | Open the folder, or the file in the editor                                                                            |
| <kbd>Backspace</kbd>                                                                                     | Go up one folder                                                                                                      |
| <kbd>F5</kbd>                                                                                            | Copy the selection to the other pane                                                                                  |
| <kbd>←</kbd> / <kbd>→</kbd>                                                                              | Move to the left / right pane's list; each pane keeps its cursor                                                      |
| <kbd>A–Z</kbd> / <kbd>0–9</kbd>                                                                          | Type a name to jump to the next row that starts with it                                                               |
| <kbd>F2</kbd>                                                                                            | Rename the row                                                                                                        |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Z</kbd>                                                              | Undo the last rename, permissions or owner change on this side                                                        |
| <kbd>Delete</kbd> / <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Backspace</kbd>                                  | Delete the selected rows like the menu's Delete: on this computer to the Trash, on a remote host after a confirmation |
| <kbd>Shift</kbd>+<kbd>Delete</kbd> / <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Alt</kbd>+<kbd>Backspace</kbd>  | Delete the selected rows permanently, skipping the Trash, after a confirmation                                        |
| <kbd>Shift</kbd>+<kbd>F10</kbd> / the Menu key                                                           | Open the row's actions menu (the right-click menu)                                                                    |
| <kbd>Esc</kbd>                                                                                           | Clear the selection                                                                                                   |

The Files sidebar and the transfer panes share one file list, so selection, type-ahead,
inline rename and drag work the same in both. Type-ahead works as in the Files sidebar: type the first letters of a name quickly to
jump to the next row that starts with them, or press one letter again to step to the
next match. A short pause starts a new search. <kbd>Space</kbd> toggles the
row, except while you are typing a name that contains a space.

<kbd>←</kbd> and <kbd>→</kbd> jump straight between the two lists instead of tabbing
through the toolbar, path bar and filter between them; the list you land on announces
its pane and folder. They are plain arrows on purpose: the modified arrows already
mean Back / Forward (<kbd>Alt</kbd>+<kbd>←</kbd>, <kbd>Cmd</kbd>+<kbd>←</kbd> on macOS),
Focus panel, tab reordering or, on Linux desktops, workspace switching, and
<kbd>F6</kbd> moves between the window's regions. While the remote pane has no session
picked, <kbd>→</kbd> lands on its session picker.

## Transfers panel keys

The Transfers panel's list, and the transfer list in a remote desktop's Files popover,
is one Tab stop, like the sidebar lists. Each control names the file it acts on
("Pause report.pdf", "Remove report.pdf from the list"). When a row has focus:

| Key                              | Action                                                          |
| -------------------------------- | --------------------------------------------------------------- |
| <kbd>↑</kbd> / <kbd>↓</kbd>      | Move to the row above or below                                  |
| <kbd>Home</kbd> / <kbd>End</kbd> | Move to the first or last row                                   |
| <kbd>→</kbd> / <kbd>←</kbd>      | Move to the row's controls and along them; ← returns to the row |
| <kbd>Enter</kbd>                 | Open or close a folder row's files                              |
| <kbd>Shift</kbd>+<kbd>F10</kbd>  | Open the row's menu, the one its right-click and "…" open       |
| <kbd>A–Z</kbd> / <kbd>0–9</kbd>  | Type a name to jump to the next row that starts with it         |

When a removed row had focus, the row now in its place takes it. Minimizing the panel
moves focus to the status-bar Transfers item, and the panel does not collapse by itself
while focus is in it.

## Terminal search keys

In the terminal's search bar:

| Key                                                                                | Action                        |
| ---------------------------------------------------------------------------------- | ----------------------------- |
| <kbd>Enter</kbd>                                                                   | Go to the next match          |
| <kbd>Shift</kbd>+<kbd>Enter</kbd>                                                  | Go to the previous match      |
| <kbd>Alt</kbd>+<kbd>C</kbd> (macOS: <kbd>Option</kbd>+<kbd>Cmd</kbd>+<kbd>C</kbd>) | Toggle Match case             |
| <kbd>Alt</kbd>+<kbd>W</kbd> (macOS: <kbd>Option</kbd>+<kbd>Cmd</kbd>+<kbd>W</kbd>) | Toggle Match whole word       |
| <kbd>Alt</kbd>+<kbd>R</kbd> (macOS: <kbd>Option</kbd>+<kbd>Cmd</kbd>+<kbd>R</kbd>) | Toggle Use regular expression |
| <kbd>Esc</kbd>                                                                     | Close the search bar          |

The option keys are the editor's find keys; the macOS keys are in brackets. The
Find in terminal shortcut opens the bar, or focuses it and selects the query when
it is already open. The count stops at 5,000 matches and then reads "5,000+".

**Find next in terminal** and **Find previous in terminal** step through the
matches while focus stays in the terminal:

| Action                    | macOS         | Windows / Linux |
| ------------------------- | ------------- | --------------- |
| Find next in terminal     | `Cmd+G`       | Not set         |
| Find previous in terminal | `Cmd+Shift+G` | Not set         |

They also work in the search field, the same as <kbd>Enter</kbd> and
<kbd>Shift</kbd>+<kbd>Enter</kbd>. When the bar is closed, the first press opens
it with the last query; when nothing has been searched yet, the field takes
focus. On Windows and Linux every key belongs to the terminal's programs, so
these ship without a key: bind one in **Settings → Keyboard**.

## File editor keys

While a file editor has focus, these keys save the file and open Monaco's
find, replace and go-to-line boxes. **Save** saves whichever editor is open,
so the same key also saves a connection, tunnel, file server or workspace
editor tab. They are app shortcuts: the command palette
lists them while a file editor tab is active, the editor's right-click menu
shows them, and **Settings → Keyboard → File editor** rebinds them. They work
only inside a file editor, so a focused terminal keeps
<kbd>Ctrl</kbd>+<kbd>S</kbd>, <kbd>Ctrl</kbd>+<kbd>F</kbd>,
<kbd>Ctrl</kbd>+<kbd>H</kbd> and <kbd>Ctrl</kbd>+<kbd>G</kbd> for its programs.
**Revert to saved** has no key by default, so it cannot discard edits by
accident; bind one in Settings if you want it.

| Action          | macOS                                         | Windows / Linux              |
| --------------- | --------------------------------------------- | ---------------------------- |
| Save            | <kbd>Cmd</kbd>+<kbd>S</kbd>                   | <kbd>Ctrl</kbd>+<kbd>S</kbd> |
| Find in file    | <kbd>Cmd</kbd>+<kbd>F</kbd>                   | <kbd>Ctrl</kbd>+<kbd>F</kbd> |
| Replace in file | <kbd>Option</kbd>+<kbd>Cmd</kbd>+<kbd>F</kbd> | <kbd>Ctrl</kbd>+<kbd>H</kbd> |
| Go to line…     | <kbd>Ctrl</kbd>+<kbd>G</kbd>                  | <kbd>Ctrl</kbd>+<kbd>G</kbd> |
| Revert to saved | Not set                                       | Not set                      |

Monaco's own command palette and right-click menu are off, so the app's palette
and menu are the only ones; <kbd>F1</kbd> in the editor shows the keyboard
shortcuts, as it does everywhere outside a terminal.

## Editor tab keys

The connection, tunnel, file server and workspace editors answer to the same
keys from any of their fields, jump-host fields included:

| Key                                         | Action                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| <kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+<kbd>S</kbd> | Save (never Save and connect or Save and start), from any field          |
| <kbd>Enter</kbd>                            | In a single-line field: the highlighted footer button (not in workspace) |
| <kbd>Esc</kbd>                              | Cancel, asking first when there are unsaved changes (not in workspace)   |

<kbd>Cmd</kbd>+<kbd>S</kbd> on macOS and <kbd>Ctrl</kbd>+<kbd>S</kbd> on Windows and
Linux is the file editor's **Save** key: rebinding it in **Settings → Keyboard
→ File editor** moves Save in every editor tab, and the Save button's tooltip shows
the key. While Save cannot save yet, the key does what a click does: it saves
nothing and the footer says what is still needed. A multi-line field or an open
list keeps <kbd>Enter</kbd> for itself.

## Log Viewer search keys

The Log Viewer's search answers to:

| Key                                         | Action                                                           |
| ------------------------------------------- | ---------------------------------------------------------------- |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>F</kbd> | Anywhere in the Log Viewer: focus its search and select its text |
| <kbd>Esc</kbd>                              | In the search field: clear the search                            |

The key belongs to the Log Viewer, so a focused terminal keeps
<kbd>Cmd</kbd>+<kbd>F</kbd> for its own find. The part of each entry the
search matched is highlighted, the same as in every other search.

## Settings search keys

Opening Settings with its shortcut (<kbd>Cmd</kbd>+<kbd>,</kbd> /
<kbd>Ctrl</kbd>+<kbd>,</kbd>) or from the command palette puts focus in its
search field. A link to one setting or section focuses that instead. Anywhere
in Settings:

| Key                                         | Action                                        |
| ------------------------------------------- | --------------------------------------------- |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>F</kbd> | Focus the settings search and select its text |
| <kbd>Esc</kbd>                              | In the search field: clear the search         |

The key belongs to Settings, so a focused terminal keeps <kbd>Cmd</kbd>+<kbd>F</kbd>
for its own find. While you type, a screen reader hears how many settings and
shortcuts match.

## Sidebar search keys

Every sidebar view with a search (Connections, Services, Workspaces,
Automations, Recent sessions, Network tools and Plugins) answers to the same
keys:

| Key                                         | Action                                                              |
| ------------------------------------------- | ------------------------------------------------------------------- |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>F</kbd> | Anywhere in the sidebar: focus its search and select its text       |
| <kbd>Enter</kbd>                            | In the search field: open the top hit, the same as Enter on its row |
| <kbd>↓</kbd>                                | In the search field: move to the first result                       |
| <kbd>Esc</kbd>                              | In the search field: clear the search; on an empty field, leave it  |

The find key belongs to the sidebar, so a focused terminal keeps
<kbd>Cmd</kbd>+<kbd>F</kbd> for its own find. From the first result, the
list's own keys take over.

## Workspace editor keys

The group tabs in the workspace editor answer to:

| Key               | Action                                                       |
| ----------------- | ------------------------------------------------------------ |
| <kbd>F2</kbd>     | Rename the group (Enter does the same on the selected group) |
| <kbd>Delete</kbd> | Remove the group, when there is more than one                |

## Notification keys

Toasts sit in the **Notifications** region. Besides <kbd>F6</kbd>, a key moves
focus straight into them; it is not a terminal key, so it works while a
terminal has focus:

| Key                                                                                                   | Action                                                        |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F8</kbd> (macOS: <kbd>Option</kbd>+<kbd>Cmd</kbd>+<kbd>T</kbd>) | While a notification shows: move focus into the notifications |
| <kbd>Esc</kbd>                                                                                        | In a notification: go back to where you were                  |

## Connection and agent tree keys

The Connections tree and the Remote Agents tree act on the focused row. These
keys are bound to the row itself, so they never fire while a terminal has focus.

| Key                                                                         | Action                                                                      |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>Home</kbd> / <kbd>End</kbd>              | Move to another row                                                         |
| <kbd>←</kbd> / <kbd>→</kbd>                                                 | Collapse / expand a folder, or move to its parent / first child             |
| <kbd>Enter</kbd> / <kbd>Space</kbd>                                         | Connect, or open / close the folder                                         |
| <kbd>Shift</kbd>+<kbd>F10</kbd> / the Menu key                              | Open the row's menu (the same menu as right-click and its … button)         |
| <kbd>F2</kbd>                                                               | Rename the connection, folder or agent in place                             |
| <kbd>Delete</kbd> / <kbd>Backspace</kbd>                                    | Delete the row, after the same confirmation (and Undo) as the menu's Delete |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Move the connection, folder or agent up / down                              |
| <kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd>                                | Connections: extend the selection to the row above / below                  |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Space</kbd>                             | Connections: add the row to the selection, or take it out                   |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>A</kbd>                                 | Connections: select every connection the tree shows                         |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>D</kbd>                                 | Connections: duplicate the row, or every selected row                       |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>C</kbd>                                 | Connections: copy the row, or every selected row                            |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>V</kbd>                                 | Paste copied connections into the folder, or into the row's folder          |
| <kbd>Esc</kbd>                                                              | Clear the selection                                                         |

The row menu's **Edit…** opens the connection's editor. On an agent, the keys work on its
header row. <kbd>Shift</kbd>+<kbd>F10</kbd> works on
every platform, including macOS keyboards without a Menu key. After a delete, focus
moves to the next row (or the last one); closing a menu or cancelling a delete puts
focus back on the row.

With more than one connection selected, a "3 selected · Clear" line shows under the
**Saved** header, and the menu's **Delete**, **Duplicate**, **Copy** and **Move to folder**
name the count and act on the whole selection. A selection only ever holds rows the tree shows: rows hidden by
the filter or a collapsed folder drop out of it.

A duplicate appears right after its original, selected and focused, so <kbd>F2</kbd>
renames it at once. It keeps the original's saved password and passphrase; when saved
passwords are locked, a message says the password was not copied. **Copy** holds
the connections, and **Paste** (in a folder's or the tree's menu, or with
<kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>V</kbd>) adds copies of them to that folder under
their own names, for example to keep the same host in both "Prod" and "Customer A".

For a large tree, the **⋯** menu in the **Saved** header has **Collapse all folders**
and **Expand all folders** (either clears the filter first), and
<kbd>Alt</kbd>+click on a folder opens or closes it together with every folder inside it.
A collapsed folder shows how many connections it holds, subfolders included, and a
screen reader reads it as "Dev, 12 connections". An open, empty folder says so and
offers **New connection**.

**Sort by name** (in a folder's menu, the tree's menu, or the **⋯** menu for the top
level) puts that folder's subfolders and connections in natural name order, so "web2"
comes before "web10". It sorts one level and is saved; the toast's **Undo** puts the old
order back.

Renaming a folder (with <kbd>F2</kbd> or the menu's **Rename** item) turns its row into
a text field. <kbd>Enter</kbd> saves the new name and <kbd>Escape</kbd> cancels; either
way focus goes back to the folder's row. An empty name, or a name another folder or
connection next to it already uses, is refused with a message under the field.

## File browser list keys

The file list in the Files sidebar is a multi-selectable list. When a row has focus:

| Key                                                                                                      | Action                                                                                                                |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| <kbd>↑</kbd> / <kbd>↓</kbd> / <kbd>PageUp</kbd> / <kbd>PageDown</kbd> / <kbd>Home</kbd> / <kbd>End</kbd> | Move to another row (add Shift to extend the selection)                                                               |
| <kbd>Space</kbd>                                                                                         | Select or unselect the row                                                                                            |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>A</kbd>                                                              | Select all rows                                                                                                       |
| <kbd>Enter</kbd>                                                                                         | Open the folder, or open the file for editing                                                                         |
| <kbd>F2</kbd>                                                                                            | Rename the row                                                                                                        |
| <kbd>Backspace</kbd>                                                                                     | Go up one folder                                                                                                      |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>C</kbd>                                                              | Copy the selected rows                                                                                                |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>X</kbd>                                                              | Cut the selected rows                                                                                                 |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>V</kbd>                                                              | Paste into the current folder                                                                                         |
| <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Z</kbd>                                                              | Undo the last move, rename, permissions or owner change                                                               |
| <kbd>Delete</kbd> / <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Backspace</kbd>                                  | Delete the selected rows like the menu's Delete: on this computer to the Trash, on a remote host after a confirmation |
| <kbd>Shift</kbd>+<kbd>Delete</kbd> / <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Alt</kbd>+<kbd>Backspace</kbd>  | Delete the selected rows permanently, skipping the Trash, after a confirmation                                        |
| <kbd>Shift</kbd>+<kbd>F10</kbd> / the Menu key                                                           | Open the row's actions menu (the right-click menu)                                                                    |
| <kbd>A–Z</kbd> / <kbd>0–9</kbd>                                                                          | Type a name to jump to the next row that starts with it                                                               |
| <kbd>Esc</kbd>                                                                                           | Clear the selection                                                                                                   |

<kbd>Shift</kbd>+<kbd>F10</kbd> works on every platform, including macOS keyboards
without a Menu key. When the focused row is part of a multi-selection, the menu offers
the actions for the whole selection. With the mouse, the **⋯** button that appears when
you hover over a row opens the same actions; it is not a Tab stop.

Copy, cut and delete act on the selected rows, or on the focused row when none is
selected; paste puts the copied or cut files into
the folder you are browsing. On macOS, <kbd>Cmd</kbd>+<kbd>Backspace</kbd> deletes, as in
Finder; a plain <kbd>Backspace</kbd> still goes up one folder. While you rename a row or
type in the filter or path bar, these keys edit the text instead. The row menus show
each key next to its action.

## Back and forward in the file browsers

The Files sidebar and each pane of the file transfer view remember the folders you
opened, so you can go back to where you just were, like in Finder or Explorer. The
**←** and **→** buttons sit before **Up**; their tooltips name the folder they open,
and they are greyed out when there is none. While the browser or the pane has focus:

| Key                                                                                             | Action                      |
| ----------------------------------------------------------------------------------------------- | --------------------------- |
| <kbd>Alt</kbd>+<kbd>←</kbd> (macOS: <kbd>Cmd</kbd>+<kbd>[</kbd> or <kbd>Cmd</kbd>+<kbd>←</kbd>) | Back to the previous folder |
| <kbd>Alt</kbd>+<kbd>→</kbd> (macOS: <kbd>Cmd</kbd>+<kbd>]</kbd> or <kbd>Cmd</kbd>+<kbd>→</kbd>) | Forward again               |
| The mouse's back / forward buttons                                                              | Back / forward              |

Every way of changing folders counts: opening a folder row, a breadcrumb, the typed
path, a bookmark, **Up** and **Go to the terminal's folder**. When the browser
follows the terminal's folder on its own, that adds nothing, so **Back** returns to
where you went, not where the shell went. Each terminal session has its own history,
and a transfer pane starts a fresh one when you pick another session. The history is
kept in memory only. While you type in the filter, the path or a new name, the keys
edit the text instead. On macOS, <kbd>Cmd</kbd>+<kbd>←</kbd> / <kbd>→</kbd> also work on
keyboards without a plain <kbd>[</kbd> key, such as German ones. You can rebind both
keys in **Settings → Keyboard** ("File browser: back" / "File browser:
forward").

<kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Z</kbd> in a focused file list undoes the last move, rename,
permissions change or owner change there, like the notification's **Undo**; rebind it as "File browser: undo move or rename".

## Customizing shortcuts: the overlay and the recorder

The shortcuts overlay (<kbd>Ctrl</kbd>+<kbd>F1</kbd> / <kbd>Cmd</kbd>+<kbd>K</kbd>
<kbd>Cmd</kbd>+<kbd>S</kbd>, or <kbd>F1</kbd> outside a terminal) is a searchable, read-only cheat sheet. It shows
one **Shortcut** column with the bindings of the platform you are running on,
including your own overrides. To change a binding, use its **Edit shortcuts…**
button, which opens **Settings → Keyboard** — the panel with the
interactive editor. A row that does not work everywhere says where it works:
**Terminal tabs**, **Except in text fields and editors**, **Not in a focused
terminal**, **Focused remote desktop**, **Focused file browser** or **Focused
file editor**. A shortcut you changed is marked **Changed**. The overlay lists
only the actions that have a key and ends with one line, "N actions have no
key. Set one in Settings ▸ Keyboard"; the link opens **Settings → Keyboard**
with only those rows. A search by name still finds an action with no key, and
shows it as **Not set**. The overlay,
**Settings → Keyboard** and the saved cheat sheet list the same groups, names,
places and **Changed** marks; a search that finds nothing offers **Clear
search** in both the overlay and Settings.

The overlay and the saved cheat sheet end with an **Automations** group: each
automation whose hotkey can start it (its triggers are on), with that hotkey.
A search by name or by keys finds it there too. In the overlay, **Change**
opens the automation's editor on its triggers. An automation's hotkey reads
the same as every other key: <kbd>Option</kbd>+<kbd>Shift</kbd>+<kbd>Cmd</kbd>+<kbd>K</kbd>
on macOS, <kbd>Win</kbd> (Windows) or <kbd>Super</kbd> (Linux) for that key
elsewhere, in its row, its editor, the command palette (at the end of its
row, where a command shows its key) and the overlay.

Shortcuts are dispatched by where focus is. Copy, paste and select-all step
aside when a text field or an editor (such as the built-in file editor) has
focus, so that field handles the key itself; terminal-only actions such as find
and clear fire only in a terminal tab, so the editor's own find
(<kbd>Cmd</kbd>+<kbd>F</kbd> / <kbd>Ctrl</kbd>+<kbd>F</kbd>) keeps working.

**Save HTML cheat sheet** in that panel saves a self-contained, printable
HTML page (`termihub-shortcuts.html` by default) for this platform: one row
per action that has a key, with all of its keys, where it works, and
**Changed** on the shortcuts you changed, then one line counting the actions
with no key; open it in a browser to print it or save it as PDF. Check **All platforms** first to list the Win / Linux and macOS
bindings side by side, for example to share with someone on another OS.

At the top of that editor sit **Save HTML cheat sheet** and the **Import /
export keyboard shortcuts** row with **Import shortcuts…** and **Export
shortcuts…**. Right above the table, **Find a shortcut by name or key** and
**Changed only · N** and **Not set · N** stay pinned while the table scrolls,
and a search brings the first matching group into view. **Changed only** lists
just the shortcuts you changed, N of them, each tagged **Changed**; the search
also finds them by "changed" or "custom". **Not set** lists just the shortcuts
with no key; with **Changed only** too, the ones you cleared.
A shortcut that a **Settings** search lists opens this editor with the whole
table showing, scrolled to its row, with focus on the row and a brief
highlight. An action without a shortcut reads **Not set** there, as it does in
the table.

In that editor, each row shows its binding with a **Change** label. Click it —
or <kbd>Tab</kbd> to it and press <kbd>Enter</kbd> or <kbd>Space</kbd> — to
**record** a new shortcut:

- Press a single combination (e.g. <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd>)
  and it is captured after a brief pause.
- To record a **chord** — a two-step sequence like the default
  <kbd>Cmd</kbd>+<kbd>K</kbd> <kbd>Cmd</kbd>+<kbd>S</kbd> — press the first
  combination, then the second before the pause elapses. The cell shows the
  captured combos live while recording, and the chord finalizes as soon as the
  second combination is pressed.
- <kbd>Backspace</kbd> before any key unbinds the action; during a chord it
  removes the last captured combo. <kbd>Esc</kbd> or the row's **Cancel**
  button cancels recording.
- A bare <kbd>Tab</kbd> or <kbd>Shift</kbd>+<kbd>Tab</kbd> is reserved for
  moving focus: pressing it leaves recording without changing the shortcut, so
  the recorder never traps the keyboard. Combined with <kbd>Ctrl</kbd>,
  <kbd>Alt</kbd>/<kbd>Option</kbd> or <kbd>Cmd</kbd> (e.g. <kbd>Ctrl</kbd>+<kbd>Tab</kbd>), Tab is
  recorded like any other key.
- Keyboard layouts with <kbd>Option</kbd> / <kbd>AltGr</kbd> characters and
  dead keys (a German Mac types "@" with <kbd>Option</kbd>+<kbd>L</kbd>) record
  the key itself, so <kbd>Option</kbd>+<kbd>L</kbd> is stored as Alt+L and
  fires on that key again. A dead key that is not a letter or digit (´ ` ^ on a
  German layout) produces no key of its own and is refused with a reason.
- Every other key needs <kbd>Ctrl</kbd>, <kbd>Alt</kbd>/<kbd>Option</kbd> or <kbd>Cmd</kbd>
  (<kbd>Shift</kbd> alone does not count): a plain letter, digit,
  <kbd>Space</kbd> or <kbd>Enter</kbd> would fire while you type in a field or
  a terminal, so the recorder refuses it with the reason and leaves the
  shortcut unchanged. Actions that fire only in their own view (file browser,
  file editor, remote desktop) accept a plain key, such as
  <kbd>Delete</kbd> in the file browser. The automation hotkey field follows
  the same rules.
- A plain function key (<kbd>F1</kbd>–<kbd>F24</kbd>, with or without
  <kbd>Shift</kbd>) is refused for an action that fires while a terminal has
  focus: terminal programs keep those keys (see
  [Function keys belong to the terminal program](#function-keys-belong-to-the-terminal-program)).
  Add <kbd>Ctrl</kbd>, <kbd>Alt</kbd>/<kbd>Option</kbd> or <kbd>Cmd</kbd>. Actions that already
  yield to a focused terminal (their row says so) accept the plain key.
- A shell-reserved key (see
  [Terminal-focus pass-through](#terminal-focus-pass-through)) is set, but
  while pass-through is on a line under the row says it stays with the shell
  while a terminal has the focus, with the automation hotkey field's words.
  **Use Ctrl+Shift+R** (the same keys with <kbd>Shift</kbd>) takes the variant
  that also works in terminals, when no other action has it. Actions that
  never fire in a terminal (file editor, file browser, remote desktop) are not
  warned. Any row whose binding the shell keeps reads "Not in a focused
  terminal: the program there keeps the key", and loses that note when
  pass-through is switched off.
- A combination another action or an automation's hotkey already uses is
  explained in a line under the row, naming that action or automation; the
  automation hotkey field checks app shortcuts the same way. **Show** goes to
  the other row or opens the automation. **Reassign** moves the keys to this
  row (the other action loses them, or the automation loses its hotkey
  trigger, with an Undo toast); **Cancel** keeps both unchanged.
- Each row's **Clear shortcut** button (×) unbinds the action and offers Undo.
  An unchanged row reads **Default**; once you change it, that becomes a
  **Reset to default** button that restores the built-in binding. When another
  action holds that default by now, the reset asks first, with the same line,
  **Reassign** and **Cancel** as a recording.
- A row whose key another action also has (left by an update's new default, an
  import or a restored backup) keeps a line under it: "Also used by …. Only …
  runs." Only the first declared action fires on a shared key. **Show** goes to
  the other row; **Change** records a new key. While any key is shared, the
  **Keyboard** entry of the Settings nav carries an attention dot.
- Screen readers hear when recording starts and what the binding became
  (set, cleared, reset or canceled); a conflict or a refused key is announced
  as an alert and leaves the binding unchanged.

Recorded chords fire through the same chord matcher the built-in defaults use.

## Restoring the safer defaults

If a user has previously customized their bindings into a conflicting state,
**Settings → Keyboard → Reset this page (N changed)** clears every changed
shortcut and re-applies the conflict-avoiding defaults, together with the
page's changed switches. N counts both, as the Settings **Changed · N** chip
does. It resets at once and offers one **Undo** that brings back the switches
and the shortcuts, like the page reset on every other Settings page.

## Exporting and importing shortcuts

**Settings → Keyboard → Export shortcuts…** saves your custom bindings to a
JSON file (without a custom binding it is off and says why, so no empty file is written), together with the system it was exported on (`"platform": "mac"`,
`"windows"` or `"linux"`).

**Import shortcuts…** replaces your custom bindings with a file's, but shows a
preview first. Nothing changes until you choose **Import**:

- **Will change** lists each binding as `Action: old → new`.
- **Keys other actions use** lists entries whose key another action already
  has, naming that action. They are skipped unless you tick them; a ticked
  one takes the key, and the other action loses it.
- **Skipped** lists entries that are never applied, each with its reason: an
  action this version does not have, a key the recorder refuses (a plain
  function key on an action that works in terminals, a key without
  <kbd>Ctrl</kbd>, <kbd>Alt</kbd>/<kbd>Option</kbd> or <kbd>Cmd</kbd> on an action that fires
  while you type, or an unusable release chord), an old default, or an action listed twice.
- **Back to default** lists your custom bindings the file does not set.
- A file from a Mac imported on Windows or Linux offers **Convert Cmd to
  Ctrl**, on by default, so <kbd>Cmd</kbd>+<kbd>K</kbd> becomes
  <kbd>Ctrl</kbd>+<kbd>K</kbd> instead of a Win or Super key the system keeps.
  A Windows or Linux file on a Mac offers **Convert Ctrl to Cmd**. A binding
  that repeats the other system's default takes this system's default. An
  older file that does not name its system still imports; when it holds
  <kbd>Cmd</kbd> bindings and this is not a Mac, the preview says so and offers
  the conversion, off.

The toast counts only what was applied ("Imported 9 shortcuts, skipped 3") and
offers **Undo**, which brings back the bindings you had before.

## When to override

The defaults are a starting point. Power users who never use tmux or who do
not work over SSH may prefer the IDE-style `Ctrl+B` / `Ctrl+W` /
`Ctrl+\` shortcuts. Re-binding individual actions is supported from the same
Settings panel; pass-through still protects against accidental shell-key
collisions even after a rebind.
