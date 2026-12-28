/**
 * What the rendered visual checks (#4712) render: window sizes, sidebar widths
 * and surfaces. Shared by the spec and the global teardown, so this module must
 * not register tests.
 */

import { join } from "node:path";

import type { VisualScenario } from "./harness/mockBackend";

/** Default window, a mid size, and the app's minimum window (tauri.conf.json). */
export const WINDOWS = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1024x700", width: 1024, height: 700 },
  { name: "800x600", width: 800, height: 600 },
] as const;

/**
 * The `uiChromeSlice` default width, and the minimum the resize handle allows.
 * The minimum is read from the handle's `aria-valuemin` at run time, so the
 * check follows `useSidebarResize` when its minimum changes.
 */
export const SIDEBAR_WIDTHS = [
  { name: "default", width: 260 },
  { name: "min", width: "aria-valuemin" },
] as const;

/** Every sidebar. */
export const SIDEBARS = [
  "connections",
  "files",
  "recent-sessions",
  "workspaces",
  "automations",
  "services",
  "network-tools",
  "plugins",
] as const;

/**
 * One kind of sidebar row the row checks (#4954, MT-UI-53) grade: where its
 * rows render, the element holding the name, and the action controls that
 * must be visible and usable while the row is hovered or holds keyboard focus.
 * Every kind is seeded (harness/mockBackend.ts) with a name long enough to be
 * cut at the minimum sidebar width.
 */
export interface SidebarRowKind {
  /** Short id used in surface names. */
  kind: string;
  /** The sidebar view the rows render in. */
  view: (typeof SIDEBARS)[number];
  /** Selector of one row, inside the sidebar. */
  row: string;
  /** Selector of the row's name, inside the row. */
  name: string;
  /** Selector of the row's action controls, inside the row. */
  actions: string;
  /**
   * Its name takes two lines before it is cut (#6469): a cut name keeps its
   * first line whole and loses only the middle of its second.
   */
  twoLines?: boolean;
}

/**
 * The actions of a tree row (connections, automations): Connect (an
 * automation's Run or Stop lies in its place), a background session's
 * buttons, and the shared "…" (#7966, PR #8023), a folder row's one action.
 * Narrow, a row with Connect keeps Connect and hides its "…" (#8026).
 */
const TREE_ROW_ACTIONS = [
  ".connection-tree__connect",
  ".connection-tree__persistent-actions button",
  ".connection-tree__item-row:not(:has(> .connection-tree__connect)) > .connection-tree__more",
].join(", ");

export const SIDEBAR_ROWS: readonly SidebarRowKind[] = [
  {
    kind: "connection",
    view: "connections",
    row: ".connection-tree__item-row",
    name: ".connection-tree__label",
    actions: TREE_ROW_ACTIONS,
  },
  // A remote agent's header is the shared list row too (#8251).
  {
    kind: "agent",
    view: "connections",
    row: ".tree-list-row.agent-header",
    name: ".connection-tree__label",
    actions: TREE_ROW_ACTIONS,
  },
  // The shared tree row since #8114: the Connections row, its one hover
  // action where a connection's Connect lies, and the shared "…".
  {
    kind: "tunnel",
    view: "services",
    row: ".tree-list-row:has([data-testid^=tunnel-item-])",
    name: ".connection-tree__label",
    actions: TREE_ROW_ACTIONS,
  },
  {
    kind: "service",
    view: "services",
    row: ".tree-list-row:has([data-testid^=server-item-])",
    name: ".connection-tree__label",
    actions: TREE_ROW_ACTIONS,
  },
  {
    kind: "http-monitor",
    view: "network-tools",
    row: ".tree-list-row:has([data-testid^=monitor-row-])",
    name: ".connection-tree__label",
    actions: TREE_ROW_ACTIONS,
  },
  {
    kind: "workspace",
    view: "workspaces",
    row: ".tree-list-row:has([data-testid^=workspace-item-])",
    name: ".connection-tree__label",
    actions: TREE_ROW_ACTIONS,
  },
  {
    // The connection tree's plain one-line row since #8097 (PR #8099): Run or
    // Stop where a connection's Connect lies, and the shared "…".
    kind: "automation",
    view: "automations",
    row: ".connection-tree__item-row.automation-item",
    name: ".connection-tree__label",
    actions: TREE_ROW_ACTIONS,
  },
];

/**
 * Dialogs opened by one app-store action (the unlock and shortcuts tests are
 * separate), each booted with its own scenario when it needs one.
 */
export const STORE_DIALOGS: ReadonlyArray<{
  name: string;
  action: string;
  args: unknown[];
  scenario?: VisualScenario;
  /** A control to focus before the screenshot (its data-testid). */
  focus?: string;
}> = [
  { name: "command-palette", action: "setCommandPaletteOpen", args: [true] },
  { name: "customize-layout", action: "setLayoutDialogOpen", args: [true] },
  { name: "export", action: "setExportDialogOpen", args: [true] },
  {
    // A saved password the server rejected: it only exists with storage on,
    // so the box reads "Replace saved password" (#6513).
    name: "password-prompt",
    action: "requestPassword",
    args: [
      "build.example.com",
      "ci",
      "The saved password was rejected. It is kept — enter the password to connect.",
      "password",
      { label: "Build server", savedRejected: true },
    ],
    scenario: { credentialStore: { mode: "os_keychain", status: "unlocked" } },
  },
  {
    // The OS keychain denied access to a saved password (#6964): the prompt
    // says why it asks and the next step in the notice, named for the
    // platform; the OS reason waits behind a collapsed "Details" (#7183).
    name: "password-prompt-keychain-denied",
    action: "requestPassword",
    args: [
      "build.example.com",
      "ci",
      "termiHub couldn't read the saved password from Windows Credential Manager: access was denied. Allow access when the system asks, or enter the password to connect — ticking Save replaces the saved item.",
      "password",
      { label: "Build server", noticeDetails: "PlatformFailure: Access is denied. (os error 5)" },
    ],
    scenario: { credentialStore: { mode: "os_keychain", status: "unlocked" } },
  },
  {
    // The connection's shared credential was deleted elsewhere (#9754): the
    // notice names the cause and its button opens Edit connection on the
    // Password source. A capture only: the button's handler can't cross into
    // the page, so it is never clicked here.
    name: "password-prompt-shared-credential-missing",
    action: "requestPassword",
    args: [
      "build.example.com",
      "ci",
      "This connection uses a shared credential that no longer exists. Enter the password for this connect, then choose another source in Edit connection.",
      "password",
      {
        label: "Build server",
        allowSave: false,
        noticeAction: { label: "Edit connection", testId: "edit" },
      },
    ],
    scenario: { credentialStore: { mode: "os_keychain", status: "unlocked" } },
  },
  {
    // Storage off by choice: no saved password to speak of, and one line
    // says passwords aren't saved (#6513).
    name: "password-prompt-storage-off",
    action: "requestPassword",
    args: ["build.example.com", "ci", "", "password", { label: "Build server" }],
    scenario: { credentialStore: { mode: "none", status: "unavailable" } },
  },
  {
    // The window-close decision with every row kind, the #4501 move summary and
    // the #4500 note on typed secrets that reopen empty.
    name: "close-window",
    action: "setPendingWindowClose",
    args: [
      {
        sessions: [
          {
            tabId: "t1",
            sessionId: "s1",
            title: "build.example.com",
            connectionType: "ssh",
            contentType: "terminal",
            outcome: "detach",
          },
          {
            tabId: "t2",
            sessionId: "s2",
            title: "zsh",
            connectionType: "local",
            contentType: "terminal",
            outcome: "terminate",
          },
        ],
        otherWindows: [{ label: "main" }, { label: "win-3" }],
        dirtyEditors: [
          { tabId: "e1", title: "deploy.yaml", movable: true },
          { tabId: "c1", title: "Edit: prod-db", movable: true, clearedSecrets: ["Password"] },
        ],
        otherTabs: [
          { tabId: "e2", title: "hosts", contentType: "editor", movable: true },
          { tabId: "st", title: "Settings", contentType: "settings", movable: true },
          { tabId: "lv", title: "Logs", contentType: "log-viewer", movable: true },
          { tabId: "tv", title: "Transfers", contentType: "transfer-view", movable: false },
        ],
      },
    ],
  },
  {
    // The window-close decision with every row kind, the #4501 move summary and
    // the #4500 note on typed secrets that reopen empty.
    name: "close-window-closing",
    // #6474: the rows follow the focused button, so the close outcome shows
    // while the destructive one is focused.
    focus: "close-window-decision-end",
    action: "setPendingWindowClose",
    args: [
      {
        sessions: [
          {
            tabId: "t1",
            sessionId: "s1",
            title: "build.example.com",
            connectionType: "ssh",
            contentType: "terminal",
            outcome: "detach",
          },
          {
            tabId: "t2",
            sessionId: "s2",
            title: "zsh",
            connectionType: "local",
            contentType: "terminal",
            outcome: "terminate",
          },
        ],
        otherWindows: [{ label: "main" }, { label: "win-3" }],
        dirtyEditors: [
          { tabId: "e1", title: "deploy.yaml", movable: true },
          { tabId: "c1", title: "Edit: prod-db", movable: true, clearedSecrets: ["Password"] },
        ],
        otherTabs: [
          { tabId: "e2", title: "hosts", contentType: "editor", movable: true },
          { tabId: "st", title: "Settings", contentType: "settings", movable: true },
          { tabId: "lv", title: "Logs", contentType: "log-viewer", movable: true },
          { tabId: "tv", title: "Transfers", contentType: "transfer-view", movable: false },
        ],
      },
    ],
  },
  {
    // #6889: the running/idle/detach mix with unsaved editors, as Close shows
    // it: which session ends ("Ends — running "make""), which keeps going in the
    // background, which editors are discarded, and a red button naming them all.
    name: "close-window-mix",
    focus: "close-window-decision-end",
    action: "setPendingWindowClose",
    args: [closeMix("close")],
  },
  {
    // #6889: the same mix when the app quits.
    name: "quit-mix",
    action: "setPendingWindowClose",
    args: [closeMix("quit")],
  },
];

/**
 * A window close with one running program, one idle prompt, one session that
 * detaches and two unsaved editors (#6889).
 */
function closeMix(mode: "close" | "quit"): unknown {
  return {
    mode,
    sessions: [
      {
        tabId: "t1",
        sessionId: "s1",
        title: "build",
        connectionType: "local",
        contentType: "terminal",
        outcome: "terminate",
        activity: { state: "running", program: "make" },
      },
      {
        tabId: "t2",
        sessionId: "s2",
        title: "zsh",
        connectionType: "local",
        contentType: "terminal",
        outcome: "terminate",
        activity: { state: "idle" },
      },
      {
        tabId: "t3",
        sessionId: "s3",
        title: "prod.example.com",
        connectionType: "ssh",
        contentType: "terminal",
        outcome: "detach",
      },
    ],
    otherWindows: mode === "close" ? [{ label: "main" }] : [],
    dirtyEditors: [
      { tabId: "e1", title: "deploy.yaml", movable: true },
      { tabId: "e2", title: "nginx.conf", movable: true },
    ],
  };
}

/**
 * The first-use empty states (#6582) are captured at the default and the
 * minimum window, in both themes, like the galleries.
 */
export const EMPTY_STATE_WINDOWS = [WINDOWS[0], WINDOWS[2]] as const;
export const THEMES = ["dark", "light"] as const;

/**
 * Tests per window: settings, imported confirmations, sidebars, sidebar rows,
 * unlock, shortcuts, the connection editor with stored secrets, its key and
 * credential pickers, the plugin detail tab, the first-run empty connections
 * list, the first-use empty sidebar areas, the plugin update dialog with an
 * access diff, the empty plugins view, the MobaXterm and PuTTY imports from
 * Settings, the Settings create-file prompt, and STORE_DIALOGS; plus the one
 * narrow Settings tab test, and the sidebar empty states and the first launch
 * per empty-state window and theme. Only these record allowlist usage; the
 * overflow-menu parity tests do not.
 */
export const EXPECTED_TESTS =
  WINDOWS.length * (16 + STORE_DIALOGS.length) + 1 + EMPTY_STATE_WINDOWS.length * THEMES.length * 2;

const RESULTS = join(import.meta.dirname, "test-results");
/** Where every surface's screenshot goes (uploaded as a CI artifact). */
export const SCREENS = join(RESULTS, "screens");
/** Per-test record of the allowlist entries it used (read by globalTeardown). */
export const USAGE_DIR = join(RESULTS, "allowlist-usage");
