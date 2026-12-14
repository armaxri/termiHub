# automations

## Automation runs

Automations (#5818) run on the workflow engine, `src/services/workflowRunner.ts`; there is no
second scheduler. The runner executes the two automation-only step kinds next to every workflow
step:

- **`type-keys`** types its recorded chunks byte for byte through the `send` seam, which is the
  same `send_input` injector macro playback uses. It adds no newline and does no `${param}`
  substitution. The chunks are scheduled by `runMacroPlayback` with the step's saved timing
  (`recorded`, `fixed` or `instant`). Delays sleep through the runner's `wait` seam, so tests
  drive them with a fake clock. Agent-hosted and remote sessions need no protocol change.
- **`wait-for-user`** (#6025) stops the run until the user presses Continue. The seam is
  `AppState.waitForUser` (`store/slices/automationWaitSlice.ts`), which keeps the open waits of this
  window; `WaitingRunBar` shows them and ends those whose terminal is gone. A wait that nobody
  answers within `WAIT_FOR_USER_LIMIT_MS` (five minutes: longer than `sudo` asks, the next keys
  would land in the shell) is a **fatal** outcome: `executeStepWithPolicy` neither retries nor
  tolerates it, at any level. Runs nobody watches are refused before they type anything
  (`reachesWaitForUser`): scheduled ones as skipped, triggered ones as a failed run in the History.
  Whether it asks for a secret is `isSecretPrompt` (#6014): the prompt's words, or the session's
  own answer to `session_input_hidden`. A local shell on Unix reads its PTY master
  (`hidden_input_reading`, `core/src/backends/pty_unix_io.rs`): canonical mode without `ECHO` is a
  program reading a hidden line (`read -s`, `getpass`, `stty -echo`); a line editor at the prompt
  reads raw and never counts. It is asked only when the recorder or a Continue reads the prompt,
  never polled. Remote sessions (SSH, telnet, serial, agent) and Windows ConPTY answer `null`: the
  echo is decided on the far host, and ConPTY has no echo flag, so there the words are all there is.
  The close confirm's "Only when a program is running" choice (#6751) asks the same PTY master
  what runs in the foreground when a local shell sends no OSC 133 marks (#6804):
  `session_foreground_program` answers whether the foreground process group is the shell's own
  (idle) or another program's, by name (`classify_foreground`,
  `core/src/connection/foreground_program.rs`). The close flows decide synchronously, so
  `withProbedActivity` (`utils/foregroundProbe.ts`) runs the decision at once when no tab needs the
  probe, and otherwise after it answers (bounded by `FOREGROUND_PROBE_TIMEOUT_MS`); a probe that
  cannot tell, fails or times out leaves the tab `unknown`, which still asks. Windows ConPTY has no
  foreground process group and answers `null`.
  What the terminal asks is read through `promptOfTerminal` (`services/passwordPrompt.ts`, #6070):
  its `read` answers once all output that had arrived at the call is in xterm's buffer
  (`TerminalOutputFlow.whenShown`, behind a plugin's parser and a repaint in progress), and never when
  that cannot be told. Continue reads again while output arrives (`arrived`), so it decides on all that
  is in the app at that moment; when that does not settle within `PROMPT_CHECK_LIMIT_MS` of the press,
  as in a terminal that never stops printing, it asks instead of going on, and while another window or computer controls the terminal it does not go
  on at all. "Continue anyway" counts for the prompt it was said of. The recorder judges each key by
  the answer of its own moment and keeps apart only the keys it cannot tell. A prompt that reaches the
  app after the decision, the backend's included, cannot be seen; nor can the recorder tell a password
  typed ahead before its prompt reached the app (a slow link), as it judges by the screen at the key.
  A recording gets such a step wherever it leaves a password out (`recordingSteps`).
- **`run-automation`** runs another automation's steps inline on the same target. The chain of
  automation ids is passed down the call stack: a call back into the chain fails with the path
  (`"A" → "B" → "A"`), and nesting is capped at `MAX_AUTOMATION_DEPTH` (10).

What a run types is marked in the terminal (#6021, R-068). Both engines wrap the injector seam
with `markAutomationInput` (`services/automationTypingMarks.ts`), which tells the terminal of the
tab each time the run starts a line there: its first input, and the first after an Enter or a
newline. The terminal hangs a tint under that row (xterm's bottom decoration layer, below the text)
and a badge at its right end on one xterm marker (`automationMarkDecorations.ts`). The badge's title
names the automation, what started it and when, and a click opens its runs in History. Nothing is
written into the output, so copy, paste, search, the recorder and the session log see only what was
typed; the user's own typing never goes through the seam and is never marked. The marks move with
the line through scrolling and reflow, and go with it when the scrollback drops it; a terminal that
repaints its scrollback in a new xterm (moved to another window, re-attached) does not rebuild them.

`src/services/automationRunner.ts` adds two things. `runAutomation` checks for cycles before any
step runs, so a cyclic automation types nothing. `runAutomationOnTargets` runs one automation on
several terminals as independent runs, at most 8 at once or one after another. This replaces the
lock-step macro fan-out. Since slice 4 every run goes through them (see below).

## Automation store

Since slice 4 of #5818 the frontend keeps one library and one run history
(`src/store/slices/automationsSlice.ts`), backed by the `*_automation*` commands
(`src/services/automationApi.ts`, `src-tauri/src/commands/automations.rs`). It is the only writer
of `automations.json` and `automation-runs.json`. Everything that shows, edits, imports or starts an
automation reads `automations` and starts it through the store's `runAutomation`. Behind it are two
run paths, which take the two views `src/store/slices/automationViews.ts` derives:

- An automation with only `type-keys` steps, no triggers and no parameters is typed by `playMacro`
  (`macrosSlice.ts`, `macroKeysPlayback.ts`), with each step's saved typing speed. Every other one is
  run by `runWorkflow` (`workflowsSlice.ts`, `workflowRunOnTarget.ts`). An empty automation follows
  its `legacy` provenance.
- Both execute the stored automation, never the view. The workflow view spells `run-automation` as
  `run-macro` and always carries the `manual` trigger; the same conversion reads the entries of old
  files. Both paths record `AutomationRun`s, one per terminal, and a called automation its own.
- Several terminals are independent runs, at most 8 at once, all through `runAutomationOnTargets`
  (#5984). A step-by-step run, alone or one of several, is split into `workflowTarget`'s start
  (show it running, make its seams, or say why it does not run), hooks and settle (record it, say
  it); a queued target can be stopped too. What is in flight is `workflowRunRegistry.ts`.

The **Automations sidebar** (`src/components/AutomationSidebar/`, slice 6) reads the store directly:
one list of every automation, run through `runAutomation`, which sends an automation that only
types keystrokes to `playMacro` and every other one to `runWorkflow`. Its running markers come from
the `workflow-run` region and `macroPlayback`, "Waiting for you" from `automationWaits`, its Failed
marker from the run history (`automationRowInfo.summarizeRuns`: a run failed and nothing completed
since), and "Cannot run" from `utils/runBlocked.ts`, which the palette and the run picker use too. A
failed run's toast asks for the editor or the history through window events that
`AutomationEditorHost` handles, as the stores must not import the views. `runAutomation` asks
(`RunReplaceDialog`) before a run stops the one in progress, and an On connect trigger never does.
Two runs never type into one terminal (`runsReplacedBy`, #6042): runs that type keys replace each
other, and a step-by-step run stops only the runs in its own terminals (`stopWorkflowRunsOn`), so
step-by-step runs on different terminals go on side by side. A run another one stopped says so in its
History ("“Deploy” was started in this terminal"); one the user stopped names nothing.
How far a run is has one wording, `utils/runProgress.ts`. What an import left out is
`Automation.importedInPart`, which the row shows and the editor's Save drops. Closing the last window or
quitting asks first while an automation runs (`WindowCloseRequest.runs`). The sidebar replaced the
`macros` and `workflows` sidebar views: settings v4 (`migrate_automations_view` in
`src-tauri/src/connection/settings.rs`) maps the hidden activity-bar views (hidden only when both
were) and the last open view to `automations`.

The legacy `macros.json`, `workflows.json`, `macro-runs.json` and `runs.json` are frozen: nothing
writes them and no command reads them. Only the boot migration, its reconcile pass and the restore of
an old backup do (`legacy.rs`, `macros/`, `workflows/`). What cannot be read of a library file is
left as it is and reported in the recovery warnings (`migrate::legacy_warnings`): a corrupt entry
when the file is new, an unreadable file on every start. Connection-id changes re-point the automations' trigger ids instead (`AutomationManager::
follow_connection_id_changes`). The first boot of such a build sets `legacyFrozenAt` in
`automations.json` and follows, once, the deletions the old UI made in the legacy files during the
transition (slices 2 and 3), so they do not reappear. It does this only for a source file that
reads cleanly and only for a store that has provenance. After that, a legacy-side change comes
from an older build. The reconcile pass merges it and reports it in the recovery warnings
(`migrate::merge_warning`), but never follows a deletion (#5971).

**What this build does not know (#6009).** A file a newer build wrote without a schema bump survives
every write:

- Unknown keys are kept verbatim on the file, an automation, a step (also nested), a chunk, a retry, a
  condition, a loop mode, a trigger, a parameter and the provenance (`extra`, not in the TypeScript
  types). They travel to the frontend and back. A save that does not send those of the automation
  keeps the stored ones. Unknown keys of a legacy entry are carried over by the conversion.
- A step or trigger of an unknown **kind** is kept as its raw object (`AutomationStep::Unknown`,
  `AutomationTrigger::Unknown`). The editor lists such a step with its kind and can move or remove
  it. An unknown trigger never fires. An automation that can reach an unknown step (nested, or
  through `run-automation`) is refused as a whole before it types anything (`findUnknownStep`).
  A known kind with a missing field is never treated as unknown.
- An automation with a **value** this build cannot read (a new typing speed, say) stays in the file at
  its place (`AutomationStore::unreadable`), is neither shown nor run, keeps its id reserved, and is
  reported in the recovery warnings at every start. Only an entry that is no automation at all (no
  object with an id) is removed by the salvage.
- A connection rename also follows the `connectionIds` of unknown triggers and unreadable automations.
- Duplicate copies unknown keys. An **import** strips them on purpose: the file is untrusted.
- An **import** asks before it saves when names of the file are already in the library (#6224,
  `AutomationImportChoiceDialog`): Add as copy (chosen, "… (imported)" under a fresh id), Skip, or
  Replace, per name or for all. Replace sends `import_automation` with `replace`
  (`SaveOrigin::ImportReplace`): the file's automation takes the stored one's place under its id, so
  what runs it keeps working. It keeps only `createdAt`, arrives with its triggers off, is never the
  user's own and drops the commands confirmed for the one it replaced.

## Scheduled automations

Scheduled runs (PROD-043, `src-tauri/src/schedules/`) are **backend-timed, frontend-executed**.
The backend owns the clock and every safety rule; each window owns its tabs and runs the workflow
runner, so it decides where a fired run can go. Schedules stay separate entries (they carry the
targets, the confirmation and the attempt history), each naming one automation (#5818).

```mermaid
sequenceDiagram
    participant L as Scheduler loop (15 s tick)
    participant M as ScheduleManager
    participant W as Each app window
    W->>M: register_schedule_window (on boot / reload)
    L->>M: tick(now, Local, open windows)
    M-->>L: fires (due, enabled, not paused, not overlapping)
    L->>W: schedule-fire {token, action, targets}
    W->>M: ack_schedule_run(token, targets it runs on itself)
    W->>W: open + connected tabs of the target connections only
    W->>M: report_schedule_run(token, outcome)
    M->>M: all windows reported -> record lastResult + history
    M-->>W: schedules-changed
```

- **Model** — `schedules.json` (versioned, per-entry salvage, unknown keys preserved, part of the
  backup): one automation (`action: {kind: "automation", automationId}`, schema v3), explicit targets (saved connection ids or a broadcast group, never
  the active tab), a rule (every N minutes / daily / weekly at a local `HH:MM`), a missed-run
  policy, and backend-owned state (`enabled`, `confirmedAt`, `enabledAt`, `lastRunAt`,
  `lastResult`, `history`) plus a global `paused` switch.
- **Attempt history** (`history.rs`, schema v2, #3528) — every settled attempt (a fired run or a
  skipped slot with its reason) becomes `lastResult` and the newest entry of the schedule's
  `history`, capped at the last 20. A fired run records its start time, duration and the ids of
  automation run-history records it produced (`runIds`, one per terminal); a paused slot records nothing. The log stays in
  `schedules.json` (a few KiB per schedule); the v1 → v2 migration seeds it from `lastResult`,
  and the version bump keeps an older build from overwriting it.
- **Schema v3** (`migrate.rs`, #5818 slice 10) — the boot migration rewrites a v1/v2 file right
  after `automations.json` is written: `{macro, macroId}` and `{workflow, workflowId}` become
  `{automation, automationId}` and each attempt's `macroRunIds`/`workflowRunIds` merge into
  `runIds`. Ids are kept, except a macro the automation migration re-ided (its id was taken by a
  workflow or an earlier macro), which follows the provenance records / `idRemaps` of
  `automations.json`. An id no legacy entry had keeps failing: when it now belongs to an
  automation of the other kind it becomes `missing-macro-<id>` / `missing-workflow-<id>`, so a
  deleted macro's schedule never runs a workflow. The v2 file is copied once to
  `schedules.json.pre-automations.bak`, and a v2 build refuses to overwrite the v3 file (PER-004).
  A restored backup (or a boot
  whose automation migration failed) is migrated without the id map, after the same one-time copy: its actions keep the legacy
  kind in `legacySource` until the next boot migration resolves them, and a run is skipped while
  the automation's provenance does not match.
- **Timing** — `timing.rs` is pure and generic over `chrono::TimeZone` (production uses
  `chrono::Local`). Intervals count absolute minutes from when the schedule was enabled; a local
  time that does not exist (spring-forward) fires at the first valid minute after the gap, and a
  time that occurs twice (fall-back) fires once, at the earlier occurrence.
- **Safety rules** (`manager.rs`) — new schedules are disabled; the first enable must carry the
  user's confirmation of the target hosts, and changing the action or targets disables the
  schedule and drops that confirmation; a due run is skipped while the previous one is in flight;
  a run more than 2 minutes late (app closed, machine asleep) is skipped with a logged reason or
  run once (per schedule); a paused period is never replayed. Runs go only to windows whose
  frontend registered as listening (a due run is held while none has, e.g. during boot); a window
  that does not acknowledge a run within 60 s is dropped from it, and a run no window settles
  within 6 hours is closed as failed.
- **Execution** (`src/store/scheduledRuns.ts`) — unattended: only connected tabs opened from a
  target connection, no prompts (a required parameter without a default or an un-allowlisted
  local program makes it skip/fail), and never while another run or macro playback is active in
  that window. The window resolves the automation (`fetchAutomationForRun`); a typing-only one
  plays like a macro, any other runs per target like a workflow, and either is recorded in the
  automation run history with the `scheduled` origin; one that the local-process gate refuses (below)
  is skipped with the reason, before anything is connected or typed; a missing one is skipped with
  "The
  automation no longer exists"; the status bar shows "N schedules on".
- **Run local process is experimental** (#5988) — with "Allow experimental features" off, no run
  starts that can reach the step (its own, in a conditional or loop, or through `run-automation`),
  whatever started it: sidebar, palette, hotkey, "Run on…", the on-connect / on-disconnect /
  on-output-match triggers or a schedule. The entry points refuse up front with the reason
  (`src/utils/localProcessGate.ts`, `src/store/localProcessRefusal.ts`), `runWorkflowOnTarget` (the
  only supplier of the spawn seam) refuses the whole run again, the spawn authorization catches a
  change during a run, and `run_local_process` checks the persisted settings whatever the frontend
  says (`authorize_spawn`). The `workflowLocalProcessEnabled` opt-in and the per-program allowlist
  (or prompt) are separate controls; a spawn needs all three.
- **What a Run local process step may start is decided in the backend** (#5994,
  `commands/local_process_policy.rs`), when it starts, for every run. The program is trimmed, refused
  when its name is ambiguous (hidden characters; on Windows also drive-relative, device, stream and
  trailing-dot forms), and resolved to one absolute file: a bare name only in the absolute directories
  of `PATH` (never the working directory; on Windows only as `.exe`). An allowlist entry must **equal**
  the program as written or the resolved path, with no normalization, and arguments are not part of
  it. Exactly that file is spawned. An unlisted program starts only as the file the user approved for
  this run. "Always allow" stores the resolved path, so it is pinned; older entries (a bare name, a
  relative path) keep working and are not. Settings that cannot be read refuse. The frontend holds no
  rule: it asks `check_local_process` first, to prompt. **Not protected:** the window itself, which
  writes the settings, reports the approval and can open a local shell; the arguments of an allowed
  program (an interpreter runs anything); a file, link or `PATH` directory that someone else can write,
  also between the check and the start; the inherited environment and working directory.
- **An imported automation confirms each command** (#6019, `automations/trust.rs`). The list is for
  automations made on this machine. `automation-trust.json` lists those by id with a fingerprint of
  what decides their local programs (their steps, the automations they run, their parameters), and
  the exact commands (resolved file and arguments) confirmed for any other. The mark is not part of
  an automation and the file is not a backup section, so no file can set or clear it; an edit, a
  rename or a copy (`save_automation` `copyOf`) does not either, and what a restore or an older build
  changed no longer matches its fingerprint. The runner passes the ids of the automations behind a
  command, outermost first; the backend checks that the stored ones really run each other that way
  and that the last has a step that can be this command, then every one that is not the user's own
  must have the command confirmed, because a caller also chooses the parameter values. Unconfirmed,
  it is asked about (exact command, what would not show is written out) or, unattended, refused. The
  first start with this check lists the whole library as the user's own. "Always allow" of a program
  that runs whatever it is told to (`local_process_interpreters.rs`) is asked about twice. Settings ▸
  Security lists the confirmed commands per automation, with revoke one, all of an automation and all,
  and warns at an allowed program of that kind (#6057); the file keeps the command itself, an older
  entry only its hash.
- **Schedules in the UI** (`src/components/Schedules/`, #6024) — a row says its state with the next
  run, the rule, the automation, the connections, why it will not run and how the last run ended
  with the whole reason (`scheduleStatus.ts`). The editor asks the scheduler for the next run before
  saving (`preview_schedule_next_run`), so its clock and daylight-saving rules decide, and says
  whether saving switches the schedule off (`scheduleSummary.ts` mirrors `ScheduleManager::save`).
  A missed run records `missedDueAt` apart from its reason. The one History also lists the scheduled
  times at which nothing ran, read from the schedules' attempts (`historyEntries.ts`); clearing the
  History clears them (`clear_schedule_history`) and keeps each `lastResult`. What an automation
  cannot do when nobody is there is `src/utils/unattended.ts`.
- **If a connection is closed: connect it or skip it** (#3527, per schedule, `connectIfNeeded`; a new
  schedule must choose, absent means skip) — the
  fire names one `connectWindow` (the main window, else the first listening one). That window
  connects each target with no connected terminal there through the shared saved-connection flow
  (`src/utils/connectSavedConnection.ts`) in its **unattended** mode, runs on those tabs too, and
  closes exactly the tabs it opened when the run ends (`src/store/scheduledConnect.ts`). The
  unattended connect never prompts: a missing password or key passphrase, a locked credential
  store or a rejected stored credential is refused in the frontend; the backend connect runs in
  core's `run_unattended` scope (`create_connection` with `unattended: true`), where an untrusted
  host key fails fast as `ConnectFailureKind::HostKeyUntrusted` and a keyboard-interactive round
  the saved password cannot answer as `InteractionRequired`. An **agent-hosted** target (#3877)
  carries the mode to its agent as `connection.create` `unattended: true` (protocol 0.23.0): the
  agent runs the connect in the same scope — in-process, or in the session daemon via
  `TERMIHUB_UNATTENDED` — relays no prompt, and also refuses a missing password or key passphrase
  as `InteractionRequired`; the typed kinds come back in `error.data.connect_failure`. An agent
  without `capabilities.unattendedConnect` is never asked: the target is skipped as "agent too old
  for unattended connect" (frontend) or refused with `agent_outdated` (`RemoteProxy`). Each
  refused target is recorded in the attempt with its reason. Turning the option on needs a fresh
  confirmation. A target connected in **another** window is not connected again (#3878): every
  window acknowledges the fire with the target connections it runs on itself, and the connect
  window asks `schedule_run_coverage` (waiting briefly until every other window acknowledged)
  and skips those, so each target runs once per fire, in the window that holds it.
- **Files** (`src/services/automationFileIo.ts`, #5818) — an export is `{ version, automations }`;
  an import also reads the `macros` / `workflows` lists of older builds. A file is not trusted:
  every entry is validated (`workflowSchema.ts`) and its unknown keys are left out, which the import
  dialog says by name; an entry with a step or trigger kind this build does not know is refused by
  name. An import gets fresh ids, arrives with its triggers and hotkeys switched off, and loses any
  script file reference (#4310). `run-automation` steps are pointed at
  the imported copies by id, never by name; what the file does not hold is reported.
- **Recording** (`src/store/slices/recordingSlice.ts`, `src/services/inputRecorder.ts`, #1674,
  #5818) — one terminal of a window at a time. It taps what that tab sends on behalf of the user:
  xterm's user input (`xtermUserInput.ts` drops the focus reports and query replies that share
  `onData`), pastes (a slot is reserved when the paste is asked for, so it keeps its place while
  the clipboard is read) and dropped paths. The recording lives in frontend memory only, and only a
  save or a discard ends it; `prepareWindowClose` and `prepareAppQuit` ask while one exists. Input
  typed while the text before the cursor is a password prompt, and not echoed, is kept apart and
  stored only on request.
- **Run history** (`src-tauri/src/automations/history*.rs`, #3543, #5818) — every run on a terminal is
  recorded fire-and-forget in `automation-runs.json`: automation id + name, start/end, outcome,
  steps, terminal, origin. Metadata only, never what was typed or printed. Capped at the newest 200
  records and 90 days; shown in the Automations sidebar's History section.
