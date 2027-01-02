/**
 * One named screenshot per Automations surface and state (#5818, slice 12), at the
 * minimum window and the usual one, in dark and light, for a usability review by
 * someone who did not build them.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts automationGallery`.
 * The shots land in `test-results/screens/automations/`, named
 * `<surface>--<state>--<window>--<theme>.png`, with `index.json` beside them: what the
 * user wants to do in each, so a reviewer grades a situation and not a picture.
 * Every shot is also audited for layout, so a broken state fails here.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import { VISUAL_SESSION_ID } from "./harness/interactionIds";
import type { VisualScenario } from "./harness/mockBackend";
import type { VisualHandle } from "./harness/visualHandle";
import { auditLayout } from "./layoutAudit";
import { setSidebarWidth, sidebarMinWidth, sizeSidebarToMin } from "./sidebarSize";
import { middleEllipsisProblems } from "./middleEllipsisAudit";
import { busyRestRows, selectedRestRows } from "./sharedRowAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "automations");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;
const STAMP = "2026-10-01T12:00:00Z";
/** The time it is in every picture, so "today" and "tomorrow" fit the data. */
const NOW = "2026-10-01T18:00:00Z";
/** A connection of the mock backend, by its id. */
const BUILD_BOX = "Work/Build Box";

/** Every state, and what the user wants to do there. */
const STATES = {
  "sidebar--empty": "First visit: understand what an automation is and make one.",
  "sidebar--filled": "Find an automation among several and see which ones start by themselves.",
  "sidebar--selected": "The selected automation: change it.",
  "sidebar--selected-room":
    "A selected automation with a 20-character name and a long trigger: read both whole (#6723).",
  "sidebar--just-saved": "An automation was just saved: which row changed?",
  "sidebar--folder-more":
    "A focused folder of automations: see that it has more actions behind its … (#8022).",
  "sidebar--folder-menu":
    "A folder of automations: find what it can do from its … and choose it (#8022).",
  "sidebar--narrow": "The narrowest sidebar: tell the automations apart, see which failed.",
  "sidebar--blocked-reason":
    "An automation cannot run: read why under its row, without hovering, and open the switch (#9304).",
  "sidebar--failed-reason":
    "An automation's last run failed: read why under its row and take the way on (#9304).",
  "sidebar--running": "Something runs in another tab: see where and which step, get there.",
  "status-bar--running":
    "An automation runs, its toast hidden: see it in the status bar, show its terminal or stop it (#9552).",
  "sidebar--two-runs": "Two automations run in three terminals: tell them apart, stop one.",
  "sidebar--waiting": "One run waits for the user, another one goes on: which needs something?",
  "sidebar--switched-off": "Triggers were just switched off: what no longer happens?",
  "sidebar--dead-trigger": "What starts this one, and what does not?",
  "sidebar--delete-used": "Delete an automation that a schedule and another one use.",
  "sidebar--long": "Many automations with long names and many connections.",
  "sidebar--search-empty": "A search finds nothing: get back to the list.",
  "sidebar--new-menu": "Make an automation without first choosing a kind of it (#8297).",
  "editor--new-steps": "Make an automation step by step.",
  "editor--new-keys": "Make one that only types keys; nothing else should be in the way.",
  "editor--full": "Read a long automation: steps, triggers, values, tags.",
  "editor--triggers": "See and change what starts this automation.",
  "editor--triggers-many":
    "Bind a trigger to one of ~30 connections in folders: find it by search (#9305).",
  "editor--add-step": "Choose the next step.",
  "editor--invalid": "Save was refused: see why and where.",
  "editor--local-process-off": "A step runs a program, but experimental features are off.",
  "editor--unknown-step": "A step of a newer version: see that it cannot run here.",
  "editor--blocked-collapsed": "Closed, can one tell which step keeps it from running?",
  "editor--settings-aside": "Open settings was chosen: the editor waits with its changes.",
  "editor--add-trigger": "Choose what starts it.",
  "editor--dead-trigger": "A trigger was added that can never start it.",
  "editor--while-running": "Change an automation while it runs.",
  "editor--on-connect": "Make it run when a connection opens, below another trigger.",
  "editor--hotkey": "Press the keys of a hotkey that an app shortcut already uses.",
  "editor--hotkey-other": "Press the keys of a hotkey that another automation uses.",
  "editor--wait-step": "Change how long a step waits.",
  "editor--condition-step": "Run steps only for production.",
  "editor--loop-step": "Repeat steps.",
  "editor--wait-for-user-step": "A step at which the user types something, e.g. a password.",
  "editor--step-menu": "Add a step right below this one.",
  "editor--insert-step": "Add a step between two others, with the pointer.",
  "editor--more-keys": "Type a key that has no letter.",
  "recording--chip": "Know that typing is being recorded, and stop it.",
  "recording--password-prompt": "Typing a password while recording: know that it is noticed.",
  "recording--echo-off":
    "A program asks for a code with its echo off, in words no list knows: is it noticed? (#6014)",
  "recording--save": "Name the recording, or add it to an automation.",
  "recording--save-no-enter": "The recording does not end with Enter: what will it do?",
  "recording--save-password": "Decide what happens to the password that was typed.",
  "recording--unsaved": "The dialog was closed: the recording is still there.",
  "recording--quit": "Quit while recording: do not lose what was typed.",
  "recording--record-steps": "Record the next step for the editor, and get back.",
  "run--target-picker": "Choose where to run.",
  "run--pick-not-connected":
    "Pick terminals with one not connected: why can I not tick it, and what do I do? (#9950, #9970)",
  "run--confirmation": "About to type into several terminals: check which.",
  "run--running": "The automation types into this terminal: see progress, stop it.",
  "run--running-steps":
    "A step-by-step run in this terminal: stop it from the toolbar or its toast (#8581).",
  "run--program": "A step wants to start a program on this computer: allow it or not.",
  "run--program-refused": "The program was not allowed: what became of the run?",
  "run--program-output":
    "A step runs a program: whose output is it, and can the list still be read? (#8584)",
  "run--program-output-failed":
    "The program failed: see that it ended, its exit code and what it printed last (#8584).",
  "run--program-output-history":
    "After the run: what did the program print? Read it in the History (#8584).",
  "run--stopped": "A run was stopped: how far did it get?",
  "run--stopped-history":
    "Follow the stopped run's History link: that run is open, with the focus on it (#9162).",
  "run--replace": "Start one while another one runs: what happens to it?",
  "run--side-by-side": "Start one in another terminal while one runs: both go on (#6042).",
  "run--stopped-by": "A run was stopped by another one: see which, in the History (#6042).",
  "run--wait-ended": "Nobody continued a run that waited: what now?",
  "run--no-terminal": "Run one while nothing is open: what can be chosen?",
  "run--quit": "Quit while automations run: know what is stopped.",
  "run--password-wait": "The run waits for a password: type it, then go on.",
  "run--password-still-asked": "Continue was pressed too early: the terminal still asks.",
  "run--password-typed": "The password was typed: let the run go on.",
  "run--password-wait-elsewhere": "A run waits in a terminal that does not show.",
  "run--values": "The automation asks for a value before it runs.",
  "run--failed": "A run failed: see which step and why, and what to do.",
  "run--fanout-failed":
    "A run on several terminals failed: see where and why, and run it again as one run (#7164).",
  "run--missing-refused":
    "A step runs a deleted automation: see that it cannot run, and choose another (#6925).",
  "run--missing-skipped":
    "Run one whose tolerated step runs a deleted automation: see before it starts that it is skipped (#6937).",
  "run--missing-skipped-confirmation":
    "Confirm it on several terminals: the skipped step is said there too (#6937).",
  "editor--missing-refused":
    "Edit one whose step runs a deleted automation: see why it cannot run (#6925).",
  "run--history": "Find out what ran, when, where and how it ended.",
  "run--history-filtered": "One automation's runs: tell each run apart without opening it.",
  "run--history-new-failure":
    "The closed History said 1 new failure: see which run, opened, among what failed (#9308).",
  "run--history-twins":
    "One automation ran on two terminals at once: tell which row is which terminal (#7246).",
  "run--history-twins-narrow":
    "The narrowest sidebar: still tell which of the two runs went to which terminal (#8118).",
  "run--history-list-closed":
    "The list was closed for the History: see the automations are still there.",
  "run--history-narrow":
    "The narrowest sidebar: scan the runs for what failed and when, one two-line row each (#8076).",
  "run--history-details":
    "An opened run at the narrowest sidebar: read who started it and where, never cut mid-word (#8076).",
  "run--history-details-retry":
    "A run failed because its terminal dropped: run it again there, first (#9303).",
  "run--history-details-edit":
    "A run failed because the automation is wrong: edit the step, first (#9303).",
  "run--history-room": "Look through the recent runs at the smallest window: several at once.",
  "editor--triggers-deleted": "The connection a trigger watched was deleted: see and fix it.",
  "schedules--list":
    "See what runs by itself and when, and why one failed, under its row (#9551); turn one off.",
  "schedules--run-now":
    "Run a schedule now to check it works, without waiting for tomorrow (#9551).",
  "schedules--list-room":
    "Schedules is open: the automations above still show whole, warnings included (#6115).",
  "schedules--missed": "A scheduled run was missed and one failed: find out why.",
  "schedules--closed": "The section is closed: does anything need attention?",
  "status-bar--schedules":
    "A schedule failed and one was missed: see which from the status bar, go to one, or pause all (#10266).",
  "schedules--first-on-long": "Switch on a long one for several connections.",
  "schedules--history": "Look up last night in the History: what ran, what did not, why.",
  "schedules--deleted": "A schedule's connection was deleted: see that it cannot run.",
  "schedules--paused": "All schedules are paused: see it, and that nothing runs.",
  "schedules--new": "A new schedule, opened from an automation: what is still to choose.",
  "schedules--new-refused": "Save was refused: see what is missing.",
  "schedules--new-nightly": "Every night, also on a closed connection: check before saving.",
  "schedules--saved": "The schedule was saved: is it on?",
  "schedules--first-on": "Switch it on for the first time: check what it will do.",
  "schedules--first-on-connects": "The same for one that also connects.",
  "schedules--editor-many":
    "Run a schedule on a whole folder of ~30 connections, and see what was chosen (#9305).",
  "schedules--editor": "Change an automation that runs every night on chosen connections.",
  "schedules--editor-deleted": "Edit a schedule whose connection was deleted.",
  "schedules--editor-asks": "Schedule an automation that asks for a value: can it run alone?",
  "schedules--editor-password": "Schedule an automation that may meet a password prompt.",
  "schedules--editor-waits": "Schedule an automation that waits for the user.",
  "palette--automations": "Find an automation by name and know what Enter does.",
  "palette--triggers-off": "Run one whose triggers are off: does it still run?",
  "palette--no-terminal": "The same without a terminal.",
  "palette--cannot-run": "Find one that cannot run: why?",
  "import--entry": "Get to the import.",
  "import--shown": "The imported ones in the list: which one needs a look?",
  "import--notes": "After an import: what came in, was switched off, left out, refused.",
} as const;
type State = keyof typeof STATES;

const automation = (over: Record<string, unknown>) => ({
  tags: [],
  steps: [{ kind: "send-command", command: "make" }],
  triggers: [],
  createdAt: STAMP,
  // Before any of the runs, so that a run can name its step.
  updatedAt: "2026-09-01T12:00:00Z",
  ...over,
});

/** A library with every kind of row. */
const LIBRARY = [
  automation({
    id: "keys",
    name: "Deploy staging",
    description: "Pull, build and restart the web tier",
    steps: [
      {
        kind: "type-keys",
        chunks: [
          { data: "git pull", delayMs: 0 },
          { data: "\r", delayMs: 180 },
        ],
        timing: "recorded",
        recorded: true,
      },
    ],
  }),
  automation({
    id: "full",
    name: "Release",
    description: "Build, check and announce a release",
    tags: ["release", "ops"],
    steps: [
      {
        kind: "type-keys",
        chunks: [
          { data: "git fetch --all --prune", delayMs: 0 },
          { data: "\r", delayMs: 180 },
        ],
        timing: "fixed",
        fixedDelayMs: 25,
        recorded: true,
      },
      {
        kind: "send-command",
        command: "make -C /srv/release/current build test package ENV=${env}",
        retry: { count: 3, delayMs: 1000, backoff: "exponential" },
        continueOnError: true,
      },
      { kind: "wait-for-output", pattern: "Build (OK|DONE)", isRegex: true, timeoutMs: 60000 },
      {
        kind: "conditional",
        condition: { left: "${env}", op: "eq", right: "prod" },
        then: [{ kind: "wait", delayMs: 1200 }],
      },
      { kind: "run-local-process", program: "notify-send", args: ["released", "${env}"] },
    ],
    triggers: [
      { kind: "hotkey", binding: "Ctrl+Alt+R" },
      { kind: "on-output-match", connectionIds: [BUILD_BOX], pattern: "Continue?" },
    ],
    parameters: [{ name: "env", type: "enum", options: ["dev", "prod"], default: "dev" }],
  }),
  automation({
    id: "off-trigger",
    name: "Nightly cleanup",
    triggers: [{ kind: "on-connect", connectionIds: [BUILD_BOX] }],
    triggersEnabled: false,
  }),
  automation({
    id: "off-hotkey",
    name: "Restart the proxy",
    triggers: [{ kind: "hotkey", binding: "Ctrl+Alt+P" }],
  }),
  automation({
    id: "unknown",
    name: "From a newer version",
    steps: [
      { kind: "send-command", command: "uptime" },
      { kind: "take-snapshot", volume: "data" },
    ],
  }),
  automation({ id: "failed", name: "Nightly backup of the Frankfurt replica" }),
];

const run = (over: Record<string, unknown>) => ({
  automationName: "Release",
  automationId: "full",
  startedAt: STAMP,
  endedAt: STAMP,
  status: "completed",
  stepsCompleted: 5,
  total: 5,
  targetLabel: "prod-web",
  origin: "manual",
  ...over,
});
/** The nightly cleanup at 02:00 on a day: its run, and the schedule's attempt. */
const nightlyRun = (month: string, day: string) =>
  run({
    id: `n${month}-${day}`,
    automationId: "off-trigger",
    automationName: "Nightly cleanup",
    startedAt: `2026-${month}-${day}T02:00:00Z`,
    endedAt: `2026-${month}-${day}T02:00:04Z`,
    stepsCompleted: 1,
    total: 1,
    targetLabel: "Build Box",
    origin: "scheduled",
  });
const nightlyAttempt = (month: string, day: string) => ({
  at: `2026-${month}-${day}T02:00:04Z`,
  startedAt: `2026-${month}-${day}T02:00:00Z`,
  durationMs: 4000,
  outcome: "completed",
  message: "Ran on 1 terminal",
  runIds: [`n${month}-${day}`],
});
const RUNS = [
  // Started by another automation, with a long caller name (#6326, hist-r1).
  run({
    id: "r6",
    origin: "run-by-automation",
    startedByName: "Nightly backup of the Frankfurt replica",
    endedAt: "2026-10-01T12:01:13Z",
  }),
  run({ id: "r2", origin: "palette", endedAt: "2026-10-01T12:01:12Z" }),
  run({ id: "r3", status: "cancelled", stepsCompleted: 2, origin: "hotkey" }),
  nightlyRun("10", "01"),
  run({
    id: "r1",
    automationId: "failed",
    automationName: "Nightly backup of the Frankfurt replica",
    startedAt: "2026-10-01T01:00:00Z",
    endedAt: "2026-10-01T01:00:01Z",
    status: "failed",
    stepsCompleted: 0,
    total: 1,
    failedStepIndex: 0,
    error: "the target terminal is no longer connected",
    failure: { kind: "disconnected" },
    targetLabel: "Build Box",
    origin: "scheduled",
  }),
  run({
    id: "r4",
    origin: "on-output-match",
    continuedFailures: 1,
    endedAt: "2026-09-30T09:00:00Z",
  }),
  run({
    id: "r5",
    automationId: "keys",
    automationName: "Deploy staging",
    total: 2,
    endedAt: "2026-09-30T08:00:00Z",
  }),
  nightlyRun("09", "30"),
];

/** A run the automation itself failed: its editor is the way on (#9303). */
const BROKEN_RUN = run({
  id: "rb",
  automationId: "failed",
  automationName: "Nightly backup of the Frankfurt replica",
  startedAt: "2026-10-01T03:00:00Z",
  endedAt: "2026-10-01T03:00:01Z",
  status: "failed",
  stepsCompleted: 0,
  total: 1,
  failedStepIndex: 0,
  failure: { kind: "invalidPattern", pattern: "([a-z]+" },
  targetLabel: "Build Box",
  origin: "manual",
});

/** One automation run on two terminals at once: same trigger, same second (#7246). */
const TWIN_RUNS = [
  run({ id: "t1", endedAt: "2026-10-01T12:01:14Z", targetLabel: "pr-auto-ssh-0c243c7e" }),
  run({ id: "t2", endedAt: "2026-10-01T12:01:14Z", targetLabel: "pr-auto-local-0c243c7e" }),
  ...RUNS,
];

const schedule = (over: Record<string, unknown>) => ({
  running: false,
  action: { kind: "automation", automationId: "failed" },
  targets: { kind: "connections", connectionIds: [BUILD_BOX] },
  rule: { kind: "daily", time: "02:00" },
  missedRuns: "skip",
  enabled: true,
  confirmedAt: STAMP,
  nextRunAt: "2026-10-02T02:00:00Z",
  createdAt: STAMP,
  updatedAt: STAMP,
  ...over,
});
/** Missed today at 02:00, noticed when termiHub was opened at 07:45. */
const MISSED = {
  at: "2026-10-01T07:45:00Z",
  outcome: "skipped",
  missedDueAt: "2026-10-01T02:00:00Z",
  message: "termiHub was closed or the computer was asleep",
};
const CLEANED_TODAY = nightlyAttempt("10", "01");
const CLEANED_YESTERDAY = nightlyAttempt("09", "30");
/** Failed today at 01:00: the run `r1`. */
const FAILED = {
  at: "2026-10-01T01:00:01Z",
  startedAt: "2026-10-01T01:00:00Z",
  durationMs: 1200,
  outcome: "failed",
  message: "Build Box: The terminal stopped accepting input",
  runIds: ["r1"],
};
const NIGHTLY = schedule({
  id: "s1",
  name: "Clean up every night",
  action: { kind: "automation", automationId: "off-trigger" },
  connectIfNeeded: true,
  lastRunAt: CLEANED_TODAY.startedAt,
  lastResult: CLEANED_TODAY,
  history: [CLEANED_TODAY, CLEANED_YESTERDAY],
});
const HEALTH_CHECK = schedule({
  id: "s2",
  name: "Health check",
  action: { kind: "automation", automationId: "keys" },
  rule: { kind: "interval", everyMinutes: 30 },
  enabled: false,
  confirmedAt: undefined,
  nextRunAt: undefined,
});
const ARCHIVE = schedule({
  id: "s3",
  name: "Copy to the archive",
  rule: { kind: "daily", time: "01:00" },
  nextRunAt: "2026-10-02T01:00:00Z",
  lastRunAt: FAILED.startedAt,
  lastResult: FAILED,
  history: [FAILED],
});
const SCHEDULES = { paused: false, schedules: [NIGHTLY, HEALTH_CHECK, ARCHIVE] };
/** A night in which one was missed and one failed. */
const TROUBLED = {
  paused: false,
  schedules: [{ ...NIGHTLY, lastResult: MISSED, history: [MISSED, CLEANED_YESTERDAY] }, ARCHIVE],
};
/** The runs of that night: the missed one left none. */
const TROUBLED_RUNS = RUNS.filter((r) => (r as { id?: string }).id !== "n10-01");
const DELETED = {
  paused: false,
  schedules: [
    { ...NIGHTLY, targets: { kind: "connections", connectionIds: ["Work/Old Build Box"] } },
    HEALTH_CHECK,
  ],
};
/** Automations that cannot simply run alone. */
const UNATTENDED = [
  ...LIBRARY,
  automation({
    id: "asks",
    name: "Deploy a version",
    steps: [{ kind: "send-command", command: "deploy ${version}" }],
    parameters: [{ name: "version", type: "string", required: true }],
  }),
  automation({
    id: "sudo",
    name: "Restart the web server",
    steps: [{ kind: "send-command", command: "sudo systemctl restart nginx" }],
  }),
];

/** One of every step that is edited in place, and what meets a password. */
const BODIES = [
  ...LIBRARY,
  automation({
    id: "bodies",
    name: "Check the web tier",
    steps: [
      { kind: "wait", delayMs: 2500 },
      {
        kind: "conditional",
        condition: { left: "${env}", op: "eq", right: "prod" },
        then: [{ kind: "send-command", command: "systemctl status nginx" }],
        else: [{ kind: "send-command", command: "docker ps" }],
      },
      {
        kind: "loop",
        loop: { kind: "count", count: 3 },
        body: [{ kind: "send-command", command: "curl -sf localhost/health" }],
      },
      { kind: "wait-for-user", message: "Type your password" },
    ],
    triggers: [
      { kind: "hotkey", binding: "Ctrl+Alt+W" },
      { kind: "on-connect", connectionIds: [BUILD_BOX] },
    ],
    parameters: [{ name: "env", type: "enum", options: ["dev", "prod"], default: "dev" }],
  }),
  automation({
    id: "password",
    name: "Restart the web server",
    steps: [
      { kind: "send-command", command: "sudo systemctl restart nginx" },
      { kind: "wait-for-user", message: "Type your password" },
      { kind: "send-command", command: "systemctl status nginx" },
    ],
  }),
];

/** An import that needs every note. */
const IMPORT = JSON.stringify({
  version: 1,
  automations: [
    automation({ id: "a", name: "Hot", triggers: [{ kind: "hotkey", binding: "F9" }] }),
    automation({ id: "b", name: "Snapshot", steps: [{ kind: "take-snapshot" }] }),
    { ...automation({ id: "c", name: "Partly known" }), later: true },
  ],
});

/** Automations that keep running: a wait that does not end while the page is shot. */
const running = {
  automations: [
    automation({
      id: "health",
      name: "Health check",
      steps: [
        { kind: "send-command", command: "curl -sf localhost/health" },
        { kind: "wait-for-output", pattern: "never printed", timeoutMs: 600_000 },
        { kind: "send-command", command: "systemctl status nginx" },
      ],
    }),
    automation({
      id: "typing",
      name: "Deploy staging",
      description: "Pull, build and restart the web tier",
      steps: [
        {
          kind: "type-keys",
          chunks: [
            { data: "git pull\r", delayMs: 0 },
            { data: "make deploy\r", delayMs: 600_000 },
          ],
          timing: "recorded",
          recorded: true,
        },
      ],
    }),
    ...BODIES.filter((a) => (a as { id?: string }).id === "password"),
    automation({
      id: "program",
      name: "Announce a release",
      // A long command line: the failure toast names the program only (#8082).
      steps: [
        {
          kind: "run-local-process",
          program: "/usr/bin/notify-send",
          args: [
            "/var/folders/b0/5k7z8ghx265gvbt_xph1trvh0000gn/T/termihub-app-config/released",
            "one",
          ],
        },
      ],
    }),
    automation({
      id: "missing",
      name: "Deploy and check",
      steps: [
        { kind: "send-command", command: "make deploy" },
        { kind: "run-automation", automationId: "deleted" },
      ],
    }),
    // Fails at step 2 while it runs: a deleted automation no longer does (#6925).
    automation({
      id: "verify",
      name: "Deploy and verify",
      steps: [
        { kind: "send-command", command: "make deploy" },
        { kind: "wait-for-output", pattern: "deployed", timeoutMs: 300 },
      ],
    }),
  ],
  runs: [],
  schedules: { paused: false, schedules: [] },
};

/** A library with a program step that prints a build log (#8584). */
const building = {
  ...running,
  automations: [
    ...running.automations,
    automation({
      id: "prog",
      name: "Build the release",
      steps: [{ kind: "run-local-process", program: "make", args: ["release"] }],
    }),
  ],
};

/**
 * Hold the program a "Run local process" step starts (#8584): the mock answers at
 * once, so the page keeps the `run_local_process` call open until
 * {@link endProgram}, and {@link printFromProgram} streams its lines.
 */
async function holdProgram(page: Page): Promise<void> {
  await page.evaluate(() => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__;
    const invoke = internals.invoke.bind(internals);
    const held = window as unknown as {
      __heldProgram?: { runId: string; end: (outcome: unknown) => void };
    };
    internals.invoke = (cmd, args) => {
      if (cmd !== "run_local_process") return invoke(cmd, args);
      const runId = String((args as { runId?: string } | undefined)?.runId ?? "");
      return new Promise((resolve) => {
        held.__heldProgram = { runId, end: resolve };
      });
    };
  });
}

/** Print `lines` from the held program, as its output events would. */
async function printFromProgram(page: Page, lines: [string, string][]): Promise<void> {
  await page.waitForFunction(() => (window as { __heldProgram?: unknown }).__heldProgram);
  await page.evaluate(async (all) => {
    const { runId } = (window as unknown as { __heldProgram: { runId: string } }).__heldProgram;
    for (const [stream, line] of all) {
      await window.__visual.emit("workflow-local-process-output", { runId, stream, line });
    }
  }, lines);
}

/** End the held program with `exitCode`. */
async function endProgram(page: Page, exitCode: number): Promise<void> {
  await page.evaluate((code) => {
    const held = window as unknown as { __heldProgram: { end: (outcome: unknown) => void } };
    held.__heldProgram.end({ exitCode: code, timedOut: false, cancelled: false });
  }, exitCode);
}

/** A build log of `count` lines, a warning on stderr every seventh line. */
function buildLog(count: number): [string, string][] {
  return Array.from({ length: count }, (_, i): [string, string] =>
    (i + 1) % 7 === 0
      ? ["stderr", `warning: unused variable in src/module_${i + 1}.rs`]
      : ["stdout", `   Compiling crate-${i + 1} v0.${i + 1}.0`]
  );
}

/** One whose tolerated step runs a deleted automation: it runs, and says so first (#6937). */
const skipping = {
  ...running,
  automations: [
    automation({
      id: "skipping",
      name: "Deploy and check",
      steps: [
        { kind: "send-command", command: "make deploy" },
        { kind: "run-automation", automationId: "deleted", continueOnError: true },
        { kind: "send-command", command: "make smoke-test" },
      ],
    }),
  ],
};

/** The store actions and fields the states are set up with. */
interface GalleryState {
  sidebarView: string;
  setSidebarView(view: string): void;
  loadAutomations(): Promise<void>;
  loadAutomationRuns(): Promise<void>;
  loadSchedules(): Promise<void>;
  openScheduleEditor(target: {
    scheduleId?: string;
    action?: { kind: string; automationId: string };
  }): void;
  openSettingsTab(target: { category: string }): void;
  prepareAppQuit(): string;
  setCommandPaletteOpen(open: boolean): void;
  recordInput(
    tabId: string,
    data: string,
    readPrompt?: (then: (before: string, hidden?: boolean) => void) => void
  ): void;
  recording: { tabId: string } | null;
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/**
 * ~30 saved connections in folders (one nested), for the shared connection
 * picker of triggers and schedules (#9305).
 */
function manyConnections(): Pick<VisualScenario, "extraFolders" | "extraConnections"> {
  const sites = ["Frankfurt", "Dublin", "Virginia"];
  const extraFolders: unknown[] = sites.map((site) => ({
    id: `many-${site}`,
    name: site,
    parentId: null,
    isExpanded: false,
  }));
  extraFolders.push({
    id: "many-Frankfurt/db",
    name: "Databases",
    parentId: "many-Frankfurt",
    isExpanded: false,
  });
  const extraConnections: unknown[] = [];
  for (const site of sites) {
    for (let k = 1; k <= 8; k++) {
      extraConnections.push({
        id: `many-${site}-web${k}`,
        name: `web-${k}`,
        folderId: `many-${site}`,
        config: { type: "ssh", config: { host: `web${k}.${site.toLowerCase()}.example.com` } },
      });
    }
  }
  for (let k = 1; k <= 6; k++) {
    extraConnections.push({
      id: `many-db${k}`,
      name: `pg-${k}`,
      folderId: "many-Frankfurt/db",
      config: { type: "ssh", config: { host: `pg${k}.frankfurt.example.com` } },
    });
  }
  return { extraFolders, extraConnections };
}

/** Boot the app with the gallery's library, on the Automations sidebar. */
async function boot(page: Page, theme: string, scenario: VisualScenario = {}): Promise<void> {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(
    (s) => {
      window.__VISUAL_SCENARIO__ = s;
    },
    {
      populated: true,
      automationData: { automations: LIBRARY, runs: RUNS, schedules: SCHEDULES },
      ...scenario,
    }
  );
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(async (t) => {
    const state = window.__visual.store.getState() as unknown as GalleryState;
    if (state.sidebarView !== "automations") state.setSidebarView("automations");
    await Promise.all([state.loadAutomations(), state.loadAutomationRuns(), state.loadSchedules()]);
    window.__visual.applyTheme(t);
  }, theme);
  await page.locator(id("automation-sidebar")).waitFor();
}

/** Boot with `count` connected terminals. */
async function bootWithTerminals(
  page: Page,
  theme: string,
  count: number,
  scenario: VisualScenario = {}
): Promise<void> {
  await boot(page, theme, { terminal: true, ...scenario });
  for (let i = 0; i < count; i += 1) {
    if ((await page.locator("[data-testid^='tab-close-']").count()) <= i) {
      await page.locator(id("terminal-view-new-terminal")).click();
    }
  }
  await page.locator(".xterm").last().waitFor();
}

/** Print `text` in the `n`th terminal, as its session would. */
async function print(page: Page, n: number, text: string): Promise<void> {
  await page.evaluate(
    async ([id, data]) => {
      await window.__visual.emit("terminal-output", { session_id: id, data: btoa(data) });
    },
    [n === 1 ? VISUAL_SESSION_ID : `${VISUAL_SESSION_ID}-${n}`, text]
  );
}

/**
 * Start recording from the toolbar and type `keys`, each after `prompt`; `hidden` is
 * what the terminal's PTY says about the echo (#6014).
 */
async function record(page: Page, keys: [string, string][], hidden = false): Promise<void> {
  const recording = await page.evaluate(
    () => (window.__visual.store.getState() as unknown as GalleryState).recording !== null
  );
  if (!recording) {
    await page.locator(id("automation-record-btn")).click();
    await page.locator(id("terminal-view-active-recording")).waitFor();
  }
  await page.evaluate(
    ([typed, echoOff]) => {
      for (const [data, prompt] of typed) {
        const state = window.__visual.store.getState() as unknown as GalleryState;
        state.recordInput(state.recording!.tabId, data, (then) => then(prompt, echoOff));
      }
    },
    [keys, hidden] as const
  );
}

/** Open a row's editor: double-click, as on a connection row (#8097). */
async function edit(page: Page, automationId: string): Promise<void> {
  await page.locator(id(`automation-item-${automationId}`)).dblclick();
  await page.locator(id("automation-editor-dialog")).waitFor();
}

/** Press a row's hover action (Run or Stop): point at the row first (#8097). */
async function rowAction(page: Page, testId: string, automationId: string): Promise<void> {
  await page.locator(id(`automation-row-${automationId}`)).hover();
  await page.locator(id(testId)).click();
}

/** Open a row's menu with a right-click, as a user does. */
async function openRowMenu(page: Page, automationId: string): Promise<void> {
  await page.locator(id(`automation-item-${automationId}`)).click({ button: "right" });
  await page.locator("[role=menu]").waitFor();
}

/**
 * New ▾ ▸ Automation…, the one way to make one (#8297). With `"keys"` it then
 * adds a "Type keys" step, as a user makes one that only types keys.
 */
async function newAutomation(page: Page, entry: "steps" | "keys"): Promise<void> {
  await page.locator(id("automation-new-btn")).click();
  await page.locator(id("automation-new-automation")).click();
  await page.locator(id("automation-editor-dialog")).waitFor();
  if (entry === "keys") {
    await page.locator(id("automation-editor-add-step")).click();
    await page.locator(id("automation-editor-add-step-type-keys")).click();
    await page.locator(id("automation-editor-keys-text-0-0")).waitFor();
  }
}

/** Choose "Run on…" of a row. */
async function runOn(page: Page, automationId: string): Promise<void> {
  await page.locator(id(`automation-item-${automationId}`)).click({ button: "right" });
  await page.locator(id(`automation-menu-run-on-${automationId}`)).click();
  await page.locator(id("run-targets-dialog")).waitFor();
}

/** Quit the app, as its menu does. */
async function requestQuit(page: Page): Promise<void> {
  const asked = await page.evaluate(() =>
    (window.__visual.store.getState() as unknown as GalleryState).prepareAppQuit()
  );
  expect(asked).toBe("prompt");
  await page.locator(QUIT).waitFor();
}

const QUIT = id("close-window-decision-dialog");
const EDITOR = id("automation-editor-dialog");
const SIDEBAR = id("automation-sidebar");

/**
 * #6431: whether the first element `selector` finds lies whole in the view of
 * the scrolled list around it, above the fade on the list's last pixels. Runs
 * in the page.
 */
function wholeInList(selector: string): string | null {
  const el = document.querySelector<HTMLElement>(selector);
  const list = el?.closest<HTMLElement>(".automation-sidebar__list, .automation-history__list");
  if (!el || !list) return `${selector}: not in a list`;
  const view = list.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  const fade = parseFloat(getComputedStyle(list, "::after").height) || 0;
  const more = list.scrollTop + list.clientHeight < list.scrollHeight - 1;
  const bottom = view.bottom - (more ? fade : 0);
  return box.top >= view.top - 0.5 && box.bottom <= bottom + 0.5
    ? null
    : `${selector}: ${Math.round(box.top)}..${Math.round(box.bottom)} outside ${Math.round(view.top)}..${Math.round(bottom)}`;
}

/**
 * The history rows wholly in view in the history's scrolled list (#6418): at
 * the smallest window it showed about one.
 */
function wholeHistoryRows(): number {
  const list = document.querySelector('[data-testid="automation-history-list"]');
  if (!list) return 0;
  const view = list.getBoundingClientRect();
  return Array.from(list.querySelectorAll<HTMLElement>(".automation-history__row")).filter(
    (row) => {
      const box = row.getBoundingClientRect();
      return box.top >= view.top - 0.5 && box.bottom <= view.bottom + 0.5;
    }
  ).length;
}

/**
 * Rows of the sidebar's scrolled lists whose visible part lies under a section
 * header (#6418): what shows of a row never hides behind a header.
 */
function rowsUnderHeaders(): string[] {
  const headers = Array.from(
    document.querySelectorAll<HTMLElement>(
      "[data-testid=automation-sidebar] .sidebar-section-header"
    )
  ).map((h) => h.getBoundingClientRect());
  const problems: string[] = [];
  for (const list of Array.from(
    document.querySelectorAll<HTMLElement>(
      ".automation-sidebar__list, .automation-history__list, .schedules__list"
    )
  )) {
    const view = list.getBoundingClientRect();
    for (const row of Array.from(list.children) as HTMLElement[]) {
      const box = row.getBoundingClientRect();
      const top = Math.max(box.top, view.top);
      const bottom = Math.min(box.bottom, view.bottom);
      if (bottom - top < 1) continue;
      if (headers.some((h) => top < h.bottom - 0.5 && bottom > h.top + 0.5)) {
        problems.push(row.dataset.testid ?? row.className);
      }
    }
  }
  return problems;
}

/**
 * What is wrong with the history rows at this width (#6326): a trigger whose
 * "by" / "from" is cut or outside its row, a cut name without room for its
 * "…", or a row whose text starts at another x than its siblings'.
 */
function historyRowProblems(): string[] {
  const problems: string[] = [];
  const starts = new Set<number>();
  for (const row of Array.from(
    document.querySelectorAll<HTMLElement>(".automation-history__row")
  )) {
    const name = row.querySelector(".automation-history__name")?.textContent ?? "?";
    const box = row.getBoundingClientRect();
    starts.add(
      Math.round(row.querySelector(".automation-history__main")!.getBoundingClientRect().x)
    );
    const prefix = row.querySelector<HTMLElement>("[data-testid^='automation-run-tag-prefix-']");
    if (!prefix) {
      problems.push(`${name}: no trigger`);
      continue;
    }
    // At the narrowest the trigger is left out whole, in the line's tooltip (#8076).
    if (prefix.closest<HTMLElement>(".automation-history__part")!.hidden) continue;
    const own = prefix.getBoundingClientRect();
    const line = row.querySelector(".automation-history__line")!.getBoundingClientRect();
    if (prefix.scrollWidth > prefix.clientWidth + 1 || own.width < 1)
      problems.push(`${name}: "${prefix.textContent}" is cut`);
    if (own.right > Math.min(box.right, line.right) + 1)
      problems.push(`${name}: "${prefix.textContent}" leaves the row`);
    const head = row.querySelector<HTMLElement>(".automation-history__tag-name .ui-truncate__head");
    if (head && head.scrollWidth > head.clientWidth + 1 && head.clientWidth < 6)
      problems.push(`${name}: the trigger's name is cut with no room for "…"`);
    const tag = row.querySelector(".automation-history__tag")!.getBoundingClientRect();
    if (tag.right > line.right + 1) problems.push(`${name}: the trigger is clipped by its line`);
  }
  if (starts.size > 1) problems.push(`the rows' text starts at ${[...starts].join(", ")}`);
  return problems;
}
/**
 * What each run's terminal reads on screen (#8118): `null` when its part gave
 * way, else "on", and of a cut name only the end it keeps after "…" (the cut
 * head reads the same for every name that shares its start).
 */
function shownTwinTargets(ids: string[]): (string | null)[] {
  return ids.map((rid) => {
    const target = document.querySelector<HTMLElement>(
      `[data-testid="automation-run-row-target-${rid}"]`
    );
    if (!target || target.closest<HTMLElement>(".automation-history__part")!.hidden) return null;
    const name = target.querySelector<HTMLElement>(".automation-history__terminal-name")!;
    const head = name.querySelector<HTMLElement>(".ui-truncate__head");
    const tail = name.querySelector<HTMLElement>(".ui-truncate__tail");
    const cut = head !== null && head.scrollWidth > head.clientWidth + 1;
    const fixed = target.querySelector(".automation-history__terminal-fixed")!.textContent;
    return cut ? `${fixed}…${tail?.textContent ?? ""}` : `${fixed}${name.textContent}`;
  });
}

/**
 * What is wrong with the history rows' two lines at this width (#8076): a row
 * that is not exactly two lines tall, a second line that wraps, or an outcome
 * word or time cut or pushed out of its line. Runs in the page.
 */
function historyTwoLineProblems(): string[] {
  const problems: string[] = [];
  const heights = new Set<number>();
  for (const row of Array.from(
    document.querySelectorAll<HTMLElement>(".automation-history__row")
  )) {
    const name = row.querySelector(".automation-history__name")?.textContent ?? "?";
    const main = row.querySelector<HTMLElement>(".automation-history__main")!;
    const nameLine = row.querySelector<HTMLElement>(".automation-history__name-line")!;
    const line = row.querySelector<HTMLElement>(".automation-history__line")!;
    const parts = line.querySelector<HTMLElement>(".automation-history__parts")!;
    const lineHeight = parseFloat(getComputedStyle(line).lineHeight) || 0;
    const partsBox = parts.getBoundingClientRect();
    if (lineHeight > 0 && partsBox.height > lineHeight * 1.5)
      problems.push(`${name}: line 2 wraps (${Math.round(partsBox.height)}px)`);
    const lines = nameLine.getBoundingClientRect().height + line.getBoundingClientRect().height;
    if (Math.abs(main.getBoundingClientRect().height - lines) > 1)
      problems.push(`${name}: more than two lines`);
    heights.add(Math.round(row.getBoundingClientRect().height));
    const box = line.getBoundingClientRect();
    // The outcome is never left out, nor clipped: only cut with its "…" when
    // it alone is too long. The time is whole, or left out (#8076). A twin
    // run's word gives way to the terminal that tells it apart, and its icon
    // then names it (#8118).
    const target = line.querySelector<HTMLElement>('[data-part="target"]');
    const icon = row.querySelector<HTMLElement>(".automation-history__outcome-icon");
    for (const part of ["time", "outcome"]) {
      const el = line.querySelector<HTMLElement>(`[data-part="${part}"]`);
      if (!el) continue;
      if (el.hidden) {
        const twin = target !== null && !target.hidden;
        const word = el.querySelector(".automation-history__outcome")?.textContent;
        if (part === "outcome" && !(twin && icon?.getAttribute("aria-label") === word))
          problems.push(`${name}: no outcome`);
        continue;
      }
      if (el.getBoundingClientRect().right > box.right + 1)
        problems.push(`${name}: its ${part} "${el.textContent}" is clipped`);
      if (el.dataset.fit !== "cut" && el.scrollWidth > el.clientWidth + 1)
        problems.push(`${name}: its ${part} "${el.textContent}" is cut`);
    }
  }
  if (heights.size > 1) problems.push(`rows of ${[...heights].join(", ")}px`);
  return problems;
}

/**
 * What is wrong with an opened run's details (#8076): a piece of a value
 * broken over two lines, or a cut with no tooltip. Runs in the page.
 */
function historyDetailProblems(): string[] {
  const problems: string[] = [];
  for (const dd of Array.from(
    document.querySelectorAll<HTMLElement>(".automation-history__facts dd")
  )) {
    const value = dd.querySelector<HTMLElement>(".automation-history__value");
    if (!value) continue;
    // A piece never breaks: it moves down whole, or is cut on its one line.
    for (const piece of Array.from(
      value.querySelectorAll<HTMLElement>(".automation-history__piece")
    )) {
      const lineHeight = parseFloat(getComputedStyle(piece).lineHeight) || 0;
      if (lineHeight > 0 && piece.getBoundingClientRect().height > lineHeight * 1.5)
        problems.push(`${dd.dataset.testid}: "${piece.textContent}" breaks`);
    }
    if (dd.getBoundingClientRect().right > dd.parentElement!.getBoundingClientRect().right + 1)
      problems.push(`${dd.dataset.testid}: leaves the details`);
    for (const cut of Array.from(value.querySelectorAll<HTMLElement>(".ui-truncate"))) {
      if (!cut.hasAttribute("data-full-text-tooltip"))
        problems.push(`${dd.dataset.testid}: a cut with no tooltip`);
    }
  }
  return problems;
}

/**
 * #6723: a selected row with a 20-character name (its "…", Edit and Run shown)
 * and a trigger line long enough to wrap beside its switch.
 */
const ROOMY = automation({
  id: "roomy",
  name: "Release check 6723ab",
  triggers: [
    {
      kind: "on-output-match",
      connectionIds: ["Work/Production database replica in the Frankfurt datacenter"],
      pattern: "Continue?",
    },
  ],
});

/** #6723: whether the `roomy` row's 20-character name is cut at rest. Runs in the page. */
function roomyRowProblems(): string[] {
  const name = document.querySelector<HTMLElement>('[data-testid="automation-name-roomy"]')!;
  const parts = [name, ...Array.from(name.querySelectorAll<HTMLElement>(".ui-truncate__head"))];
  return parts.some((el) => el.scrollWidth > el.clientWidth + 1)
    ? [`the name "${name.textContent}" is cut`]
    : [];
}

const SAVE = id("recording-save-dialog");

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: WINDOWS.flatMap((w) =>
          THEMES.map((theme) => `${name}--${w.width}x${w.height}--${theme}.png`)
        ),
      })),
      null,
      2
    )}\n`
  );
});

/**
 * #6413: names of at most 20 characters that are cut on a selected, running or
 * failed automation row. Runs in the page.
 */
function watchedNamesCut(): string[] {
  const rows = document.querySelectorAll<HTMLElement>(
    ".automation-item.ui-row--selected, .automation-item:has([data-testid^=automation-running-]), " +
      ".automation-item:has([data-testid^=automation-failed-])"
  );
  const cut: string[] = [];
  for (const row of Array.from(rows)) {
    const name = row.querySelector<HTMLElement>("[data-testid^=automation-name-]");
    const text = (name?.textContent ?? "").trim();
    if (!name || Array.from(text).length > 20) continue;
    const parts = [name, ...Array.from(name.querySelectorAll<HTMLElement>(".ui-truncate__head"))];
    if (parts.some((el) => el.scrollWidth > el.clientWidth + 1)) cut.push(`"${text}" is cut`);
  }
  return cut;
}

/**
 * #6413: automation names whose visible head is shorter than their first
 * word. Runs in the page.
 */
function namesShorterThanFirstWord(): string[] {
  const out: string[] = [];
  for (const head of Array.from(
    document.querySelectorAll<HTMLElement>(".automation-item .ui-truncate__head")
  )) {
    if (head.scrollWidth <= head.clientWidth + 1) continue;
    const text = head.textContent ?? "";
    const word = text.split(/\s/u)[0] ?? "";
    const range = document.createRange();
    range.setStart(head.firstChild!, 0);
    range.setEnd(head.firstChild!, word.length);
    const box = head.getBoundingClientRect();
    if (range.getBoundingClientRect().right > box.right + 0.5)
      out.push(`"${text}": shows less than "${word}"`);
  }
  return out;
}

for (const viewport of WINDOWS) {
  for (const theme of THEMES) {
    const where = `${viewport.width}x${viewport.height}--${theme}`;

    test.describe(`automations gallery ${where}`, () => {
      test.use({ viewport, timezoneId: "UTC", locale: "en-US" });

      /** Screenshot a state and audit `root`'s layout. */
      async function shot(page: Page, state: State, root: string): Promise<void> {
        await parkPointer(page);
        await settle(page);
        const path = join(DIR, `${state}--${where}.png`);
        await page.screenshot({ path });
        await test.info().attach(state, { path, contentType: "image/png" });
        const issues = await page.evaluate(auditLayout, { root, styledClasses: STYLED_CLASSES });
        expect.soft(issues, state).toEqual([]);
        // #6388: no gap after "…", no word cut in two.
        expect.soft(await page.evaluate(middleEllipsisProblems), state).toEqual([]);
        // #6413: the row the user watches (selected, running, failed) keeps a
        // name of up to 20 characters whole.
        expect.soft(await page.evaluate(watchedNamesCut), state).toEqual([]);
        // #8097, #8114: an automation or schedule row at rest is a Connections row:
        // one line, no controls.
        expect.soft(await page.evaluate(busyRestRows, undefined), state).toEqual([]);
        const box = (await page.locator(root).first().boundingBox())!;
        expect.soft(box.x, state).toBeGreaterThanOrEqual(0);
        expect.soft(box.x + box.width, state).toBeLessThanOrEqual(viewport.width);
      }

      test("sidebar", async ({ page }) => {
        await boot(page, theme);
        await expect(page.locator("[role=treeitem]")).toHaveCount(LIBRARY.length);
        // #8143: no row is selected before the user picks one.
        expect.soft(await page.evaluate(selectedRestRows, undefined)).toEqual([]);
        // #6492: the reason ends with a full stop; "Turn it on." is a link.
        // #8097: why it cannot run is the row's description and its mark's; the
        // way to the switch that blocks it is in its menu.
        await expect(page.locator(id("automation-item-full"))).toHaveAttribute(
          "aria-description",
          /Blocked · .* is off\./
        );
        // #9304: a blocked or failed row says why under it at rest, with the
        // step that fixes it, as services, agents and plugins do.
        await expect(page.locator(id("automation-reason-full"))).toContainText("is off.");
        await expect(page.locator(id("automation-reason-step-openSettings-full"))).toHaveText(
          "Open settings"
        );
        await expect(page.locator(id("automation-reason-failed"))).toContainText(
          "Last run failed."
        );
        await expect(page.locator(id("automation-reason-step-history-failed"))).toBeVisible();
        // #8200: the one held-back mark of every list, the amber "no" sign.
        await expect(page.locator(id("automation-blocked-full"))).toHaveAttribute(
          "aria-label",
          /^Blocked · /
        );
        await expect(page.locator(id("automation-blocked-full"))).toHaveClass(
          /tree-row-mark--warning/
        );
        await shot(page, "sidebar--filled", SIDEBAR);
        await page.locator(id("automation-reason-full")).scrollIntoViewIfNeeded();
        await shot(page, "sidebar--blocked-reason", SIDEBAR);
        await page.locator(id("automation-reason-failed")).scrollIntoViewIfNeeded();
        await shot(page, "sidebar--failed-reason", SIDEBAR);
        await openRowMenu(page, "full");
        await expect(page.locator(id("automation-menu-turn-on-full"))).toBeVisible();
        await page.keyboard.press("Escape");
        // The triggers' switch is in the row's menu (#8097).
        for (const automationId of ["full", "off-hotkey"]) {
          await openRowMenu(page, automationId);
          await page.locator(id(`automation-menu-triggers-${automationId}`)).click();
          await expect(page.locator(id(`automation-item-${automationId}`))).toHaveAttribute(
            "data-triggers",
            "off"
          );
        }
        await expect(page.locator(id("automation-item-off-hotkey"))).toHaveAttribute(
          "aria-description",
          /Triggers off · Hotkey Ctrl\+Alt\+P/
        );
        // #8110: off reads at rest, in a word, as the row's one mark.
        await expect(page.locator(id("automation-triggers-off-off-hotkey"))).toHaveText("Off");
        await expect(page.locator(id("automation-triggers-off-full"))).toHaveCount(0);
        await page.locator(id("automation-item-off-hotkey")).scrollIntoViewIfNeeded();
        await shot(page, "sidebar--switched-off", SIDEBAR);
        await page.locator(id("automation-search")).fill("kubernetes");
        await page.locator(id("automation-no-results")).waitFor();
        await shot(page, "sidebar--search-empty", SIDEBAR);
      });

      test("sidebar, just saved (#5687, #6700, #7954)", async ({ page }) => {
        await boot(page, theme);
        await edit(page, "keys");
        await page.locator(id("automation-editor-description")).fill("Pull, build, restart");
        await page.locator(id("automation-editor-save")).click();
        await page.locator(id("automation-editor-dialog")).waitFor({ state: "detached" });
        // Another row selected, so the mark is seen apart from the selection.
        await page.locator(id("automation-name-full")).click();
        // The mark is on the row's wrapper, as on a connection row (#8097).
        const row = page.locator(id("automation-row-keys"));
        await expect(row).toHaveAttribute("data-just-saved", "true");
        // The one shared mark (#7954): a wash over the row, and no leading bar,
        // so it never looks like the selected row beside it.
        const look = await row.evaluate((el) => {
          const style = getComputedStyle(el);
          return { wash: style.backgroundImage, bar: style.boxShadow };
        });
        expect(look.wash).toContain("gradient");
        expect(look.bar).toBe("none");
        const selected = page.locator(id("automation-row-full"));
        await expect(selected).not.toHaveAttribute("data-just-saved", "true");
        expect(await selected.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
        await shot(page, "sidebar--just-saved", SIDEBAR);
      });

      test("sidebar, selected", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("automation-name-keys")).click();
        // Selected, the row shows its actions, as a selected connection does.
        await expect(page.locator(id("automation-start-keys"))).toHaveCSS("opacity", "1");
        await expect(page.locator(id("automation-more-keys"))).toHaveCSS("opacity", "1");
        await shot(page, "sidebar--selected", SIDEBAR);
      });

      test("sidebar, a folder's … menu (#8022)", async ({ page }) => {
        await boot(page, theme, {
          automationData: {
            automations: LIBRARY.map((a) =>
              (a as { id?: string }).id === "keys" ? { ...a, folderId: "af-deploy" } : a
            ),
            runs: RUNS,
            schedules: SCHEDULES,
            folders: [{ id: "af-deploy", name: "Deploy", parentId: null, isExpanded: false }],
          },
        });
        const row = page.locator(id("folder-toggle-af-deploy"));
        const more = page.locator(id("folder-more-af-deploy"));
        // At rest the tree's "…" is hidden; focus on the row reveals it, as on
        // a connection folder (the shared row reveal).
        await expect(more).toHaveCSS("opacity", "0");
        await row.focus();
        await expect(more).toHaveCSS("opacity", "1");
        // It stays out of the Tab order: Shift+F10 is the row's keyboard path.
        await expect(more).toHaveAttribute("tabindex", "-1");
        const name = (await row.boundingBox())!;
        const button = (await more.boundingBox())!;
        expect
          .soft(button.x + button.width, "… at the row's end")
          .toBeLessThanOrEqual(name.x + name.width + 1);
        await shot(page, "sidebar--folder-more", SIDEBAR);
        await more.click();
        const menu = page.locator("[role=menu]");
        // First, a new automation inside the folder, as a connection folder's (#9823).
        await expect(menu.locator(id("context-folder-new-automation"))).toBeVisible();
        await expect(menu.locator(id("context-folder-rename"))).toBeVisible();
        await expect(menu.locator(id("context-folder-delete"))).toBeVisible();
        await shot(page, "sidebar--folder-menu", SIDEBAR);
      });

      test("sidebar, selected: the name and the trigger keep their room (#6723)", async ({
        page,
      }) => {
        await boot(page, theme, {
          automationData: {
            automations: [ROOMY, ...LIBRARY.filter((a) => (a as { id?: string }).id !== "keys")],
            runs: RUNS,
            schedules: SCHEDULES,
          },
        });
        const name = page.locator(id("automation-name-roomy"));
        const away = () => parkPointer(page);
        await away();
        expect.soft(await page.evaluate(roomyRowProblems), "at rest").toEqual([]);
        // Selected (and so focused): Run and "…" show on the row's end.
        await name.click();
        await expect(page.locator(id("automation-more-roomy"))).toHaveCSS("opacity", "1");
        await away();
        await shot(page, "sidebar--selected-room", SIDEBAR);
        // Its trigger is the row's tooltip, whole (#8097): the styled one, so
        // its lines are the row's accessible description (#8147).
        await expect(page.locator(id("automation-item-roomy"))).toHaveAttribute(
          "aria-description",
          /Triggers on · .*Frankfurt datacenter/
        );
        await page.locator(id("automation-item-roomy")).dblclick();
        await expect(page.locator(EDITOR)).toBeVisible();
      });

      test("sidebar, empty", async ({ page }) => {
        await boot(page, theme, {
          automationData: {
            automations: [],
            runs: [],
            schedules: { paused: false, schedules: [] },
          },
        });
        await page.locator(id("automation-empty")).waitFor();
        await shot(page, "sidebar--empty", SIDEBAR);
      });

      test("running", async ({ page }) => {
        await bootWithTerminals(page, theme, 1);
        // A playback that is under way, as the store shows it.
        await page.evaluate(() => {
          const store = window.__visual.store as unknown as {
            getState(): { recording: unknown; rootPanel: unknown };
            setState(partial: unknown): void;
          };
          const tab = document.querySelector("[data-testid^='tab-close-']")!;
          const tabId = tab.getAttribute("data-testid")!.replace("tab-close-", "");
          store.setState({
            macroPlayback: {
              macroId: "keys",
              macroName: "Deploy staging",
              tabId,
              total: 12,
              played: 5,
            },
          });
        });
        await page.locator(id("terminal-view-active-playback")).waitFor();
        // Only the terminal shows it: the sidebar is on something else.
        await page.locator(id("activity-bar-connections")).click();
        await shot(page, "run--running", id("terminal-view-toolbar-actions"));
      });

      test("running step by step: the same Stop (#8581)", async ({ page }) => {
        await bootWithTerminals(page, theme, 1, { automationData: running });
        await rowAction(page, "automation-start-health", "health");
        const chip = page.locator(id("terminal-view-active-playback"));
        await expect(chip).toHaveText("Stop “Health check” (step 2 of 3)");
        // The progress toast offers Stop and Hide; a loading toast has no close.
        const region = page.locator(id("toast-region"));
        await expect(region.locator(id("automation-progress-stop"))).toBeVisible();
        await expect(region.locator(id("automation-progress-hide"))).toBeVisible();
        await page.locator(id("activity-bar-connections")).click();
        await shot(page, "run--running-steps", id("terminal-view-toolbar-actions"));
        // The chip stops it, as the row would, and says how far it got.
        await chip.click();
        await expect(chip).toHaveCount(0);
        await expect(region).toContainText("stopped");
      });

      test("running elsewhere, two at once", async ({ page }) => {
        await bootWithTerminals(page, theme, 3, { automationData: running });
        await runOn(page, "health");
        await page.locator(id("run-targets-run")).click();
        await page.locator("[role=tab]").first().click();
        await expect(page.locator(id("automation-running-health"))).toBeVisible();
        await shot(page, "sidebar--running", SIDEBAR);
        // The status bar says it too, and its menu shows or stops the run (#9552).
        const barChip = page.locator(id("automation-run-status"));
        await expect(barChip).toHaveText("1 automation running · step 2 of 3");
        await barChip.click();
        await expect(page.locator(id("automation-run-status-menu"))).toBeVisible();
        await shot(page, "status-bar--running", id("automation-run-status-menu"));
        await page.keyboard.press("Escape");
        await expect(page.locator(id("automation-run-status-menu"))).toHaveCount(0);
        await runOn(page, "typing");
        await page.locator(id("run-targets-target-pick")).click();
        await page
          .locator(`${id("run-targets-terminal-list")} [role=checkbox]`)
          .nth(1)
          .click();
        await page.locator(id("run-targets-run")).click();
        await page.locator(id("run-targets-run")).click();
        await expect(page.locator(id("automation-running-typing"))).toHaveAttribute(
          "aria-label",
          "Running 2"
        );
        // Its terminals are in its menu, each to show or stop (#8097).
        await openRowMenu(page, "typing");
        await expect(
          page.locator("[role=menu] [data-testid^=automation-target-show-]")
        ).toHaveCount(2);
        await expect(
          page.locator("[role=menu] [data-testid^=automation-target-stop-]")
        ).toHaveCount(2);
        await shot(page, "sidebar--two-runs", SIDEBAR);
      });

      test("sidebar, narrowest", async ({ page }) => {
        // #6413: at the minimum width a cut name still shows its first word,
        // and a failed row says "Failed" in words on the line under it.
        await boot(page, theme);
        const handle = page.locator(id("sidebar-resize-handle"));
        const min = Number(await handle.getAttribute("aria-valuemin"));
        await page.evaluate((w) => {
          const state = window.__visual.store.getState() as unknown as {
            setSidebarWidth(width: number): void;
          };
          state.setSidebarWidth(w);
        }, min);
        // #8097: one mark each, its words in its name and tooltip.
        await expect(page.locator(id("automation-failed-failed"))).toHaveAttribute(
          "aria-label",
          "Failed"
        );
        // #8206: a failed run draws the failure mark, not the warning triangle.
        await expect(
          page.locator(`${id("automation-failed-failed")} svg[data-icon=failure]`)
        ).toHaveCount(1);
        await expect(page.locator(id("automation-blocked-full"))).toHaveAttribute(
          "aria-label",
          /^Blocked · /
        );
        await expect(page.locator(id("automation-item-full"))).toHaveAttribute(
          "aria-description",
          /Triggers are on but cannot start it/
        );
        await expect(page.locator(id("automation-item-off-trigger"))).toHaveAttribute(
          "aria-description",
          /Triggers off · Connecting to Build Box/
        );
        await shot(page, "sidebar--narrow", SIDEBAR);
        expect(await page.evaluate(namesShorterThanFirstWord)).toEqual([]);
        // The closed History's newest run, whole however narrow (#6431), and the
        // earlier failure it would hide, on a line of its own without a leading "·" (#6448).
        const last = page.locator(id("automation-history-last"));
        await expect(last).toHaveAttribute("aria-label", "Last: Completed · 12:01 · 1 new failure");
        await expect(page.locator(id("automation-history-last-failed"))).toHaveText(
          "1 new failure"
        );
        expect(await last.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      });

      test("waiting, and quit", async ({ page }) => {
        await bootWithTerminals(page, theme, 2, { automationData: running });
        await rowAction(page, "automation-start-password", "password");
        await page.locator("[role=tab]").first().click();
        await rowAction(page, "automation-start-typing", "typing");
        await expect(page.locator(id("automation-running-password"))).toHaveAttribute(
          "aria-label",
          "Waiting for you"
        );
        await expect(page.locator(id("automation-item-typing"))).toHaveAttribute(
          "aria-description",
          /50 % typed/
        );
        await shot(page, "sidebar--waiting", SIDEBAR);
        await requestQuit(page);
        await shot(page, "run--quit", QUIT);
      });

      test("editing while it runs", async ({ page }) => {
        await bootWithTerminals(page, theme, 1, { automationData: running });
        await rowAction(page, "automation-start-health", "health");
        await expect(page.locator(id("automation-running-health"))).toBeVisible();
        await edit(page, "health");
        await shot(page, "editor--while-running", EDITOR);
      });

      test("running without a terminal", async ({ page }) => {
        await boot(page, theme);
        await rowAction(page, "automation-start-keys", "keys");
        await page.locator(id("run-targets-dialog")).waitFor();
        await shot(page, "run--no-terminal", id("run-targets-dialog"));
      });

      test("deleting one that is used", async ({ page }) => {
        await boot(page, theme, {
          automationData: {
            automations: [
              ...LIBRARY,
              automation({
                id: "caller",
                name: "Release everything",
                steps: [{ kind: "run-automation", automationId: "off-trigger" }],
              }),
            ],
            runs: RUNS,
            schedules: SCHEDULES,
          },
        });
        await page.locator(id("automation-item-off-trigger")).click({ button: "right" });
        await page.locator(id("automation-menu-delete-off-trigger")).click();
        await page.locator(id("confirm-delete-dialog")).waitFor();
        await shot(page, "sidebar--delete-used", id("confirm-delete-dialog"));
      });

      test("long lists", async ({ page }) => {
        const many = Array.from({ length: 30 }, (_, i) =>
          automation({
            id: `long-${i}`,
            name: `Restart every service of the Frankfurt web tier, part ${i + 1}`,
            description: "Drains the load balancer, restarts and waits for the health check",
            triggers: [
              { kind: "hotkey", binding: "Ctrl+Alt+Shift+F9" },
              {
                kind: "on-connect",
                connectionIds: [BUILD_BOX, "Scratch", "Work/Production database replica"],
              },
            ],
          })
        );
        await boot(page, theme, {
          automationData: {
            automations: many,
            runs: [],
            schedules: { paused: false, schedules: [] },
          },
        });
        await shot(page, "sidebar--long", SIDEBAR);
      });

      test("replacing and stopping a run", async ({ page }) => {
        await bootWithTerminals(page, theme, 1, { automationData: running });
        await rowAction(page, "automation-start-health", "health");
        await expect(page.locator(id("automation-running-health"))).toBeVisible();
        await rowAction(page, "automation-start-verify", "verify");
        await page.locator(id("run-replace-dialog")).waitFor();
        await shot(page, "run--replace", id("run-replace-dialog"));
        await page.locator(id("run-replace-cancel")).click();
        await rowAction(page, "automation-stop-health", "health");
        await expect(page.locator(id("toast-region"))).toContainText("stopped");
        // History leads somewhere: the link under the message, not a decline (#9123).
        await expect(
          page.locator(`.th-toast__link${id("automation-failed-history")}`)
        ).toBeVisible();
        await shot(page, "run--stopped", SIDEBAR);
        // The link opens History at that run: opened, scrolled to and focused (#9162).
        await page.locator(`.th-toast__link${id("automation-failed-history")}`).click();
        const opened = page.locator(
          '[data-testid^="automation-run-toggle-"][aria-expanded="true"]'
        );
        await expect(opened).toHaveCount(1);
        await expect(opened).toBeFocused();
        await expect(opened).toBeInViewport();
        await shot(page, "run--stopped-history", SIDEBAR);
      });

      test("runs side by side, and what stopped one (#6042)", async ({ page }) => {
        await bootWithTerminals(page, theme, 2, { automationData: running });
        const tabs = page.locator("[data-testid^='tab-close-']");
        const first = (await tabs.first().getAttribute("data-testid"))!.replace("tab-close-", "");
        // In the second terminal, then in the first: no question, both run.
        await rowAction(page, "automation-start-health", "health");
        await expect(page.locator(id("automation-running-health"))).toBeVisible();
        await page.locator(id(`tab-${first}`)).click();
        // Its Run is a Stop while it runs: started as the palette would start it.
        const startHealth = () =>
          page.evaluate(() => {
            const state = window.__visual.store.getState() as unknown as {
              runAutomation(id: string): Promise<void>;
            };
            void state.runAutomation("health");
          });
        await startHealth();
        await expect(page.locator("[data-testid^='tab-automation-badge-']")).toHaveCount(2);
        await expect(page.locator(id("run-replace-dialog"))).toHaveCount(0);
        await shot(page, "run--side-by-side", SIDEBAR);
        // Again in the first: that one is asked about, and stopped.
        await startHealth();
        await page.locator(id("run-replace-dialog")).waitFor();
        await page.locator(id("run-replace-confirm")).click();
        await page.locator(id("automation-history-toggle")).click();
        const stopped = page.locator("[data-testid^='automation-run-toggle-']").first();
        await stopped.click();
        const why = page.locator("[data-testid^='automation-run-error-']").first();
        await expect(why).toHaveText("“Health check” was started in this terminal");
        await shot(page, "run--stopped-by", SIDEBAR);
      });

      test("a wait that ended", async ({ page }) => {
        const ended = run({
          id: "w1",
          automationId: "password",
          automationName: "Restart the web server",
          status: "failed",
          stepsCompleted: 1,
          total: 3,
          failedStepIndex: 1,
          startedAt: "2026-10-01T11:54:58Z",
          error: "nobody pressed Continue within 5 minutes; nothing more was typed",
          // What the runner records for this end (#7158): the history's
          // "What to do" line comes from the failure kind, not the text.
          failure: { kind: "waitTimedOut", minutes: 5 },
        });
        await boot(page, theme, { automationData: { ...running, runs: [ended] } });
        await openRowMenu(page, "password");
        await page.locator(id("automation-menu-history-password")).click();
        await page.locator(id("automation-run-toggle-w1")).click();
        await page.locator(id("automation-run-next-w1")).waitFor();
        await shot(page, "run--wait-ended", SIDEBAR);
      });

      test.describe("a failed program", () => {
        // These shots show the failure toast of a refused or failed program (#10070).
        test.use({ failureToastInShots: true });

        test("running a program", async ({ page }) => {
          await bootWithTerminals(page, theme, 1, {
            automationData: running,
            localProcessAsk: true,
          });
          await rowAction(page, "automation-start-program", "program");
          await page.locator("[role=dialog]").waitFor();
          await shot(page, "run--program", "[role=dialog]");
          await page.locator(id("local-process-auth-cancel")).click();
          const region = page.locator(id("toast-region"));
          await expect(region).toContainText("failed at step 1 (Run local process: notify-send)");
          // The arguments are behind Details, not in the title (#8082).
          await expect(region.locator(".th-toast__details")).toContainText("termihub-app-config");
          await shot(page, "run--program-refused", SIDEBAR);
        });

        test("a program's output (#8584)", async ({ page }) => {
          await bootWithTerminals(page, theme, 1, {
            automationData: building,
            localProgramsOn: true,
            answers: { check_local_process: { status: "allowed", path: "/usr/bin/make" } },
          });
          await holdProgram(page);
          await rowAction(page, "automation-start-prog", "prog");
          const panel = page.locator(id("workflow-run-output"));
          const status = page.locator(id("workflow-run-output-status"));
          const region = page.locator(id("toast-region"));
          await printFromProgram(page, buildLog(30));
          await expect(status).toHaveAttribute("data-status", "running");
          // Whose output it is: the automation and its step.
          await expect(page.locator(id("workflow-run-output-title"))).toHaveText(
            "Build the release · step 1"
          );
          // The running toast offers the output.
          await expect(region.locator(id("automation-show-output"))).toBeVisible();
          // The list keeps about eight rows beside the panel at the minimum window.
          const listRows = await page.evaluate(() => {
            const list = document.querySelector<HTMLElement>("[data-testid='automation-list']");
            const row = document.querySelector<HTMLElement>("[data-testid^='automation-item-']");
            return list && row ? list.clientHeight / row.getBoundingClientRect().height : 0;
          });
          expect.soft(listRows, "rows the list keeps").toBeGreaterThanOrEqual(7.5);
          await shot(page, "run--program-output", SIDEBAR);
          await endProgram(page, 2);
          await expect(region).toContainText("failed at step 1");
          // The panel ends with the run: Failed and its exit code, no spinner or Stop.
          await expect(status).toHaveAttribute("data-status", "failed");
          await expect(status).toContainText("Failed");
          await expect(panel.locator(id("workflow-run-output-outcome"))).toHaveText("Exit code 2");
          await expect(panel.locator(".motion-essential-spinner")).toHaveCount(0);
          await expect(page.locator(id("workflow-run-output-stop"))).toHaveCount(0);
          await shot(page, "run--program-output-failed", SIDEBAR);
          // From another view, the failure toast's "Show output" brings it back.
          await page.evaluate(() =>
            (window.__visual.store.getState() as unknown as GalleryState).setSidebarView(
              "connections"
            )
          );
          await expect(panel).toHaveCount(0);
          await region.locator(id("automation-show-output")).click();
          await expect(panel).toBeFocused();
          // The History keeps the last lines after the run, and offers the panel.
          await page.locator(id("automation-history-toggle")).click();
          await page.locator("[data-testid^='automation-run-toggle-']").first().click();
          const output = page.locator("[data-testid^='automation-run-output-']").first();
          await expect(output).toContainText("Compiling crate-30 v0.30.0");
          await expect(output).not.toContainText("crate-10 ");
          await expect(page.locator("[data-testid^='automation-run-show-output-']")).toBeVisible();
          // Dismissed, the panel takes its output and the entry its "Show output"; the
          // last lines stay in the History.
          await page.locator(id("workflow-run-output-dismiss")).click();
          await expect(page.locator("[data-testid^='automation-run-show-output-']")).toHaveCount(0);
          await page.locator(".th-toast [data-close-button]").first().click();
          await output.scrollIntoViewIfNeeded();
          await expect(output).toBeInViewport();
          await shot(page, "run--program-output-history", SIDEBAR);
        });
      });

      test("editor", async ({ page }) => {
        await boot(page, theme);
        // New ▾ asks for no kind: one entry, then Folder (#8297).
        await page.locator(id("automation-new-btn")).click();
        const newMenu = page.locator("[role=menu]");
        await expect(newMenu.locator("[role=menuitem]")).toHaveText(["Automation…", "Folder"]);
        const menuBox = (await newMenu.boundingBox())!;
        expect.soft(menuBox.x + menuBox.width).toBeLessThanOrEqual(viewport.width);
        expect.soft(menuBox.y + menuBox.height).toBeLessThanOrEqual(viewport.height);
        await shot(page, "sidebar--new-menu", SIDEBAR);
        await page.keyboard.press("Escape");
        await expect(newMenu).toHaveCount(0);
        await newAutomation(page, "keys");
        await shot(page, "editor--new-keys", EDITOR);
        // The added Type keys step is a change: Cancel asks first.
        await page.locator(id("automation-editor-cancel")).click();
        await page.locator(id("unsaved-changes-just-close")).click();
        await expect(page.locator(EDITOR)).toHaveCount(0);
        await newAutomation(page, "steps");
        await shot(page, "editor--new-steps", EDITOR);
        await page.locator(id("automation-editor-add-step")).click();
        await page.locator(id("automation-editor-add-step-loop")).waitFor();
        // A short dialog must not cut the menu off (it clips what it holds).
        const dialog = (await page.locator(EDITOR).boundingBox())!;
        await expect
          .poll(
            async () =>
              (await page.locator(id("automation-editor-add-step-type-keys")).boundingBox())!.y
          )
          .toBeGreaterThanOrEqual(dialog.y);
        // Nor cover the footer: it ends above the still-needed line (#8098).
        const menu = (await page.locator("[role=menu]").boundingBox())!;
        const stillNeeded = (await page
          .locator(id("automation-editor-still-needed"))
          .boundingBox())!;
        expect(menu.y + menu.height).toBeLessThanOrEqual(stillNeeded.y);
        await shot(page, "editor--add-step", EDITOR);
        await page.locator(id("automation-editor-add-step-send-command")).click();
        // The closing menu may still hold the first click.
        await expect(async () => {
          await page.locator(id("automation-editor-save")).click({ force: true });
          await expect(page.getByText("Name is required.")).toBeVisible({ timeout: 1000 });
        }).toPass();
        await shot(page, "editor--invalid", EDITOR);
      });

      test("editor, stored", async ({ page }) => {
        await boot(page, theme);
        await edit(page, "full");
        await shot(page, "editor--full", EDITOR);
        await page.locator(id("automation-editor-when-toggle")).click();
        await page.locator(id("automation-editor-triggers")).scrollIntoViewIfNeeded();
        await shot(page, "editor--triggers", EDITOR);
        await page.locator(id("automation-editor-cancel")).click();
        await edit(page, "unknown");
        await page.locator(id("automation-editor-step-toggle-1")).click();
        await page.locator(id("automation-editor-step-blocked-1")).waitFor();
        await shot(page, "editor--unknown-step", EDITOR);
      });

      test("editor, a local process step with the switch off", async ({ page }) => {
        await boot(page, theme, { experimentalOff: true });
        await edit(page, "full");
        // #9092: the footer names the switch that is off, and opens it.
        await expect(page.locator(id("automation-editor-footer-note"))).toContainText(
          "Allow experimental features"
        );
        await expect(page.locator(id("automation-editor-footer-open-settings"))).toBeVisible();
        await shot(page, "editor--blocked-collapsed", EDITOR);
        await page.locator(id("automation-editor-step-toggle-4")).click();
        await page.locator(id("automation-editor-step-4")).scrollIntoViewIfNeeded();
        await shot(page, "editor--local-process-off", EDITOR);
        await page.locator(id("automation-editor-step-open-settings-4")).click();
        await page.locator(id("automation-editor-aside")).waitFor();
        await page.locator(id("settings-experimental-features")).waitFor();
        await shot(page, "editor--settings-aside", id("automation-editor-aside"));
        await page.locator(id("automation-editor-aside-return")).click();
        await page.locator(EDITOR).waitFor();
      });

      const bodies = { automations: BODIES, runs: RUNS, schedules: SCHEDULES };

      test("editor, step bodies", async ({ page }) => {
        await boot(page, theme, { automationData: bodies });
        await edit(page, "bodies");
        const open = async (step: number, state: State) => {
          const toggle = page.locator(id(`automation-editor-step-toggle-${step}`));
          await toggle.click();
          await page.locator(id(`automation-editor-step-${step}`)).scrollIntoViewIfNeeded();
          await shot(page, state, EDITOR);
          await toggle.click();
        };
        await open(0, "editor--wait-step");
        await open(1, "editor--condition-step");
        await open(2, "editor--loop-step");
        await open(3, "editor--wait-for-user-step");
        await page.locator(id("automation-editor-step-more-1")).click();
        await page.locator(id("automation-editor-step-add-below-1")).click();
        await page.locator(id("automation-editor-step-add-below-1-wait")).waitFor();
        await expect
          .poll(async () => {
            const menus = page.locator("[role=menu]");
            const box = await menus.last().boundingBox();
            return box !== null && box.y >= 0 && box.y + box.height <= viewport.height;
          })
          .toBe(true);
        await shot(page, "editor--step-menu", EDITOR);
        await page.keyboard.press("Escape");
        await page.locator("[role=menu]").first().waitFor({ state: "hidden" });
        await expect(page.locator(id("automation-editor-step-more-1"))).toBeFocused();
        await page.locator(id("automation-editor-insert-step-2")).focus();
        await shot(page, "editor--insert-step", EDITOR);
      });

      test("editor, triggers", async ({ page }) => {
        await boot(page, theme, { automationData: bodies });
        await edit(page, "bodies");
        await page.locator(id("automation-editor-when-toggle")).click();
        await page.locator(id("automation-editor-trigger-1")).scrollIntoViewIfNeeded();
        await shot(page, "editor--on-connect", EDITOR);
        await page.locator(id("automation-editor-add-trigger")).click();
        await page.locator(id("automation-editor-add-schedule")).waitFor();
        await expect
          .poll(async () => {
            const box = await page.locator("[role=menu]").boundingBox();
            return box !== null && box.y >= 0 && box.y + box.height <= viewport.height;
          })
          .toBe(true);
        await shot(page, "editor--add-trigger", EDITOR);
        await page.keyboard.press("Escape");
        const hotkey = page.locator(id("automation-trigger-binding-0"));
        await hotkey.scrollIntoViewIfNeeded();
        await hotkey.press("Control+Shift+P");
        await expect(page.locator(id("automation-editor-trigger-0"))).toContainText(
          "is already used by"
        );
        await shot(page, "editor--hotkey", EDITOR);
        await hotkey.press("Control+Alt+R");
        await expect(page.locator(id("automation-editor-trigger-0"))).toContainText("“Release”");
        await shot(page, "editor--hotkey-other", EDITOR);
      });

      test("editor, a trigger that cannot start it", async ({ page }) => {
        await boot(page, theme, {
          automationData: {
            ...bodies,
            automations: BODIES.map((a) =>
              (a as { id?: string }).id === "bodies"
                ? {
                    ...a,
                    triggers: [
                      { kind: "hotkey", binding: "Ctrl+Alt+W" },
                      { kind: "on-output-match", connectionIds: [BUILD_BOX], pattern: "ready" },
                    ],
                  }
                : a
            ),
          },
        });
        await page.locator(id("automation-item-bodies")).scrollIntoViewIfNeeded();
        await shot(page, "sidebar--dead-trigger", SIDEBAR);
        await edit(page, "bodies");
        await page.locator(id("automation-editor-when-toggle")).click();
        await page.locator(id("automation-editor-trigger-blocked-1")).scrollIntoViewIfNeeded();
        await shot(page, "editor--dead-trigger", EDITOR);
      });

      test("editor, keys", async ({ page }) => {
        await boot(page, theme);
        await edit(page, "keys");
        await page.locator(id("automation-editor-step-toggle-0")).click();
        await page.locator(id("automation-editor-keys-more-0")).click();
        await shot(page, "editor--more-keys", EDITOR);
      });

      test("recording", async ({ page }) => {
        await bootWithTerminals(page, theme, 1);
        await record(page, [["sudo -v\r", "$ "]]);
        await shot(page, "recording--chip", id("terminal-view-active-recording"));
        await record(page, [["h", "[sudo] password for arne: "]]);
        await page.locator(id("recording-bar-prompt")).waitFor();
        await shot(page, "recording--password-prompt", id("recording-bar-prompt"));
        await record(page, [["\r", "[sudo] password for arne: "]]);
        await page.locator(id("terminal-view-active-recording")).click();
        await page.locator(id("recording-save-secrets")).waitFor();
        await shot(page, "recording--save-password", SAVE);
        await page.keyboard.press("Escape");
        await page.locator(id("recording-bar-unsaved")).waitFor();
        await shot(page, "recording--unsaved", id("recording-bar-unsaved"));
        await page.locator(id("recording-bar-discard")).click();
        // "Enter code: " says no secret word: the PTY's echo flag tells it (#6014).
        await record(page, [["7", "Enter code: "]], true);
        await page.locator(id("recording-bar-prompt")).waitFor();
        await shot(page, "recording--echo-off", id("recording-bar-prompt"));
        await page.locator(id("terminal-view-active-recording")).click();
        await page.locator(id("recording-save-discard")).click();
        await record(page, [["git pull", "$ "]]);
        await page.locator(id("terminal-view-active-recording")).click();
        await page.locator(id("recording-save-no-enter")).waitFor();
        await shot(page, "recording--save-no-enter", SAVE);
        await page.locator(id("recording-save-discard")).click();
        await record(page, [["git pull", "$ "]]);
        await record(page, [["\r", "$ "]]);
        await page.locator(id("terminal-view-active-recording")).click();
        await page.locator(SAVE).waitFor();
        await shot(page, "recording--save", SAVE);
        await page.keyboard.press("Escape");
        await requestQuit(page);
        await shot(page, "recording--quit", QUIT);
      });

      test("recording into the editor", async ({ page }) => {
        await bootWithTerminals(page, theme, 1);
        await edit(page, "full");
        await page.locator(id("automation-editor-record")).click();
        await page.locator(id("recording-bar-editor")).waitFor();
        await record(page, [["systemctl restart web\r", "$ "]]);
        await shot(page, "recording--record-steps", id("recording-bar-editor"));
      });

      test("run", async ({ page }) => {
        await bootWithTerminals(page, theme, 2);
        await runOn(page, "keys");
        await shot(page, "run--target-picker", id("run-targets-dialog"));
        await page.locator(id("run-targets-target-all")).click();
        await page.locator(id("run-targets-run")).click();
        await page.locator(id("run-targets-confirm-step")).waitFor();
        await shot(page, "run--confirmation", id("run-targets-dialog"));
      });

      test("run, a terminal not connected", async ({ page }) => {
        // #9950: a greyed terminal says why in words after its name, the dot kept.
        await bootWithTerminals(page, theme, 2);
        const tabs = await page
          .locator("[data-testid^='tab-close-']")
          .evaluateAll((els) =>
            els.map((el) => el.getAttribute("data-testid")!.slice("tab-close-".length))
          );
        await page.evaluate(
          (tab) =>
            window.__visual.setSessions({
              [tab]: {
                status: "disconnected",
                reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
                endReason: "unexpected",
                endCause: "remote_closed",
                exit: { reason: "dropped", code: null },
              },
            }),
          tabs[1]
        );
        await runOn(page, "keys");
        await page.locator(id("run-targets-target-pick")).click();
        const reason = page.locator(id(`run-targets-terminal-${tabs[1]}-reason`));
        await expect(reason).toHaveText("Not connected");
        await expect(page.locator(id(`run-targets-terminal-${tabs[1]}`))).toBeDisabled();
        await expect(page.locator(id(`run-targets-terminal-${tabs[0]}-reason`))).toHaveCount(0);
        // A live terminal is listed but none is ticked: ask to tick one (#9970).
        await expect(page.locator(id("run-targets-hint"))).toHaveText(
          "Tick the terminals to run it on."
        );
        await expect(page.locator(id("run-targets-run"))).toHaveAttribute("aria-disabled", "true");
        await shot(page, "run--pick-not-connected", id("run-targets-dialog"));
      });

      test("run, a password", async ({ page }) => {
        await bootWithTerminals(page, theme, 2, { automationData: bodies });
        await rowAction(page, "automation-start-password", "password");
        const bar = page.locator(id("automation-waits"));
        await bar.waitFor();
        await shot(page, "run--password-wait", id("automation-waits"));
        // The prompt arrives and Continue is pressed in one go: it counts before it shows.
        await page.evaluate(async (session) => {
          const prompt = btoa("[sudo] password for arne: ");
          await window.__visual.emit("terminal-output", { session_id: session, data: prompt });
          document
            .querySelector<HTMLElement>("[data-testid^='automation-wait-continue-']")!
            .click();
        }, `${VISUAL_SESSION_ID}-2`);
        await expect(bar).toContainText("still asks for a password");
        await shot(page, "run--password-still-asked", id("automation-waits"));
        await page.locator("[role=tab]").first().click();
        await bar.locator("[data-testid^='automation-wait-show-']").waitFor();
        await expect(bar.locator("[data-testid^='automation-wait-continue-']")).toHaveCount(0);
        await shot(page, "run--password-wait-elsewhere", id("automation-waits"));
        await bar.locator("[data-testid^='automation-wait-show-']").click();
        await expect(bar).toContainText("still asks for a password");
        await print(page, 2, "\r\n$ ");
        await expect(bar).not.toContainText("still asks");
        await shot(page, "run--password-typed", id("automation-waits"));
        await bar.locator("[data-testid^='automation-wait-stop-']").click();
        await bar.waitFor({ state: "hidden" });
      });

      test("run, values", async ({ page }) => {
        await bootWithTerminals(page, theme, 1, { automationData: bodies });
        await rowAction(page, "automation-start-bodies", "bodies");
        await page.locator("[role=dialog]").waitFor();
        await shot(page, "run--values", "[role=dialog]");
      });

      test.describe("a failed run", () => {
        // These shots show the failure toast of a failed run (#10070).
        test.use({ failureToastInShots: true });

        test("run, failed", async ({ page }) => {
          await bootWithTerminals(page, theme, 1, { automationData: running });
          await rowAction(page, "automation-start-verify", "verify");
          const region = page.locator(id("toast-region"));
          await expect(region).toContainText("failed at step 2");
          // Product words in the editor's units, and the next step (#7158).
          await expect(region).toContainText("Waited 0.3 s for “deployed”, but it never appeared.");
          await expect(region).not.toContainText("wait-for-output");
          await expect(region).toContainText("If it was only slow, run it again");
          // Nothing in the automation needs changing: Run again…, not Edit.
          await expect(page.locator(id("automation-failed-again"))).toBeVisible();
          await expect(page.locator(id("automation-failed-edit"))).toHaveCount(0);
          // A slow wait can also be fixed in its step: Edit step 2 is the link under
          // the message, not a decline beside Run again… (#9123).
          await expect(
            page.locator(`.th-toast__link${id("automation-failed-edit-step")}`)
          ).toHaveText("Edit step 2");
          await shot(page, "run--failed", SIDEBAR);
        });

        test("run on several, failed (#7164)", async ({ page }) => {
          await bootWithTerminals(page, theme, 2, { automationData: running });
          await runOn(page, "verify");
          await page.locator(id("run-targets-target-all")).click();
          await page.locator(id("run-targets-run")).click();
          await page.locator(id("run-targets-confirm-step")).waitFor();
          await page.locator(id("run-targets-run")).click();
          const region = page.locator(id("toast-region"));
          // The step every terminal failed at, as a single run's failure names it (#8583).
          await expect(region).toContainText("“Deploy and verify” failed at step 2");
          // The same words and way on as a single run's failure (#7158).
          await expect(region).toContainText("Waited 0.3 s for “deployed”, but it never appeared.");
          await expect(region).toContainText("If it was only slow, run it again");
          await expect(page.locator(id("automation-failed-again"))).toBeVisible();
          // Edit step 2 is the link under the message, not a decline (#9123).
          await expect(
            page.locator(`.th-toast__link${id("automation-failed-edit-step")}`)
          ).toHaveText("Edit step 2");
          await shot(page, "run--fanout-failed", SIDEBAR);
          // Run again… picks the terminals that failed, not the last choice (#8583).
          await page.locator(id("automation-failed-again")).click();
          await expect(page.locator(id("run-targets-target-pick"))).toHaveAttribute(
            "aria-checked",
            "true"
          );
        });
      });

      test("run, a deleted automation (#6925)", async ({ page }) => {
        await bootWithTerminals(page, theme, 1, { automationData: running });
        // Refused before step 1: "Blocked" and the step to fix, never Run.
        await expect(page.locator(id("automation-blocked-missing"))).toBeVisible();
        // Said once, in the "Blocked" reason that names the step (#8587).
        await expect(page.locator(id("automation-item-missing"))).toHaveAttribute(
          "aria-description",
          /Blocked · Step 2 runs an automation that was deleted/
        );
        await expect(page.locator(id("automation-item-missing"))).not.toHaveAttribute(
          "aria-description",
          /not in your library/
        );
        await expect(page.locator(id("automation-start-missing"))).toHaveCount(0);
        await page.locator(id("automation-item-missing")).scrollIntoViewIfNeeded();
        await shot(page, "run--missing-refused", SIDEBAR);
        await edit(page, "missing");
        await expect(page.locator(id("automation-editor-footer-note"))).toHaveText(
          /^Blocked · Step 2 runs an automation that was deleted/
        );
        await expect(page.locator(id("automation-editor-footer-open-settings"))).toHaveCount(0);
        await shot(page, "editor--missing-refused", EDITOR);
      });

      test("run, a tolerated deleted automation (#6937)", async ({ page }) => {
        await bootWithTerminals(page, theme, 2, { automationData: skipping });
        await runOn(page, "skipping");
        await expect(page.locator(id("run-targets-notice"))).toHaveText(
          "Step 2 runs a deleted automation and will be skipped. The other steps run."
        );
        await expect(page.locator(id("run-targets-run"))).toBeEnabled();
        await shot(page, "run--missing-skipped", id("run-targets-dialog"));
        await page.locator(id("run-targets-target-all")).click();
        await page.locator(id("run-targets-run")).click();
        await page.locator(id("run-targets-confirm-step")).waitFor();
        await expect(page.locator(id("run-targets-notice"))).toBeVisible();
        await shot(page, "run--missing-skipped-confirmation", id("run-targets-dialog"));
      });

      test("history", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("automation-history-toggle")).click();
        await page.locator(id("automation-run-toggle-r1")).click();
        await page.locator(id("automation-run-error-r1")).waitFor();
        // Why and what to do, worded from the failure kind (#7158).
        await expect(page.locator(id("automation-run-error-r1"))).toHaveText(
          "The terminal stopped accepting input."
        );
        await expect(page.locator(id("automation-run-next-r1"))).toHaveText(
          "Connect the terminal again, then run it again."
        );
        // The name has its own line, so it is not cut at the sidebar's width (#6247).
        await expect(page.locator(id("automation-run-name-r5"))).toHaveText("Deploy staging");
        // The row names the terminal it ran on, on line 2 (#7246).
        await expect(page.locator(id("automation-run-row-target-r5"))).toHaveText("on prod-web");
        // Every row says how it started, on its one second line (#6318, #8076).
        await expect(page.locator(id("automation-run-tag-r4"))).toHaveText("on output match");
        // The trigger's "by" / "from" is never cut, nor the nested run's text moved (#6326).
        await expect(page.locator(id("automation-run-tag-prefix-r6"))).toHaveText("by ");
        // #6492: the caller by its name, never an internal id.
        await expect(page.locator(id("automation-run-tag-r6"))).not.toContainText(/[0-9a-f]{8}/);
        // #6492: steps failed but the run went on: said so, beside a warning icon.
        // #9095: short on the row, so it still says when it ran, like its neighbours.
        await expect(page.locator(id("automation-run-outcome-r4"))).toHaveText("1 step failed");
        await expect(page.locator(id("automation-run-time-r4"))).toBeVisible();
        await expect(page.locator(id("automation-run-outcome-icon-r4"))).toHaveAttribute(
          "data-tone",
          "warning"
        );
        expect.soft(await page.evaluate(historyRowProblems)).toEqual([]);
        await shot(page, "run--history", SIDEBAR);
      });

      test("history, filtered", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("automation-history-toggle")).click();
        await page.locator(id("automation-history-filter")).click();
        await page.getByRole("option", { name: "Release" }).click();
        await page.locator(id("automation-history-show-all")).waitFor();
        // One row model, filtered or not (#6318): the name on line 1, and how the
        // run started after its outcome and time on line 2.
        await expect(page.locator(id("automation-run-name-r2"))).toHaveText("Release");
        await expect(page.locator(id("automation-run-tag-r2"))).toHaveText("from palette");
        await expect(page.locator(id("automation-run-name-r3"))).toHaveText("Release");
        await expect(page.locator(id("automation-run-tag-r3"))).toHaveText("by hotkey");
        // #9095: the warning run says when it ran, like the runs beside it.
        await expect(page.locator(id("automation-run-outcome-r4"))).toHaveText("1 step failed");
        await expect(page.locator(id("automation-run-time-r4"))).toBeVisible();
        expect.soft(await page.evaluate(historyRowProblems)).toEqual([]);
        await shot(page, "run--history-filtered", SIDEBAR);
        // The clear names the shown runs, in the header's "…" (#6247, #8180).
        await page.locator(id("automation-history-header-overflow")).click();
        await expect(page.locator(id("automation-history-clear"))).toHaveText("Clear runs…");
        await page.keyboard.press("Escape");
      });

      test("history, at the new failure (#9308)", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("automation-history-last-failed")).waitFor();
        await page.locator(id("automation-history-last")).click();
        // The History shows what failed or warned, at the failure it counted:
        // that run's row opened and focused, as a toast's History link opens it.
        await expect(page.locator(id("automation-history-outcome-problems"))).toHaveAttribute(
          "aria-pressed",
          "true"
        );
        await expect(page.locator(id("automation-history-outcome-shown"))).toContainText(
          "Only runs that failed or warned."
        );
        const toggle = page.locator(id("automation-run-toggle-r1"));
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await expect(toggle).toBeFocused();
        // What went well is not in the way: a completed run is not listed.
        await expect(page.locator(id("automation-run-toggle-r2"))).toHaveCount(0);
        expect.soft(await page.evaluate(historyRowProblems)).toEqual([]);
        await shot(page, "run--history-new-failure", SIDEBAR);
      });

      test("history, one automation on two terminals (#7246)", async ({ page }) => {
        await boot(page, theme, {
          automationData: { automations: LIBRARY, runs: TWIN_RUNS, schedules: SCHEDULES },
        });
        await page.locator(id("automation-history-toggle")).click();
        await page.locator(id("automation-run-toggle-t2")).waitFor();
        // Same name, trigger and second: the terminal is what tells them apart.
        await expect(page.locator(id("automation-run-row-target-t1"))).toHaveText(
          "on pr-auto-ssh-0c243c7e"
        );
        await expect(page.locator(id("automation-run-row-target-t2"))).toHaveText(
          "on pr-auto-local-0c243c7e"
        );
        const line = (rid: string) =>
          page.locator(id(`automation-run-toggle-${rid}`)).locator(".automation-history__line");
        expect(await line("t1").getAttribute("title")).not.toBe(
          await line("t2").getAttribute("title")
        );
        // "on" is never cut; only the name, in its middle (#7246).
        for (const rid of ["t1", "t2"]) {
          const fixed = page
            .locator(id(`automation-run-row-target-${rid}`))
            .locator(".automation-history__terminal-fixed");
          await expect(fixed).toBeVisible();
          expect(await fixed.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        }
        expect.soft(await page.evaluate(historyRowProblems)).toEqual([]);
        // The rows read apart on screen, not only in their tooltips (#8118).
        const shown = () => page.evaluate(shownTwinTargets, ["t1", "t2"]);
        const wide = await shown();
        expect(wide.every((text) => text !== null)).toBe(true);
        expect(wide[0]).not.toBe(wide[1]);
        await shot(page, "run--history-twins", SIDEBAR);
        // At the narrowest sidebar the terminal outlasts the trigger and the
        // time, cut so the part where the two names part stays (#8118).
        await sizeSidebarToMin(page);
        await settle(page);
        const narrow = await shown();
        expect(narrow.every((text) => text !== null)).toBe(true);
        expect(narrow[0]).not.toBe(narrow[1]);
        expect.soft(await page.evaluate(historyTwoLineProblems)).toEqual([]);
        expect.soft(await page.evaluate(historyRowProblems)).toEqual([]);
        await shot(page, "run--history-twins-narrow", id("automation-history"));
      });

      test("history, two-line rows at the narrowest sidebar (#8076)", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("automation-history-toggle")).click();
        await page.locator(id("automation-run-toggle-r6")).waitFor();
        // At the default width, every run is one two-line row.
        expect.soft(await page.evaluate(historyTwoLineProblems)).toEqual([]);
        await sizeSidebarToMin(page);
        await settle(page);
        expect.soft(await page.evaluate(historyTwoLineProblems)).toEqual([]);
        expect.soft(await page.evaluate(historyRowProblems)).toEqual([]);
        // The whole line is in its tooltip, however much of it is cut.
        await expect(
          page.locator(id("automation-run-toggle-r6")).locator(".automation-history__line")
        ).toHaveAttribute("title", /^by Nightly backup of the Frankfurt replica · on prod-web · /);
        await shot(page, "run--history-narrow", id("automation-history"));
        await page.locator(id("automation-run-toggle-r6")).click();
        await page.locator(id("automation-run-origin-r6")).waitFor();
        expect.soft(await page.evaluate(historyDetailProblems)).toEqual([]);
        expect.soft(await page.evaluate(historyTwoLineProblems)).toEqual([]);
        await shot(page, "run--history-details", id("automation-history"));
      });

      test("history, a failed run leads with the way its toast offers (#9303)", async ({
        page,
      }) => {
        await boot(page, theme, {
          automationData: {
            automations: LIBRARY,
            runs: [BROKEN_RUN, ...RUNS],
            schedules: SCHEDULES,
          },
        });
        await page.locator(id("automation-history-toggle")).click();
        const firstTwo = async (rid: string) =>
          page
            .locator(`${id(`automation-run-details-${rid}`)} .automation-history__actions button`)
            .evaluateAll((els) => els.slice(0, 2).map((el) => el.textContent?.trim()));
        // The terminal dropped: running it again helps, so Run again… leads.
        await page.locator(id("automation-run-toggle-r1")).click();
        await page.locator(id("automation-run-again-r1")).waitFor();
        expect(await firstTwo("r1")).toEqual(["Run again…", "Edit step 1"]);
        await shot(page, "run--history-details-retry", id("automation-history"));
        await page.locator(id("automation-run-toggle-r1")).click();
        // The automation is wrong: Edit step 1 leads.
        await page.locator(id("automation-run-toggle-rb")).click();
        await page.locator(id("automation-run-edit-rb")).waitFor();
        expect(await firstTwo("rb")).toEqual(["Edit step 1", "Run again…"]);
        await shot(page, "run--history-details-edit", id("automation-history"));
      });

      test("history, room for several runs (#6418)", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("automation-history-toggle")).click();
        await page.locator(id("automation-history-list")).waitFor();
        await shot(page, "run--history-room", SIDEBAR);
        // #6700: the list keeps about half the room, not a quarter of it, or
        // all it needs when that is less: one-line rows (#8097) need less.
        const listBox = (await page.locator(id("automation-list")).boundingBox())!;
        const historyBox = (await page.locator(id("automation-history")).boundingBox())!;
        const whole = await page
          .locator(id("automation-list"))
          .evaluate((el) => el.scrollHeight <= el.clientHeight + 1);
        if (!whole)
          expect(listBox.height).toBeGreaterThanOrEqual(
            0.45 * (listBox.height + historyBox.height)
          );
        // #6431: the list keeps two rows: the first whole, the second's name and
        // its "Blocked" mark (1.5 rows cut "Release" mid-line and hid its warning).
        for (const part of [
          "automation-item-keys",
          "automation-name-full",
          "automation-blocked-full",
        ])
          expect.soft(await page.evaluate(wholeInList, id(part))).toBeNull();
        // History shares the room half and half with the list (#6700), which keeps
        // three and a half rows: at the smallest window two runs show whole (it
        // once showed one), at the product run's window three or more.
        expect(await page.evaluate(wholeHistoryRows)).toBeGreaterThanOrEqual(
          viewport.height < 800 ? 2 : 3
        );
        expect.soft(await page.evaluate(rowsUnderHeaders)).toEqual([]);
        // Scrolled to its end, the last run ends inside the pane, above the status bar.
        const list = page.locator(id("automation-history-list"));
        await list.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
        const last = await list.locator(".automation-history__row").last().boundingBox();
        const pane = await page.locator(SIDEBAR).boundingBox();
        expect(last!.y + last!.height).toBeLessThanOrEqual(pane!.y + pane!.height - 8);
      });

      test("history, the list closed (#6418)", async ({ page }) => {
        await boot(page, theme);
        await page.locator(id("automation-history-toggle")).click();
        await page.locator(id("automation-list-toggle")).click();
        await expect(page.locator(id("automation-list"))).toHaveCount(0);
        await expect(page.locator(id("automation-list-header"))).toContainText("(6)");
        const shown = await page.evaluate(wholeHistoryRows);
        expect(shown).toBeGreaterThanOrEqual(6);
        // #7904: the search stays above the closed list's header, and
        // searching opens the list on its matches.
        await expect(page.locator(id("automation-search"))).toBeVisible();
        await shot(page, "run--history-list-closed", SIDEBAR);
        await page.locator(id("automation-search")).fill("deploy");
        await expect(page.locator(id("automation-list-toggle"))).toHaveAttribute(
          "aria-expanded",
          "true"
        );
      });

      /** Boot with these schedules and open their section. */
      async function bootSchedules(
        page: Page,
        schedules: unknown,
        { automations = LIBRARY, runs = RUNS, localProgramsOn = false } = {}
      ): Promise<void> {
        await boot(page, theme, {
          automationData: { automations, runs, schedules: schedules as typeof SCHEDULES },
          localProgramsOn,
        });
        await page.locator(id("schedules-section-toggle")).click();
        await page.locator(id("schedule-enable-s1")).waitFor();
      }

      /** Open the editor of a new schedule for an automation. */
      async function newSchedule(page: Page, automationId: string): Promise<void> {
        await page.evaluate((automation) => {
          const state = window.__visual.store.getState() as unknown as GalleryState;
          state.openScheduleEditor({ action: { kind: "automation", automationId: automation } });
        }, automationId);
        await page.locator(id("schedule-editor-dialog")).waitFor();
      }
      const SCHEDULE_EDITOR = id("schedule-editor-dialog");

      test("editor, trigger of a deleted connection", async ({ page }) => {
        await boot(page, theme, {
          automationData: {
            automations: LIBRARY.map((a) =>
              (a as { id?: string }).id === "full"
                ? {
                    ...a,
                    triggers: [
                      {
                        kind: "on-output-match",
                        connectionIds: ["Work/Old Build Box"],
                        pattern: "Continue?",
                      },
                    ],
                  }
                : a
            ),
            runs: RUNS,
            schedules: SCHEDULES,
          },
        });
        await edit(page, "full");
        await page.locator(id("automation-editor-when-toggle")).click();
        await page.locator(id("automation-trigger-connection-0-none")).scrollIntoViewIfNeeded();
        await shot(page, "editor--triggers-deleted", EDITOR);
      });

      test("editor, trigger on one of many connections (#9305)", async ({ page }) => {
        await boot(page, theme, manyConnections());
        await edit(page, "full");
        await page.locator(id("automation-editor-when-toggle")).click();
        const search = page.locator(id("automation-trigger-connection-1-search"));
        await search.scrollIntoViewIfNeeded();
        await search.fill("dublin");
        await page.locator(id("automation-trigger-connection-1-many-Dublin-web3")).click();
        await expect(
          page.locator(id("automation-trigger-connection-1-many-Frankfurt-web1"))
        ).toHaveCount(0);
        await expect(page.locator(id("automation-trigger-connection-1-chosen"))).toContainText(
          "web-3"
        );
        await shot(page, "editor--triggers-many", EDITOR);
      });

      test("schedule editor with many connections (#9305)", async ({ page }) => {
        await boot(page, theme, {
          ...manyConnections(),
          automationData: { automations: LIBRARY, runs: RUNS, schedules: SCHEDULES },
        });
        await newSchedule(page, "full");
        await page.locator(id("schedule-editor-connection-folder-many-Frankfurt/db-check")).click();
        await expect(page.locator(id("schedule-editor-connection-chosen"))).toContainText("6 of");
        await shot(page, "schedules--editor-many", SCHEDULE_EDITOR);
      });

      test("schedules", async ({ page }) => {
        await bootSchedules(page, SCHEDULES);
        await page.locator(id("schedule-item-s1")).waitFor();
        // #8143: no schedule (and no automation) is selected before a pick.
        expect.soft(await page.evaluate(selectedRestRows, undefined)).toEqual([]);
        await shot(page, "schedules--list", SIDEBAR);
        // #8114: the shared row: double-click (or Enter, or its menu) edits it.
        await page.locator(id("schedule-item-s1")).dblclick();
        await page.locator(SCHEDULE_EDITOR).waitFor();
        await page.getByText("On. Next run: tomorrow 02:00 on Build Box.").waitFor();
        await shot(page, "schedules--editor", SCHEDULE_EDITOR);
      });

      test("schedules, run now", async ({ page }) => {
        await bootSchedules(page, SCHEDULES);
        // #9551: Run now… leads the row menu and asks before it types anywhere.
        await page.locator(id("schedule-item-s1")).click({ button: "right" });
        await page.locator(id("schedule-menu-run-now-s1")).click();
        await page.locator(id("schedule-run-now-confirm")).waitFor();
        await shot(page, "schedules--run-now", id("schedule-run-now-confirm"));
      });

      test("schedules, switched on for the first time", async ({ page }) => {
        await bootSchedules(page, SCHEDULES);
        // #8114: the switch shows on the row it belongs to.
        await page.locator(id("schedule-item-s2")).hover();
        await page.locator(id("schedule-enable-s2")).click();
        await page.locator(id("schedule-confirm-next")).waitFor();
        await shot(page, "schedules--first-on", id("schedule-enable-confirm"));
        await page.locator(id("schedule-enable-confirm-cancel")).click();
        await page.evaluate(() => {
          const store = window.__visual.store as unknown as {
            getState(): { schedules: { id: string; connectIfNeeded?: boolean }[] };
            setState(partial: unknown): void;
          };
          store.setState({
            schedules: store
              .getState()
              .schedules.map((s) => (s.id === "s2" ? { ...s, connectIfNeeded: true } : s)),
          });
        });
        // #8114: the switch shows on the row it belongs to.
        await page.locator(id("schedule-item-s2")).hover();
        await page.locator(id("schedule-enable-s2")).click();
        await page.locator(id("schedule-confirm-connects")).waitFor();
        await shot(page, "schedules--first-on-connects", id("schedule-enable-confirm"));
      });

      test("schedules, closed with trouble", async ({ page }) => {
        await boot(page, theme, {
          automationData: { automations: LIBRARY, runs: TROUBLED_RUNS, schedules: TROUBLED },
        });
        await expect(page.locator(id("schedules-concern"))).toHaveText("1 failed, 1 not run");
        await shot(page, "schedules--closed", SIDEBAR);
      });

      test("schedules, the status bar's menu (#10266)", async ({ page }) => {
        await boot(page, theme, {
          automationData: { automations: LIBRARY, runs: TROUBLED_RUNS, schedules: TROUBLED },
        });
        const chip = page.locator(`[data-testid=status-bar] ${id("schedule-status")}`);
        await chip.click();
        const menu = page.locator(id("schedule-status-menu"));
        await expect(menu).toBeVisible();
        await expect(page.locator(id("schedule-status-show-s3"))).toHaveText(
          "Show “Copy to the archive” (failed)"
        );
        await expect(page.locator(id("schedule-status-show-s1"))).toHaveText(
          "Show “Clean up every night” (missed)"
        );
        await expect(page.locator(id("schedule-status-pause"))).toHaveText("Pause all schedules");
        await shot(page, "status-bar--schedules", id("schedule-status-menu"));
        // One step to the failed schedule: its row selected and focused, the
        // closed section opened (#10266).
        await page.locator(id("schedule-status-show-s3")).click();
        await expect(menu).toHaveCount(0);
        await expect(page.locator(id("schedule-item-s3"))).toBeFocused();
        await expect(page.locator(id("schedule-item-s3"))).toHaveAttribute("aria-selected", "true");
      });

      test("schedules, a long one for many", async ({ page }) => {
        const steps = Array.from({ length: 9 }, (_, i) => ({
          kind: "send-command",
          command: `systemctl restart web-${i + 1}`,
        }));
        const long = automation({ id: "long", name: "Restart the web tier", steps });
        await bootSchedules(
          page,
          {
            paused: false,
            schedules: [
              {
                ...HEALTH_CHECK,
                id: "s1",
                name: "Every night, everywhere",
                action: { kind: "automation", automationId: "long" },
                targets: {
                  kind: "connections",
                  connectionIds: [BUILD_BOX, "Scratch", "Work/Old Build Box"],
                },
                rule: { kind: "daily", time: "02:00" },
              },
            ],
          },
          { automations: [...LIBRARY, long] }
        );
        // #8114: the switch shows on the row it belongs to.
        await page.locator(id("schedule-item-s1")).hover();
        await page.locator(id("schedule-enable-s1")).click();
        await page.locator(id("schedule-confirm-steps")).waitFor();
        await shot(page, "schedules--first-on-long", id("schedule-enable-confirm"));
      });

      test("schedules, paused", async ({ page }) => {
        await bootSchedules(page, { ...SCHEDULES, paused: true });
        await expect(page.locator(id("schedule-status-s1"))).toHaveText("Paused");
        await shot(page, "schedules--paused", SIDEBAR);
        // #8162: the header's state is never cut while its actions still show
        // labels: "Resume" folds to its icon before "Paused" gives way.
        const cut: string[] = [];
        for (let w = await sidebarMinWidth(page); w <= 420; w += 10) {
          await setSidebarWidth(page, w);
          await page.waitForTimeout(80);
          const reading = await page.evaluate(() => {
            const header = document.querySelector<HTMLElement>("[data-testid=schedules-header]")!;
            const text = header.querySelector<HTMLElement>(".sidebar-section-header__text")!;
            const toggle = header.querySelector<HTMLElement>(
              "[data-testid=schedules-pause-toggle]"
            );
            return {
              title: text.textContent ?? "",
              titleCut: text.scrollWidth > text.clientWidth + 1,
              label: (toggle?.textContent ?? "").trim(),
            };
          });
          if (reading.titleCut && reading.label !== "")
            cut.push(`${w}px: "${reading.title}" is cut beside "${reading.label}"`);
        }
        expect.soft(cut, "a paused header's state cut while its actions keep labels").toEqual([]);
      });

      test("schedules, missed and failed", async ({ page }) => {
        await bootSchedules(page, TROUBLED, { runs: TROUBLED_RUNS });
        await page.locator(id("schedule-attention-s1")).waitFor();
        // #8206: a missed run is a warning (triangle), never the failure's glyph in amber.
        const missed = page.locator(id("schedule-attention-s1"));
        await expect(missed).toHaveClass(/tree-row-mark--warning/);
        await expect(missed.locator("svg[data-icon=warning]")).toHaveCount(1);
        await expect(missed.locator("svg[data-icon=failure]")).toHaveCount(0);
        // #10265: a missed run's line leads with Run now…; a failed one offers it after Edit.
        const steps = (sid: string) => page.locator(`${id(`schedule-reason-steps-${sid}`)} button`);
        await expect(steps("s1")).toHaveText(["Run now…", "History"]);
        await expect(steps("s3")).toHaveText(["Edit", "Run now…", "History"]);
        await shot(page, "schedules--missed", SIDEBAR);
        // #8114: Show in History is the row menu's.
        await page.locator(id("schedule-item-s1")).hover();
        await page.locator(id("schedule-more-s1")).click();
        await page.locator(id("schedule-menu-history-s1")).click();
        const gap = page.locator("[data-testid^='automation-gap-toggle-s1']");
        await gap.click();
        await page.locator("[data-testid^='automation-gap-reason-s1']").waitFor();
        // #6448: the opened entry's title row on top, its details under it.
        const title = "[data-testid^='automation-gap-toggle-s1']";
        expect(await page.evaluate(wholeInList, title)).toBeNull();
        await shot(page, "schedules--history", SIDEBAR);
        // Scrolled down to its buttons (#6431), they show whole and the title row
        // stays pinned on top (#6448).
        await page.locator(".automation-history__actions").first().scrollIntoViewIfNeeded();
        expect(await page.evaluate(wholeInList, ".automation-history__actions")).toBeNull();
        expect(await page.evaluate(wholeInList, title)).toBeNull();
      });

      test("schedules, with room left for the list (#6115)", async ({ page }) => {
        // The second automation's schedule cannot run: its row says why.
        const blockedSecond = {
          paused: false,
          schedules: [
            {
              ...NIGHTLY,
              action: { kind: "automation", automationId: "full" },
              targets: { kind: "connections", connectionIds: ["Work/Old Build Box"] },
            },
            HEALTH_CHECK,
            ARCHIVE,
          ],
        };
        // Local programs on (#6178), so the row's only trouble is the schedule
        // this test is about, not the Security switch as well.
        await bootSchedules(page, blockedSecond, { localProgramsOn: true });
        await page.locator(id("schedule-blocked-s1")).waitFor();
        // When it runs next is the row's tooltip (#8097).
        await expect(page.locator(id("automation-item-full"))).toHaveAttribute(
          "aria-description",
          /Schedule blocked · /
        );
        // Nothing scrolled: the list as it opens shows both rows whole.
        const list = await page.locator(".automation-sidebar__list").first().boundingBox();
        for (const row of ["automation-item-keys", "automation-item-full"]) {
          const box = await page.locator(id(row)).boundingBox();
          expect(box, row).not.toBeNull();
          expect(box!.y, `${row} starts in the list`).toBeGreaterThanOrEqual(list!.y - 0.5);
          expect(box!.y + box!.height, `${row} ends in the list`).toBeLessThanOrEqual(
            list!.y + list!.height + 0.5
          );
        }
        // The open section keeps room too: its first schedule shows whole.
        const section = await page.locator(id("schedules-section")).boundingBox();
        const first = await page.locator(id("schedule-item-s1")).boundingBox();
        expect(first!.y + first!.height).toBeLessThanOrEqual(section!.y + section!.height + 0.5);
        // #6431: the closed History still says how the newest run went.
        // #6448: and the earlier run that failed, which the newest one would hide.
        await expect(page.locator(id("automation-history-last"))).toHaveAttribute(
          "aria-label",
          "Last: Completed · 12:01 · 1 new failure"
        );
        await shot(page, "schedules--list-room", SIDEBAR);
      });

      test("schedules, below a short list that leaves them its room (#6115)", async ({ page }) => {
        await bootSchedules(page, SCHEDULES, { automations: LIBRARY.slice(0, 1) });
        // The list is as tall as its one row (and its padding), not half the sidebar.
        await expect
          .poll(async () => {
            const list = await page.locator(".automation-sidebar__list").first().boundingBox();
            const row = await page.locator(id("automation-item-keys")).boundingBox();
            return list && row ? list.height - row.height : Infinity;
          })
          .toBeLessThan(40);
      });

      test("schedules, a deleted connection", async ({ page }) => {
        await bootSchedules(page, DELETED);
        await page.locator(id("schedule-blocked-s1")).waitFor();
        // The row of its automation says the same, in view above it.
        await page.locator(id("automation-item-off-trigger")).scrollIntoViewIfNeeded();
        await shot(page, "schedules--deleted", SIDEBAR);
        await page.locator(id("schedule-item-s1")).dblclick();
        await page.locator(id("schedule-editor-connection-deleted-0")).waitFor();
        await shot(page, "schedules--editor-deleted", SCHEDULE_EDITOR);
      });

      test("schedules, a new one", async ({ page }) => {
        await bootSchedules(page, SCHEDULES);
        await newSchedule(page, "failed");
        // The shared still-needed line, its names linked to their fields (#8085).
        const stillNeeded = page.locator(id("schedule-editor-still-needed"));
        await expect(stillNeeded).toHaveText(
          "Still needed: a name, a connection, what happens if a connection is closed"
        );
        await shot(page, "schedules--new", SCHEDULE_EDITOR);
        await page.locator(id("schedule-editor-still-needed-ifClosed")).click();
        await expect(page.locator(id("schedule-editor-closed-connect"))).toBeFocused();
        await page.locator(id("schedule-editor-save")).click({ force: true });
        await page.getByText("Choose what to do with a closed connection.").waitFor();
        await shot(page, "schedules--new-refused", SCHEDULE_EDITOR);
        await page.locator(id("schedule-editor-name")).fill("Backup at night");
        await page.locator(id(`schedule-editor-connection-${BUILD_BOX}`)).click();
        await page.locator(id("schedule-editor-closed-connect")).click();
        await page.locator(id("schedule-editor-rule-kind")).click();
        await page.getByRole("option", { name: "Daily" }).click();
        await page.locator(id("schedule-editor-time")).fill("02:00");
        await page.getByText("When switched on: next run tomorrow 02:00 on Build Box.").waitFor();
        await shot(page, "schedules--new-nightly", SCHEDULE_EDITOR);
        await page.locator(id("schedule-editor-save")).click();
        await page.locator(SCHEDULE_EDITOR).waitFor({ state: "hidden" });
        await page.getByText("Backup at night", { exact: true }).scrollIntoViewIfNeeded();
        await shot(page, "schedules--saved", SIDEBAR);
      });

      test("schedules, an automation that cannot run alone", async ({ page }) => {
        await bootSchedules(page, SCHEDULES, { automations: [...UNATTENDED, ...BODIES] });
        await newSchedule(page, "asks");
        await page.locator(id("schedule-editor-automation-note")).waitFor();
        await shot(page, "schedules--editor-asks", SCHEDULE_EDITOR);
        await page.locator(id("schedule-editor-cancel")).click();
        await newSchedule(page, "sudo");
        await page.locator(id("schedule-editor-automation-note")).waitFor();
        await shot(page, "schedules--editor-password", SCHEDULE_EDITOR);
        await page.locator(id("schedule-editor-cancel")).click();
        await newSchedule(page, "password");
        await expect(page.locator(id("schedule-editor-automation-note"))).toContainText(
          "waits for you"
        );
        await shot(page, "schedules--editor-waits", SCHEDULE_EDITOR);
      });

      test("palette", async ({ page }) => {
        await bootWithTerminals(page, theme, 1);
        await page.evaluate(() =>
          (window.__visual.store.getState() as unknown as GalleryState).setCommandPaletteOpen(true)
        );
        await page.locator(id("command-palette-input")).fill("re");
        // The shot is about the automation: it is on screen, not only in the DOM (#9090).
        await expect(page.locator(id("command-palette-item-automation:full"))).toBeInViewport();
        await shot(page, "palette--automations", id("command-palette"));
        await page.locator(id("command-palette-input")).fill("night");
        const offTrigger = page.locator(id("command-palette-item-automation:off-trigger"));
        await expect(offTrigger).toContainText("Triggers off");
        await expect(offTrigger).toBeInViewport();
        // Scattered n-i-g-h-t hits of commands that cannot run stay out (#9090).
        await expect(page.locator('[role="option"][aria-disabled="true"]')).toHaveCount(0);
        await shot(page, "palette--triggers-off", id("command-palette"));
      });

      test("palette, no terminal", async ({ page }) => {
        await boot(page, theme);
        await page.evaluate(() =>
          (window.__visual.store.getState() as unknown as GalleryState).setCommandPaletteOpen(true)
        );
        await page.locator(id("command-palette-input")).fill("re");
        await expect(page.locator(id("command-palette-item-automation:full"))).toBeInViewport();
        await shot(page, "palette--no-terminal", id("command-palette"));
        await page.locator(id("command-palette-input")).fill("newer");
        const unknown = page.locator(id("command-palette-item-automation:unknown"));
        await expect(unknown).toBeInViewport();
        // Why it cannot run is in the reason slot, with the blocked mark, as every row's (#9091).
        await expect(page.locator(id("command-palette-reason-automation:unknown"))).toHaveText(
          /^Blocked · /
        );
        await expect(unknown.locator(".command-palette__target")).toHaveCount(0);
        await shot(page, "palette--cannot-run", id("command-palette"));
      });

      test("import", async ({ page }) => {
        await boot(page, theme, { openFile: { path: "/tmp/in.json", text: IMPORT } });
        await page.locator(id("automation-toolbar-overflow")).click();
        await page.locator(id("automation-files-btn")).waitFor();
        await shot(page, "import--entry", "[role=menu]");
        await page.locator(id("automation-files-btn")).click();
        await page.locator(id("import-migration-automations-import-btn")).click();
        await expect(page.locator(id("automation-import-dialog"))).toContainText("Imported 2 of 3");
        await shot(page, "import--notes", id("automation-import-dialog"));
        await page.locator(id("automation-import-show")).click();
        await page.locator(SIDEBAR).waitFor();
        // The one that needs a look carries the mark; its words are its tooltip (#8097).
        const attention = page.locator("[data-testid^=automation-attention-]").first();
        await expect(attention).toHaveAttribute("aria-label", /Imported in part/);
        await attention.scrollIntoViewIfNeeded();
        await shot(page, "import--shown", SIDEBAR);
      });
    });
  }
}

// A press on Stop was no click while the row's hidden buttons made room for themselves
// beside it, on the way in: it was pressed in one place and released in another.
test("Run and Stop never move under the pointer", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await bootWithTerminals(page, "light", 1, { automationData: running });
  await rowAction(page, "automation-start-health", "health");
  const stop = page.locator(id("automation-stop-health"));
  await stop.waitFor();
  const seen = new Set<number>();
  for (let i = 0; i < 25; i += 1) {
    await page.locator(id("automation-start-verify")).focus();
    await parkPointer(page);
    await settle(page);
    const at = (await stop.boundingBox())!;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    seen.add((await stop.boundingBox())!.x);
    await settle(page);
    seen.add((await stop.boundingBox())!.x);
  }
  expect([...seen]).toHaveLength(1);
});

// What a 600 px high window leaves at 140 % zoom: less than the menu needs.
test("the add step menu fits into a short dialog and scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 428 });
  await boot(page, "dark");
  await newAutomation(page, "steps");
  await page.locator(id("automation-editor-add-step")).click();
  const menu = page.locator("[role=menu]");
  await menu.waitFor();
  const dialog = (await page.locator(EDITOR).boundingBox())!;
  await expect.poll(async () => (await menu.boundingBox())!.y).toBeGreaterThanOrEqual(dialog.y);
  const box = (await menu.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(dialog.y + dialog.height);
  for (const step of ["type-keys", "run-local-process"]) {
    const entry = page.locator(id(`automation-editor-add-step-${step}`));
    await entry.scrollIntoViewIfNeeded();
    const at = (await entry.boundingBox())!;
    expect(at.y).toBeGreaterThanOrEqual(box.y);
    expect(at.y + at.height).toBeLessThanOrEqual(box.y + box.height);
  }
});

// A menu opened while its dialog still rises in (#8122). Radix works out the
// room left for the menu again whenever the menu resizes, and at a fractional
// dialog position that room came out a hair (1/64 px) short or long. Fed
// straight into the menu's height, every frame of the rise resized the menu
// once more, and in the app's webview one round ran into the next: an uncaught
// "ResizeObserver loop" error. The dialog is held at a run of such positions
// here, so the check does not depend on catching the animation's frames.
for (const viewport of WINDOWS) {
  for (const theme of THEMES) {
    const where = `${viewport.width}x${viewport.height}--${theme}`;

    test.describe(`the add step menu in a moving dialog ${where}`, () => {
      test.use({ viewport });

      test("has the same height at every dialog position", async ({ page }) => {
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await boot(page, theme);
        await newAutomation(page, "steps");
        const menu = page.locator("[role=menu]");
        const heights = new Map<number, number>();
        for (let step = 0; step <= 16; step += 1) {
          const rise = step / 16 + step * 0.37;
          await page.locator(EDITOR).evaluate((dialog, y) => {
            dialog.style.animation = "none";
            dialog.style.transform = `translate(-50%, calc(var(--ui-modal-shift-y) + ${y}px))`;
          }, rise);
          await page.locator(id("automation-editor-add-step")).click();
          await menu.waitFor();
          await settle(page);
          heights.set(rise, (await menu.boundingBox())!.height);
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "detached" });
        }
        const seen = new Set([...heights.values()].map((h) => h.toFixed(3)));
        expect(seen, JSON.stringify([...heights])).toHaveProperty("size", 1);
        expect(errors).toEqual([]);
      });
    });
  }
}
