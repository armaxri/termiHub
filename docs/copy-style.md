# Copy Style Guide

How termiHub words the text it shows: dialog titles, buttons, menu items, Settings labels,
tooltips, toasts and messages. One rule per question, so every dialog reads the same way and
nobody has to re-read a footer to find the action.

The mechanically checkable parts are enforced by ESLint; see [Enforcement](#enforcement).

## Sentence case

Dialog titles, buttons, menu items, tabs, tooltips, **Settings labels**, accessible names
(`aria-label`) and the titles of errors and toasts use sentence case. Capitalize the first word
and proper nouns, nothing else. A screen reader announces an `aria-label` exactly as written, so
it follows the same rule as the visible text.

| Do                          | Don't                       |
| --------------------------- | --------------------------- |
| Allow experimental features | Allow Experimental Features |
| Unsaved changes             | Unsaved Changes             |
| Clear history               | Clear History               |
| Save and connect            | Save & Connect              |
| Open SSH session            | Open SSH Session            |
| Use PowerShell on Windows   | Use powershell on windows   |

- Proper nouns keep their capitals: product and platform names (termiHub, PowerShell, Windows,
  macOS, Docker, Git), protocols and acronyms (SSH, SFTP, WSL, RDP, VNC), and key names (Ctrl,
  Shift, Enter).
- A user's own names (a connection called "My Server") keep the capitals the user typed. Quote
  them in prose with curly quotes: `Delete “My Server”?`. Code builds the quoted name with
  `quoteName(name)` from `app/src/utils/joinWords.ts`, never with straight `"…"`, `'…'` or
  single curly `‘…’` quotes.
- A failure title that names a connection or agent says "Couldn't connect to “prod-db”": the verb,
  "to", then the quoted name. `connectFailureTitle(name)` and `reconnectFailureTitle(name)` in
  `app/src/utils/failureTitles.ts` build the connect and reconnect titles.
- Text that names another control quotes it, like a user's name: "Click “Refresh” to list
  ports".
- A new sentence after `.`, `:`, `!` or `?` starts with a capital: "Saved. Reconnect to apply".
- Do not write copy in capitals to style it. Headings that should look uppercase use CSS
  (`text-transform`), and the source string stays in sentence case; screen readers and
  Settings search then see the real words.

## Buttons and footers

One primary button per footer. Cancel is on the left; the primary action is on the right.

| Do                                 | Don't                                           |
| ---------------------------------- | ----------------------------------------------- |
| Cancel · Test · **Save**           | Cancel · Test · **Save and connect** · **Save** |
| Cancel · **Delete**                | **Delete** · Cancel                             |
| Cancel · Save and start · **Save** | **Save** · Save and start · Cancel              |

- A `<Button>` without a `variant` is primary, so the others in the footer say
  `variant="secondary"` (or `"ghost"`).
- The primary is the action the user most likely wants, and Enter runs it. A new
  connection is saved to be used, so its editor reads Cancel · Test · Save ·
  **Save and connect**; editing an existing connection keeps **Save** primary (#5755).
  Tunnels follow the same rule: a new tunnel reads Cancel · Save · **Save and start**,
  and editing an existing tunnel keeps **Save** primary (#5810). Automations
  differ (#6025): **Save** is the primary of a new one too, because running types into a terminal;
  **Save and run** beside it names that terminal.
- Enter runs the primary from a form's own single-line fields, not from the rows of a list inside
  it: Enter after typing an automation step's command must not run the unfinished automation.
- Label a button with a verb that says what happens: "Delete connection", "Save", "Reconnect".
  Avoid "Yes" and "No".

## Acknowledging

- **Close** dismisses an informational dialog, banner or notice that asks nothing.
- **OK** only confirms a choice the dialog made for the user, and only where no specific verb
  fits. Prefer the verb: "Restore", "Apply", "Continue".
- Do not use **Done**, **Dismiss**, **Got it** or **Okay** for the same role.
- **Later** puts off an offer whose text itself talks about closing something, so
  **Close** would read as "close that". The agent update strip says "Waits for 1 open
  session to close." and offers **Later** beside "Update when sessions close" (#5980).
- A button says when its action happens. A primary that only schedules the work names the
  wait: the agent update strip reads "Update when sessions close" while sessions are open
  and "Restart agent and update" only when the restart is immediate (#7039).

| Do                                                 | Don't                                             |
| -------------------------------------------------- | ------------------------------------------------- |
| Import finished. 12 connections added. · **Close** | Import finished. 12 connections added. · **Done** |
| Agent update available · **Later**                 | Agent update available · **Dismiss**              |

## Toasts: only what the screen does not show

Feedback is visible in place; a toast only when it isn't (maintainer decision on
[#5859](https://github.com/armaxri/termiHub/issues/5859)). A saved form that closes and shows its
row, a tab that opens connected, a toggle that flips, an automation that types into the visible terminal:
none of these toast. Toasts are for:

- **Failures** — always, and they stay until dismissed.
- **Background events** — a transfer, a scheduled or automatic run, a reconnect, anything that
  finishes off-screen or outside termiHub (the clipboard, a file on disk).
- **Undo offers** — "Closed “web” · Reopen", "Deleted folder “prod” · Undo". They use the
  neutral info style, never the green success one: the action button is the point of the toast.
  A toast for several items names the first three, then "+N more". Undo is the only button; a
  "Show" goes in the link under the message. A decline button says what it declines ("Not now",
  "Hide"), never where it leads (see the button slots in `docs/design-system.md`).
- **Why nothing happened** — an info toast when an action changed nothing visible ("No dead agents
  to prune").

**An error toast is for something that failed, not for input the user can fix in place**
([#9501](https://github.com/armaxri/termiHub/issues/9501)). A blank name is a field error under the
field, with Save disabled. A drop the target refuses says so on the target while the drag is held.
A run with no terminal asks where to run. When such a slip still reaches the code, `toastInputSlip`
(`app/src/utils/inputSlip.ts`) shows a short warning that goes away on its own and stays out of
Recent notifications.

Inside an open dialog, success and info messages show in the dialog's own status line instead. A
result with no other on-screen state shows in an `InlineStatus` line beside its button (the
connection editor's "Reached web — Nothing was saved.").

A Test's success line claims exactly what the Test checked, by one rule for every connection type
(`testVerified` in `testResultCopy.ts`): "Signed in as builder on win:3389" when it signed in (SSH,
VNC, RDP with CredSSP), "Reached console:23 · sign-in not checked" when the connection signs in but
the Test ended before the server's verdict (telnet auto-login, RDP in TLS mode), and "Reached
switch-1:23" when there is no sign-in. A failure's "Go to Port" is the same field link as the "Still
needed:" names.

Opening a dialog dismisses the success and info confirmations still showing: old feedback never sits
beside a new decision. Undo offers (any toast with a button) are not lost that way
([#5914](https://github.com/armaxri/termiHub/issues/5914)): they hide while the dialog is open and
come back, with the time they had left, once it closes. Only a toast raised with `dismissOnModal`
goes for good; no toast uses it today.

**A toast with a button stays at least 10 seconds**
([#6904](https://github.com/armaxri/termiHub/issues/6904)): Retry, Undo, Reopen, Switch on. Two
parts to read and a button to reach, by pointer or by the toast hotkey, do not fit in the 4 seconds a
plain toast gets. `toast.ts` raises any shorter lifetime to `MIN_ACTION_TOAST_MS` (the undo window);
pass a longer one if the offer lasts longer. The timer pauses while the pointer is over the stack,
while keyboard focus is in it, and while the window is hidden. Failures stay until dismissed anyway.

**Every toast that reached the stack can be read again** under **Recent notifications** (the bell
in the status bar, or the command palette): failures, background events and undo offers, the last
50 of the session, newest first, with the time, the toast's Details and link, and its buttons.
Retry, Restart to update and Show stay until pressed; an Undo or Reopen shows only while its toast
is still on offer, and then reads "Undo no longer available". A notification that came again shows
once, marked "×3". The ones the bell counted as missed come first, marked "New", and Clear keeps
the rows whose button still stands. Feedback a dialog showed in its own status line
and loading toasts are not listed. The list is kept in memory only and is empty after a restart.

Every `toast.success`, `toast.info` and `toast.promise` call carries a `// toast-policy: <reason>`
comment naming why it is not visible in place (`background`, `off-screen`, `undo`,
`no-in-place-surface`, `dialog-status`, `explains-outcome`). `app/src/components/ui/Toast/toastPolicy.test.ts`
fails on an untagged call, so a new success toast always comes with its justification.

## Error toasts

A failure toast has one form ([#6903](https://github.com/armaxri/termiHub/issues/6903)):

- **Title: "Couldn't <verb> <thing>".** It says what did not happen, names the thing, and is in
  sentence case: "Couldn't stop tunnel “db”", "Couldn't save the recording".
- **Description: the reason.** The error's human message, with any backend code stripped. Only its
  first line shows; longer output (a stack, a command's stderr) goes to the log viewer.
- **A program error is not a reason.** A JavaScript runtime error ("Cannot read properties of
  undefined", "x is not a function") reads "termiHub ran into an unexpected problem.", with the
  raw text behind Details and in the log. `failureReason` does this for every failure toast.
- **The raw error never goes in the title.** Not "Failed to stop monitor: connection refused".
- **A Retry button when trying again is safe**: stop, pause, resume, save, reload, connect, copy.
  Not for an action that would repeat a side effect (sending a file twice, running a command
  twice).
- **Words from the [glossary](#glossary)**: "Couldn't stop session", never "Failed to kill session".

`toast.failure` builds it:

```ts
toast.failure({ title: `Couldn't stop ${name}`, reason: err, retry: () => stop(id) });
```

| Do                                                   | Don't                                       |
| ---------------------------------------------------- | ------------------------------------------- |
| Couldn't stop monitor — _connection refused_ · Retry | Failed to stop monitor: connection refused  |
| Couldn't load bookmarks — _permission denied_        | Could not load bookmarks: permission denied |
| Couldn't stop 3 sessions — _session not found_       | Failed to kill 3 sessions                   |

**A list of what failed** ([#7197](https://github.com/armaxri/termiHub/issues/7197)): when several
things fail, the description names them with their reason, "web1, web2, db (permission denied)".
A longer list names the first three ("web1, web2, db and 4 more") and puts every item with its
reason behind a "Details" disclosure (`toast.failure({ …, details })`, built by
`failureListText` in `app/src/utils/failureList.ts`). A **partial result** whose buttons act on what
did go through says that first: "Imported 9 of 12 connections into Work", then "3 couldn't be
saved: …", with Show and Undo for the 9. It is one toast, never a failure beside a success.

Why "Couldn't": it reads as plain speech, it is the shortest of the three phrasings in use ("Failed
to", "Could not", "Couldn't"), and it keeps the user's goal in front ("Couldn't save" rather than
a report about the program). Why the split: a title that only names the action stays scannable in
a stack of toasts, and screen readers announce the short title first, then the reason.

Titles that already name the outcome ("Connection failed", "Upload interrupted") are fine; the rule
is about the action toasts. `app/src/components/ui/Toast/errorToastCopy.test.ts` fails on a new error
toast title that starts "Failed to" or "Could not" or carries the raw error. A raw error is any
interpolated error-ish value (`${err}`, `${message}`, `${err.message}`, `${lastError}`, `${reason}`)
and any `: ${…}` tail that ends the title, whatever the value is called
([#7098](https://github.com/armaxri/termiHub/issues/7098)). The toasts written
before the rule are counted per file in `app/src/components/ui/Toast/errorToastBaseline.json`; the
counts must match exactly, so the list only shrinks. After fixing toasts, lower the file's count
(or remove the entry) in the same commit.

The guard also has to read the title ([#6972](https://github.com/armaxri/termiHub/issues/6972)). It
reads string and template literals, ternaries of them, a `const` in the same file holding one, and
i18n keys (`t("id")`, `tf("id", …)`). Any other title (a variable, a property, a call) fails as
`non-literal`. A title taken from a copy table is fine when a unit test checks every entry of the
table against the rule: list the call in `CHECKED_TITLES` in the guard and name that test. The
in-app update failures work this way: `appUpdateError.test.ts` checks that every kind's title reads
"Couldn't …". The one exception there is a failed restart, "Restart termiHub to finish": the update
did install, so the title is the step that finishes it. A refused signature reads "Couldn't verify
the update", not "install", so the security failure stays distinct from an ordinary failed install.

## Discarding unsaved changes

The button that throws away unsaved edits says **Discard changes**, everywhere.

| Do              | Don't                                            |
| --------------- | ------------------------------------------------ |
| Discard changes | Just close · Close anyway · Discard · Don't save |

"Anyway" is fine where it is not about unsaved edits, for example "Connect anyway" after a
warning, but say what is being overridden in the dialog text.

## Credential storage names

Name the credential storage options exactly as their option cards do, wherever text points at
them: **OS Keychain**, **Master password** and **Don't save passwords**
([#5685](https://github.com/armaxri/termiHub/issues/5685)). "OS Keychain" keeps its capital K
everywhere ("stored in the OS Keychain"). Text that refers to the options takes the labels from
`CREDENTIAL_STORAGE_CHOICES` (`app/src/utils/credentialStorageCopy.ts`) instead of retyping them.

What the options store is **saved passwords** everywhere: the unlock dialog, the lock button, the
prompts, toasts and Settings ([#8647](https://github.com/armaxri/termiHub/issues/8647)). Where a
sentence needs the master-password place, it is "termiHub (Master password)". UI copy lives in
`app/src/i18n/catalog.ts`; `catalog.test.ts` rejects "credential store" and "vault" there, with a
justified allowlist (the **Export vault** menu item of older termiHub versions), and the copy-style
lint's glossary check rejects them in other UI text.

| Do                                           | Don't                                        |
| -------------------------------------------- | -------------------------------------------- |
| choose OS Keychain or Master password        | choose Master Password or OS Keychain        |
| Passwords will be stored in the OS Keychain. | Passwords will be stored in the OS keychain. |

## Glossary

One name per thing, in the app, the README and the docs
([#6159](https://github.com/armaxri/termiHub/issues/6159),
[#6312](https://github.com/armaxri/termiHub/issues/6312)). Search words may keep the other names, so
people who type them still find the thing (Settings `keywords`, the command palette's aliases, the
Services view's New menu).

| Term                   | Means                                                                                                                                                 | Not                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| **Tunnel**             | An SSH tunnel: local, remote or dynamic (SOCKS). Listed under Services                                                                                | port forwarding, port forward, forward                      |
| **Remote agent**       | `termihub-agent` on another machine, reached over SSH. "The agent" once it is clear which                                                             | daemon, server agent, remote host                           |
| **Session**            | One live shell or connection in a tab. Ends when the tab closes, unless it is a background session                                                    | the whole previous run of the app                           |
| **Last tabs**          | The tabs reopened at startup. Their connections start fresh; background sessions reattach                                                             | previous session, last session                              |
| **Update agent**       | Brings an old agent up to date. Dialog: "Update agent on Build Box", Installed → Available, **Update**. Its badge: "Update required"                  | re-deploy, reinstall, deploy, set up (for an old agent)     |
| **Another termiHub**   | Another termiHub app or window connected to the same agent: "1 other termiHub was told", "Open in another termiHub", "No other termiHub is connected" | another host, other hosts, another desktop, window or app   |
| **Host**               | The machine an agent or a connection runs on: "Installing the agent on build-box…". Never another termiHub                                            | client, desktop (for another termiHub)                      |
| **Background session** | A session that lives on a remote agent and keeps running when its tab closes or termiHub quits                                                        | persistent session, detached session                        |
| **Workspace**          | A saved, named layout of tabs, splits and connections, opened from the Workspaces view                                                                | tab group (for a saved layout)                              |
| **Tab group**          | A set of tabs and splits in the open window, with its own chip above the tab bar                                                                      | workspace (for a set in the open window)                    |
| **Stop**               | Ends something that runs: a process, a background session, a tunnel, a file server, a reconnect                                                       | kill, terminate, end (but End session)                      |
| **Disconnect**         | Closes the link to a connection or a remote agent. Background sessions on the agent keep running                                                      | stop (for a link), close connection                         |
| **End session**        | Ends a local, WSL or Docker shell from its tab menu. **Restart** starts it again                                                                      | disconnect (for a local shell)                              |
| **Delete**             | Destroys a saved item: a connection, a tunnel, a file server. See [Delete vs Remove](#delete-vs-remove)                                               | remove (for destroying)                                     |
| **Saved passwords**    | The passwords and passphrases termiHub keeps, in any storage option: "Unlock saved passwords", "Lock saved passwords". A mode is named by its card    | credential store, credential storage, vault, password store |

## Connection states

A connection's state reads the same on every surface: the sidebar, tabs, the status bar, overlays
and toasts ([#6159](https://github.com/armaxri/termiHub/issues/6159)). The
words live in one map, `app/src/utils/connectionStateCopy.ts`, which reads them from the message catalog;
`connectionStateCopy.test.ts` fails when a surface types its own or uses a retired word.

| State             | Word (dot, tooltip, accessible name) | Heading (overlay, banner, toast) | Verb                  |
| ----------------- | ------------------------------------ | -------------------------------- | --------------------- |
| Connecting        | Connecting                           | Connecting…                      | **Abort**             |
| Connected         | Connected                            | (none: the screen shows it)      | —                     |
| Reconnecting      | Reconnecting                         | Reconnecting…                    | **Stop reconnecting** |
| Connection failed | Connection failed                    | Connection failed                | **Retry**             |
| Session ended     | Session ended                        | Session ended                    | **Reconnect**         |
| Not connected     | Not connected                        | (none: a row says it)            | **Connect**           |

- **What lasts ends in `…`** (Connecting…, Reconnecting…); what rests does not.
- **Connection failed** is a connect that did not get in, and also a reconnect whose attempts all
  failed. **Retry** tries the same connect again. An agent row offers its **Reconnect** icon
  for this state too, because the row reconnects the agent whatever ended it.
- **Session ended** is a session that was up and is over: the link dropped and no reconnect is
  running, the server closed it, or the user disconnected it. The line under the heading says what
  ended it ("The connection was lost.", "The server closed the connection."). A remote desktop
  server that ends the session on purpose (a logoff, an administrator's disconnect) reads "The
  server ended the session.": a clean end, not the closed link a terminal reports with "The server
  closed the connection.", so one sentence never sits under two icons. **Reconnect** starts
  a new session. A local process that exits is not a session ending: it reads "Process exited" and
  offers **Restart**.
- **How it ended picks the scrollback marker** (#7077). A reconnect after a dropped link says what
  was lost ("— reconnected 10:42 — new remote shell; running programs were lost"); after the user
  ended the session (`exit`, Disconnect) it reads "— new session 10:42 —". A local shell the user
  ended reads "— ended by you 10:42 —" and "You ended this session.", never "Disconnect".
- **A resumed session's marker sits above its prompt** (#7484). When a reconnect re-attaches the
  same, still-running session, "— reconnected 10:42 — session resumed —" goes on its own line
  above the shell's last prompt, so the next command still has its prompt in front of it.
- **Reconnecting…** may name its cause first when it is known: "Connection timed out —
  reconnecting…", "Device disconnected — reconnecting…".
- **The reconnect strip's note is one sentence** (#8040): what survives the drop, then what typing
  does meanwhile: "Running programs are lost; input is paused: keys you press now are not sent."
  Never "typing waits": keys are dropped, not held for later (#9117). What happens after the last
  attempt is in the status line's tooltip, not a further sentence.
- **A serial device that is unplugged** is waited for, not counted down (#7111). The reason
  leads, in two lines (#7454): "**Waiting for ttyUSB0** It is not present on this computer." (or
  `on "pi"` for a device on a remote agent), then "termiHub reopens it when you plug it back in;
  input is paused: keys you press now are not sent." No countdown, no attempt count, no **Retry now**, and no agent-reattach
  sentence: the agent link is fine. It offers **Stop reconnecting**. The wait has no limit.
  The raw backend reason ("Serial port /dev/ttyUSB0 is not present.") is not a third line; it
  sits in the status line's tooltip (#7484). When the device is back, the scrollback gets
  "— reconnected 10:42 —", also when the agent reopened the port in place.
- **"Scrollback is kept."** belongs only to notices about a dropped or ended session, never to a
  strip where nothing dropped, such as **Agent installed** (#7454).
- **Not connected** is neutral: nothing failed. It is grey, and its verb is **Connect**.
- **Why** a connect failed is not a state word. An agent row says it with `agentFailureReason`
  (`app/src/components/Sidebar/agentFailureReason.ts`, #6160); a terminal says it on its failure
  screen.
- **One surface per object.** A tab's state shows on the tab and in its pane; a monitor's in the
  status bar; an agent's on its row. A toast adds only what no surface shows (see
  [Toasts](#toasts-only-what-the-screen-does-not-show)).

| Do                | Don't                                                 |
| ----------------- | ----------------------------------------------------- |
| Reconnecting…     | Connection lost — reconnecting…                       |
| Session ended     | Disconnected · Session disconnected · Connection lost |
| Stop reconnecting | Cancel · Abort · Stop (on a running reconnect)        |
| Retry             | Try again (after a failed connect)                    |

## Delete vs Remove

- **Delete** destroys data: a saved connection, a key file, a credential. It cannot be undone
  without a backup, so it usually asks for confirmation.
- **Remove** takes something out of a list, group or view without destroying it: remove a
  connection from a folder, remove a tab from a group, remove a recent entry.

| Do                                           | Don't                                    |
| -------------------------------------------- | ---------------------------------------- |
| Delete connection (removes the saved config) | Remove connection (when it is destroyed) |
| Remove from favorites                        | Delete from favorites                    |

## Ellipsis

Use the ellipsis character `…`, never three dots `...`. A menu item or button ends in `…` when
it opens a dialog that asks for more input before acting ("Export…"); progress text ends in `…`
too ("Saving…"). ESLint enforces it.

## Cutting long text: names in the middle, prose at the end

One rule app-wide ([#6413](https://github.com/armaxri/termiHub/issues/6413)): when a label does
not fit, **a name loses its middle and prose loses its end.**

- **Names and identifiers** — connections, folders, agents and their sessions, tabs, hosts,
  services' machines, schedules' targets, workspaces, automations, HTTP monitors, path
  segments, tunnel targets — are cut in their middle: `Production databa…datacenter`, not
  `Production database replica in th…`. Names that differ only at their end
  (`replica eu-central 4`, `replica eu-central 5`) stay apart. Every one splits through the
  shared word-aware cut (`splitNameForMiddleTruncation` in `app/src/utils/middleTruncation.ts`):
  prose-like names give way between whole words, id-like tokens keep their last characters,
  a short host with its port is never cut, and a short name (`Deploy staging`) still keeps
  its end (`Depl…staging`). Use `TruncatedText` with `keepEnd`, `MiddleCutText`
  inside an element that clips itself, `TreeLabel` in the sidebar trees or `MiddleEllipsis`;
  they close the gap after the "…" (`useCloseEllipsisGap`).
- **Both sides of the "…" land at a joint.** The head ends at the end of a word or segment
  (a space or one of `. - / : _`), never mid-word and never with a space before the "…"
  (`Production…datacenter`, `api.staging…/readiness`); the tail starts after one and keeps
  whole segments (`…long-name`, `…example.com:22`), and a path or URL keeps its last segment
  with its slash. The head never shows less than its first word (or six characters):
  `Deploy…staging`, never `Depl…staging`. A row the user watches (selected, running, failed
  automation) makes room for its name: state words such as "Running" and "Failed" go on the line
  below. A service's name in the Services view takes two lines at most, keeps whole words on
  its first line and is cut only on its second, never `Edge gateway in…` over
  `datacenter rack`; it may also break after a joint (`- _ . /`): `grafana-prod-eu-` over
  `central-1_metrics…probe` ([#6469](https://github.com/armaxri/termiHub/issues/6469)).
  A label too narrow for the first word and the tail gives the head less,
  never the tail: a file keeps its extension (`Minut…2026-12-04.md`). A dotted host keeps its
  registrable domain and port (`splitHostForTruncation`), in a list and in the status bar alike.
- **Siblings keep the word they differ by** ([#6452](https://github.com/armaxri/termiHub/issues/6452)).
  Names in one list that share their start (`Kubernetes exec for the Frankfurt production
cluster`, `… staging cluster`) each keep the word where they part in their tail and lose
  the shared start instead: `Kube…production cluster` beside `Kube…staging cluster`, never
  `Kubernetes…cluster` beside `Kubern…staging cluster`. Pass the list's names as `siblings` to
  `CutName`, `MiddleCutText` or `TruncatedText` (`splitNameAmongSiblings`). Tab group chips
  that do not fit give way by cutting their names further, and chips that still run past the
  strip's edge fade out there (`useEdgeOverflowMarks`), never clipped mid-word.
  A URL shown as a name (`UrlCut`) keeps its registrable domain and its last path segment and
  drops the path's middle first. The host names the server, so while it fits a line of its own
  the path goes to a second line instead of the host losing its subdomains
  ([#6503](https://github.com/armaxri/termiHub/issues/6503)); only then are the subdomains after
  the first label dropped (`api…example.com/…/readiness`).
- **Everywhere, not only in the sidebars** ([#6439](https://github.com/armaxri/termiHub/issues/6439)):
  names in dialogs, menus, file lists and the command palette are cut the same way. A label that
  clips itself keeps its own box and `title` and holds `CutName`.
- **Prose** — descriptions, messages, reasons, hints — is cut at its end, where a sentence
  reads naturally up to the "…". A row's description wraps to two lines before its end is cut.
- **Never a cut without the whole:** a cut label shows its full text on hover (its row's
  title or the label's own tooltip), and the full text stays in the DOM for screen readers.

The rendered visual checks enforce it: `tests/visual/middleEllipsisAudit.ts` flags a name
label the browser cut at its end, a gap after the "…", a word cut in two on either side when a
joint was within reach, a space before the "…", a head shorter than its first word, a tail its
label cuts off, and a cut name without its full text as tooltip and accessible text;
`tests/visual/nameCuts.spec.ts` opens the dialogs, menus and file lists with long names.

## US spelling

termiHub uses US English.

| Do                    | Don't                 |
| --------------------- | --------------------- |
| canceled, canceling   | cancelled, cancelling |
| color, behavior       | colour, behaviour     |
| favorite, center      | favourite, centre     |
| initialize, customize | initialise, customise |
| license (noun)        | licence               |

"Cancellation" has two l's in US English too.

## List rows: names, not settings

> "Users are looking for names and maybe for a short description, but not the settings."
> (maintainer, 2026-11-13, [#5757](https://github.com/armaxri/termiHub/issues/5757))

A row in a sidebar or list (connections, automations, agents, tunnels,
services, HTTP monitors, plugins) shows:

- **The name the user gave the item.**
- **Its short description**, when the user wrote one. On the shared list row (below) it is the
  first fact of the tooltip, after the state; on the other rows it is muted, under the name, up to two lines. A
  description is optional, single line and at most 80 characters
  (`ITEM_DESCRIPTION_MAX_LENGTH` in `app/src/utils/itemDescription.ts`). No description, no line.
- **A compact state marker, only when the state needs attention:** running, error or failed,
  waiting, cannot run, connected, disabled, paused. A routine state that the dot already says
  ("connected") is not a marker.
- **Its run control, when the list exists to run things:** an automation's Run, a tunnel's or
  service's Start / Stop (Retry after an error), a monitor's Start / Pause / Stop, a workspace's
  Launch. On the shared list row it shows on hover, focus and selection beside the "…", as a
  connection's Connect does; the menu has it too.
  A status dot names its state in a tooltip and as its accessible name ("Stopped",
  "Running", "Error"; a plugin's "Enabled", "Disabled", "Error"), and so does a leading
  type icon ("Protocol parser").

**One row for every sidebar list** (#8114): Connections, Automations, Schedules, Services, HTTP
monitors and Workspaces use the same row, `TreeListRow` on the Connections tree row. It shows the
item's icon, its name on one line (cut by the shared name cut, whole in the tooltip) and at most
one mark: a muted word ("Stopped", "Paused", "Active") or an icon for running, failed, waiting or
cannot run, whose tooltip says the state and why. The one run control and the "…" show on hover,
focus and selection. Everything else is the tooltip, in the one recipe of
[Rows](design-system.md#rows): the state with its reason once, then at most four facts, the
description first; the menu (right-click, "…", Shift+F10) has every action, the remedies first. Enter
opens or runs the item, F2 renames it.

**Services** (SSH tunnels and file servers) say three things more, because a name alone does not
tell what one is for or how to use it (maintainer, 2026-11-25,
[#6028](https://github.com/armaxri/termiHub/issues/6028)): what they are for in plain words ("Open
a folder in a browser"), their state with why ("Not reachable · Its agent is not connected…",
[#6320](https://github.com/armaxri/termiHub/issues/6320)), the machine when that is not this
computer, and, only while they run, the address. On the shared row (#8114) these are the tooltip's
lines, the state is the row's mark, and Copy address is in the menu. The row is `ServiceListItem`,
its words are in `serviceModel.ts`. Rules for them
([#6063](https://github.com/armaxri/termiHub/issues/6063)):

- The **state line says the state and why**, nothing else. What it is for names the ends ("Reach db through Build Box")
  and what others may really do ("Download only", "Download and upload"). The user's description
  takes its place. A file server's protocol is at the end of the name's line ("HTTP", "FTP");
  a tunnel's type ("Local") is a setting, in its tooltip (#5770).
- The **machine is named once**, in the tooltip, on every row that runs elsewhere and on no other.
  An address that opens only there names it in front ("Edge box · localhost:52200") in place of
  that line, and its Copy says "works only on Edge box" (#6320). Reasons say "its agent".
- The address says **who reaches it**: "only this computer", "anyone on your network with the
  password", "only on that machine". An address nobody knows is said with its reason and the port,
  never a `localhost` that is wrong for the reader.
- **A remedy is offered** when it can be done now: Use 8081, Edit, Connect agent, Unlock, Edit
  connection, Retry now. The reason does not repeat it in words. On the row it is the first item of
  the menu; Retry or Start is the row's hover action. Keep running, while a stop waits for the
  agent, is the row's run control (#6320).
- **The fix comes first, not Retry.** When one remedy clears the error (Use 8081, Edit
  connection, Edit, Choose connection, Unlock, Connect agent, Review key, Choose folder), it comes
  before Retry. Only when nothing the user changes helps (a timeout, a target that refuses) is
  Retry first. The row's menu, Activity and Open connections show the same order (`serviceFix` in
  `app/src/utils/serviceModel.ts`, #7874). Retry, Start and the next steps are the same small
  Button everywhere (#8114).
- **Red** is for what needs the user, **amber** for what moves or is in doubt, a grey ring for what
  waits by itself.
- The run button is a filled square (Stop) or triangle (Start). Giving up waiting or starting is the
  word Cancel. Two actions never share a name; one that was pressed is not offered again.
- The **New menu asks what it is for** ("Reach something through a server"), with an example and the
  technical name under it. The search finds all of these words.
- An **offline agent** with several services gets one line inside each group it has services in,
  after the group's own services. The line opens and closes like a group, and every row under it
  still says its state ("Offline", with why and Connect agent).
- A **group's line says its problems**, also while it is closed; only without any it says how many run,
  and not when the list's counts already say it for the same services. With one group the counts
  above the list are not shown (#6320), unless one of them filters.
- **One set of words in every place a service shows**: Services, Open connections and the SSH
  connection's editor (its **SSH tunnels** section) use the same row, the same reason with its next
  step, and "tunnel", never "port forward". A reason names what failed and the step fixes that:
  "Edit connection" after a refused sign-in, "Review key", "Open a terminal on …", "Choose folder".
- An **editor is a tab** (`ServiceEditorShell`): titled by what the user wants to do, the fields one came
  for first, Save always on screen with the reason beside it while it cannot save (the shared "Still needed:" line,
  naming each field as its label does, as a link), and when it can, when it
  starts ("Starts when termiHub starts.", "Starts only when you start it.", #6221). Who can open it is
  said in words, with the address that comes out of it. A **new file server is for this computer only and
  to download**, and whenever others can reach one, an amber warning says who and what they can do.
- **A port is preset free**: an editor never presets a port that another service of this computer is set
  to, and says it of a typed one as a warning with the free one beside it ("Port 8080 is used by "Release
  builds". Use 8081"), and in the footer ("Port 8080 is taken"). Where devices expect a port of their own (TFTP, 69), the editor says so and what opening it
  needs.
- **Delete is undone, not warned about**: the same dialog and the same Undo for both kinds. It says what
  breaks ("1 open connection") and, of a file server, that the folder and its files stay.
- A **list says in numbers** what its rows say: running, error, not reachable, reconnecting, waiting.
  Pressing a number shows only its rows, and says so ("Only errors.") with Show all. "Not reachable"
  is what may run: it is never counted as off.
- **One word for a service whose agent is gone** (#6217): its row, the list's count and the status
  bar all say **Not reachable** ("1 not reachable"), never "not known" or "needs attention". The
  agent itself is **Not connected**, as in [Connection states](#connection-states): its line in
  the Services view starts with it and offers **Connect agent**.
- **A tunnel whose agent could not reach the SSH server** names the server in plain words, like one
  on this computer, and offers **Edit connection** ("Its agent could not connect to Build Box: no
  route to host"). The agent's own error text never reaches the row.
- **Stop and Restart ask only when someone is connected** right now, and say how many. So does
  quitting, which names each service that stops and its agent.
- **Stop all asks whenever two or more services run**, connected or not: it has no Undo. Its title
  says how many stop ("Stop 9 running services?"); the body says how many are in use, then lists
  them one per line with the agent's name and how many are connected, at most six lines ending in
  "and N more". The Services menu and Open connections show the same confirm.
- An **empty list** says what its things are for and what they need.

An **HTTP monitor's row** is the shared row: its name, or its URL when it has none, and one mark
(muted "Stopped" or "Paused", red when its check fails, amber when its reading is overdue); why it
fails, where it checks from and its last reading are the tooltip. A
**remote agent's row** uses the row text of a connection, not the section-header style; its
Connect is the triangle a connection's Connect draws, and its other actions show on hover. One filter finds saved and agent
connections alike, and says "No connections match" only when neither shows a match.

Everything else is configuration or history and goes in the row's **tooltip**, the editor or a
detail view, never on the row: host, user and port, the trigger and its target, step or command
previews, the last run and where it went, prefixes, tags. Pass these lines to
`TreeListRow`'s `details` (or `TreeItemRow`'s `title`); they show in a tooltip on the row and
are its accessible description.

| Do                                   | Don't                                             |
| ------------------------------------ | ------------------------------------------------- |
| Prod web · _Main shop front_         | Prod web · _deploy@10.0.0.4:22\_                  |
| Release check                        | Release check · _echo start_ · _Last run: 5m ago_ |
| Prod DB (dot: connected)             | Prod DB · LOCAL · _127.0.0.1:5432 → db:5432_      |
| Docs share · _Error: port in use_    | Docs share · HTTP · _:8080 → /srv/docs_           |
| Build box (dot: connected)           | Build box · v0.4.1 ✓                              |
| Shop health (dot: down) · _Down_     | shop.example.com/health · ✗ down · 2m ago         |
| Log colorizer · _Colours log levels_ | Log colorizer · v0.3.0                            |

**A schedule's row** (#6024, #8114) is the shared row: its name and one mark for why it will not
run or how its last run failed. Its tooltip answers when it runs by itself, what, where, and
whether the last run happened: its state with the next run and the rule, the automation and the
connections, why it is **Blocked**, and the last run with the whole reason. Its switch shows on hover
and the menu has Switch on / Switch off. A schedule is **On**, **Off** or **Paused**, never
"enabled" or "armed".

**An automation's row is a Connections row** (#8097): its icon and its name, and at most one mark
for a run under way, waiting for you, failed, cannot run or needs a look. Its tooltip says, one per
line, which hotkeys and triggers start it ("Triggers on · Hotkey F8, connecting to prod") or which
do not while they are off ("Triggers off · Hotkey F8"); when a schedule runs it next; in which
terminal it runs and at which step; and why it cannot run. Its menu switches the triggers ("Turn
triggers off", "Turn triggers on"), shows or stops each terminal it runs on, and opens the setting
that keeps it from running. An automation is never "off" or "armed": its **triggers** are
**on** or **off**. Progress is the step it is at ("step 2 of 3", "2/3" on a tab) or the share of the keys
("50 % typed"), never the steps that are done. The verbs are **Run**, **Record** and **Stop** (a stopped run is "Stopped", not
"canceled"). What it types, its last run and its tags stay in the tooltip.

Not list rows, so this rule does not apply: location context that says where a view is (the
file browser's host label), detail areas (the status bar's SSH and serial chips, a service's
activity panel) and naming parts that tell two items apart (a duplicate tab's "(2)"). A choice
that configures the item ("Run on") goes in its editor, not on the row.

The product run grades this in `tests/system/tests/test_product_run_rows_names.py`.

## Needs attention

"Something waits for you" is said one way everywhere
([#6901](https://github.com/armaxri/termiHub/issues/6901)). The words and tones live in
`app/src/utils/attention.ts`.

- **Two tones.** Amber (`notice`) for something offered or waiting for a step: an update, a
  download, a restart. Red (`error`) for something that failed, and for a security update.
  In the status bar and the activity bar each mark is the one `AttentionMark`: the red failure
  octagon or the amber warning triangle, so the two tones differ by shape as well as colour
  (#9495). A count badge draws the same glyph before its number.
- **Activity-bar count badge:** items inside that view need action. Plugins counts the plugins the
  status-bar plugins chip says: red when one failed or crashed, amber when they are only blocked or
  have an update (#9853). Network tools shows the monitors that went down (red). Services shows the
  services that need a look: red when one has an error, amber when they are only not reachable or
  waiting. Connections shows the remote agents whose connection failed (red): a reconnect that gave
  up or a drop, never one that is only not connected or not installed. Automations shows the runs
  that failed since the History was last open (the same failures as its "N new failures", from this
  session on) plus the schedules that are on but blocked: red when a run failed, amber when they are
  only blocked. The button's accessible name says the count ("Plugins, 1 update available",
  "Plugins, 1 failed", "Services, 3 errors", "Connections, 1 agent failed", "Automations, 1 run
  failed, 1 schedule blocked"). A badge for what failed goes when the item recovers or the user
  opens it: Network tools when the monitor is opened, Services and Connections when the view shows
  it, Automations' failed runs once the History was open and its blocked schedules when they can run
  again. No badge shows while its view is open.
- **Gear mark:** an app-level step is pending. That means an app update is available, downloading
  or ready to restart. The gear menu's **Updates** item repeats the mark. The gear's name then says
  it ("Settings, update available"), so hiding the status bar never hides an update.
- **Status-bar chips:** the same mark sits after the chip's text, and the chip's accessible name
  says the count. App update: amber, or red for a security update. Plugins: "3 plugins · 1 update".
  Agents: "2 agents · 1 update"; the chip stays while an agent failed or reconnects ("1 agent ·
  1 failed" red, "1 agent reconnecting" amber), and a click reveals that agent (#7128). Services:
  red for an error, amber for not reachable, waiting or reconnecting.
- **A lost agent off-screen** toasts once: "Lost the connection to “Build Box”", with the reason
  and **Show agent**, only when the Connections view does not show. A user Disconnect or
  Shutdown never toasts.
- **Settings nav:** the page where the step is done carries the same dot, and the tab's
  accessible name adds what it says ("Passwords, Keychain unavailable"). Passwords while the
  keychain can't be reached or no password storage was chosen, Updates while the gear has its dot,
  Plugins while plugin updates wait (#7141).
- **Sidebar rows:** a plugin with an update carries the same amber dot, named "Update available".
  A plugin whose update check failed carries a red dot, named "Update check failed", until a
  check succeeds; the failure toast names the plugins and offers Retry (#7160).
- **Command palette:** while a plugin update waits, "Review 1 plugin update" opens the Plugins view.
- A skipped app update has no dot. It is the user's choice, not something that waits.
- **The window asks the OS for attention** (the dock icon bounces once, the taskbar button
  flashes; informational, never critical) only while termiHub's window is not focused, and at
  most once every 30 seconds for the whole window, whatever asked
  ([#9494](https://github.com/armaxri/termiHub/issues/9494)). It asks when a terminal rings its
  bell (unless the bell is off) and when a failure or warning toast is raised in the
  background: a failed automation run, a monitor that went down, a host that is low on disk or
  offline, an agent that could not reconnect, a service that failed. Success and info toasts
  never ask. The one helper is `app/src/utils/windowAttention.ts`; the notification history
  (`recordToast`) is the one place toasts call it. termiHub shows no native system
  notifications.

## Empty sidebar areas

Every sidebar area that has nothing yet shows the same empty state (#6579), through
`SidebarEmptyState` in `app/src/components/ui/SidebarEmptyState.tsx`:

- The area's activity-bar icon.
- The title **"No <things> yet"**, with no final period ("No workspaces yet", not "No workspaces
  configured.").
- One sentence on what the area is for, not on which toolbar button to click ("Save the tabs and
  splits you have open and reopen them together in one click.").
- One **primary** button for the first step, and at most one secondary button. An area whose first
  step is choosing a kind (Services) lists the kinds instead.
- Optionally one quieter **link** under the buttons for another way in (Connections: "Import from
  another tool…", #6578).

One primary on screen, in every area (#9989). `SidebarEmptyState` shows its first step as
secondary inside a `SidebarPrimaryElsewhere` that says another surface already holds the primary,
so no call site picks the variant itself:

- While the window is empty, its welcome ("Start with a connection", primary **New connection**) or
  its **New terminal** holds the primary. The sidebar wraps every view in one, so Files, Workspaces,
  Recent sessions, Network tools ▸ Monitors, Remote agents, Automations, Plugins and Services show
  their first step as secondary. The Connections card collapses to its compact line instead
  (#9106). An area whose first step is its own buttons (Files) reads the same rule through
  `useSidebarFirstStepVariant`.
- A group's empty under an area whose first-use card shows wraps in one too: Automations ▸
  Schedules is secondary while "No automations yet" shows above it.

`sidebarEmptyStateGuard.test.ts` rejects a sidebar area that hard-codes `variant="primary"`, and the
visual check asserts exactly one visible primary for every sidebar view on an empty profile.

An area whose first step needs something made elsewhere says so after its sentence and links that
step, through `MissingStep` (`app/src/components/Sidebar/MissingStep.tsx`, #9987): Services
("Connecting through SSH needs a saved SSH connection. New connection"), Schedules ("Make an
automation first. New automation"). Its own first step stays on screen, off, with the same reason,
so it never opens a form that cannot be saved.

A group inside an area (Remote agents, Monitors, Schedules) uses the `compact` form: no icon, the
same title, sentence and button. Every compact empty starts at the same left inset, wherever its group
sits (#9989). Search with no results is the one `SidebarNoResults`, which
the search renders under its field ("No sessions match “x”." with a **Clear search** button). `app/src/components/ui/sidebarEmptyStateGuard.test.ts` checks every use for
an icon and the title form.

A list whose file a newer termiHub saved is not empty, only hidden: it shows `LockedStoreState`
(`app/src/components/Settings/LockedStoreState.tsx`, #9368) instead, in the Connections, Services
and Workspaces sidebars and, for connections, in place of the first-run welcome. Its title says
what is locked ("Your connections were saved by a newer termiHub"), its line says nothing is lost,
and it offers **Get the latest version**, **Show in folder** and **What happened?** (the recovery
dialog again). It never offers to create or import, and the list's New entries are off with the
same reason.

## Empty lists in Settings and editors

Every list in Settings and the connection editor that has nothing yet shows the same empty state
(#9990), through `ListEmptyState` in `app/src/components/ui/ListEmptyState.tsx`, the panel
counterpart of `SidebarEmptyState`:

- The panel look: a dashed box, the same on every page.
- The title **"No <things> yet"**, with no final period ("No custom mappings yet", not "No custom
  mappings configured."). No instruction in the title.
- Optionally one plain sentence on the next step, naming the page's own add button ("Use Add rule
  to highlight your own patterns in every terminal."), or saying how entries get here when they
  are added elsewhere ("Hosts you trust on first connect are listed here.").

Loading placeholders and searches with no matches stay plain `EmptyState`s.
`app/src/components/ui/listEmptyStateGuard.test.ts` checks every use for the title form and fails
on a plain `EmptyState` in those folders that is neither. It also fails on an empty list written
as plain text: an element with a `*-empty` test id, or a `length === 0` branch that opens with a
`<p>` (#10022).

## Changing existing copy

- Update every test, system test and visual expectation that asserts the old string.
- When a Settings label changes, add the old phrasing to that setting's `keywords` in
  `app/src/components/Settings/settingsRegistry.ts`, so Settings search still finds it.

## Enforcement

ESLint enforces the mechanically checkable rules on production frontend code (`app/src/`, not tests)
through the local rule in
[`scripts/internal/eslint-copy-style.mjs`](../scripts/internal/eslint-copy-style.mjs):

| Check             | What it flags                                                                      |
| ----------------- | ---------------------------------------------------------------------------------- |
| `sentence-case`   | A capitalized word after the first word of a label, title, tooltip or `aria-label` |
| `acknowledgement` | A button labeled Done, Dismiss, OK, Okay or Got it                                 |
| `discard`         | A discard button labeled anything but "Discard changes"                            |
| `us-spelling`     | British spelling in any user-facing string                                         |
| `one-primary`     | Two primary `<Button>`s that can render together in one parent                     |
| `cancel-left`     | A "Cancel" `<Button>` that is not the first button in its parent                   |
| `curly-quotes`    | Straight `"…"` or `'…'` quotes in copy, or around an interpolated name (`"${x}"`)  |
| `quoted-name`     | A failure toast title that interpolates a name without `quoteName`                 |
| (ellipsis, #5379) | Three dots `...` in user-facing text                                               |

The sentence-case check knows a list of proper nouns (`PROPER_NOUNS` in the rule). Acronyms and
mixed-case names (SSH, termiHub, PowerShell) never match, so they need no entry. Add a word to
the list only when it is a name; a multi-word name ("VS Code") goes in `PROPER_PHRASES`.

The sentence-case check also covers
accessible names and tooltips (the `aria-label`, `title`, `tooltip` and `heading` attributes, and
`content` on a `<Tooltip>`) and `title:` keys in objects, which is where error, toast and dialog
descriptors keep their titles (for example `classifyAgentError`).

Menu items are the text of `MenuItem`, `MenuCheckboxItem`, `MenuRadioItem`, `MenuSubTrigger` and
`MenuLabel` from `app/src/components/ui/Menu.tsx` (or a raw Radix `*.Item`), plus `label:` fields of
menu and command descriptors. Text inside a nested component (an icon, a shortcut hint) is not
checked as the label. The native macOS app menu (Rust) follows Apple's Title Case convention and
is not linted.

The curly-quotes check reads every place the other checks read copy, plus any template literal
that quotes an interpolation, wherever it is built (an error helper, a prompt, a toast). Logs
(`frontendLog`, `console.*`), CSS attribute selectors and tagged templates are code and are not
checked. Shell or CSS quoting that needs straight quotes is disabled on its line with a reason.

The quoted-name check reads the titles of failure toasts (`toast.failure({ title })` and the first
argument of `toast.error`). An interpolation that reads like a name (`name`, `agent.name`,
`agentName`, `agentDisplayName(id)`) must be wrapped in `quoteName`.

When a flagged string is a deliberate exception (an OK that confirms a choice, a product name
the list does not know), disable the rule on that line with a reason:

```tsx
{
  /* eslint-disable-next-line copy/copy-style -- OK confirms the restored defaults */
}
<Button>OK</Button>;
```

### The baseline

The copy written before this guide still has violations. They are grandfathered in
[`scripts/internal/copy-style-baseline.json`](../scripts/internal/copy-style-baseline.json),
keyed by file, check and text, with an occurrence count. The lint fails on a violation that is not
in the baseline, so new copy must follow the guide. The baseline only shrinks:

```bash
node scripts/internal/copy-style-baseline.mjs           # list current violations by area
node scripts/internal/copy-style-baseline.mjs --check   # exit 1 if entries are already fixed
node scripts/internal/copy-style-baseline.mjs --prune   # delete fixed entries (never adds)
```

After fixing copy, run `--prune` and commit the smaller baseline with the fix. Do not run
`--write` to make a new violation pass: it rewrites the baseline from scratch and grandfathers
everything.
