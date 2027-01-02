import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y";
import { importX } from "eslint-plugin-import-x";
import { createTypeScriptImportResolver } from "eslint-import-resolver-typescript";
import { copyStylePlugin } from "../scripts/internal/eslint-copy-style.mjs";

/** Navigator properties the app must not use (#4327, #4374). */
const NAVIGATOR_PROPERTIES = [
  {
    object: "navigator",
    property: "clipboard",
    message:
      'Use readText/writeText from "@tauri-apps/plugin-clipboard-manager" — navigator.clipboard fails in an unfocused WKWebView (#4327).',
  },
  {
    // Deprecated, and its value differs per webview; use isMac() /
    // getPlatform() from @/utils/platform (#4374).
    object: "navigator",
    property: "platform",
    message: "Use isMac() / getPlatform() from @/utils/platform (#4374).",
  },
];

/**
 * Clock policy (#6150): app code reads the time through the one
 * seam in app/src/utils/clock.ts, so tests can pin or fake it. The seam itself is
 * the only reader of the raw clock.
 */
const CLOCK_PROPERTIES = [
  {
    object: "Date",
    property: "now",
    message: 'Use clock.now() from "@/utils/clock" (#6150).',
  },
  {
    object: "performance",
    property: "now",
    message: 'Use clock.monotonic() from "@/utils/clock" (#6150).',
  },
];

const RAW_TIMER_MESSAGE =
  'Schedule through clock.setTimeout / clock.setInterval from "@/utils/clock" (#6150).';

/** `window.setTimeout(...)` and friends: the same raw timers, reached as properties. */
const RAW_TIMER_PROPERTIES = ["window", "globalThis", "self"].flatMap((object) =>
  ["setTimeout", "setInterval"].map((property) => ({
    object,
    property,
    message: RAW_TIMER_MESSAGE,
  }))
);

/** Bare `setTimeout(...)` / `setInterval(...)`. */
const RAW_TIMER_GLOBALS = ["setTimeout", "setInterval"].map((name) => ({
  name,
  message: RAW_TIMER_MESSAGE,
}));

/** The grandfathered raw-timer files and real-sleep tests (#6150); only ever shrink it. */
const CLOCK_BASELINE = JSON.parse(
  readFileSync(new URL("../scripts/internal/clock-baseline.json", import.meta.url), "utf8")
);

/** `new Promise((r) => setTimeout(r, n))`, with or without a block body or `window.`. */
const REAL_SLEEP_SYNTAX = [
  "NewExpression[callee.name='Promise'] > ArrowFunctionExpression CallExpression[callee.name='setTimeout']",
  "NewExpression[callee.name='Promise'] > ArrowFunctionExpression CallExpression[callee.property.name='setTimeout']",
].map((selector) => ({
  selector,
  message:
    "Real-time sleep in a test (#6150): use vi.useFakeTimers() + vi.advanceTimersByTimeAsync(ms), " +
    "or flushAsync() from app/src/test/flushAsync.ts to let pending work settle.",
}));

/**
 * Silent value-fallback policy (#4520): `.catch(() => null)` (or `undefined`,
 * `false`, `[]`, `{}`, …) turns a rejection into a default with no trace, so a
 * failed read looks identical to "nothing there". Log it in the handler, or use
 * withLoggedFallback(p, fallback, target, reason) from @/utils/loggedFallback.
 */
const SILENT_FALLBACK_CATCH = {
  selector:
    "CallExpression[callee.property.name='catch'] > ArrowFunctionExpression:matches([params.length=0], [params.0.name=/^_/]):matches([body.type='Literal'], [body.type='Identifier'][body.name='undefined'], [body.type='ArrayExpression'][body.elements.length=0], [body.type='ObjectExpression'][body.properties.length=0], [body.type='TSAsExpression'][body.expression.type='ObjectExpression'][body.expression.properties.length=0], [body.type='TSAsExpression'][body.expression.type='ArrayExpression'][body.expression.elements.length=0])",
  message:
    "Do not turn a rejection into a fallback value silently (#4520). Use withLoggedFallback(p, fallback, target, reason) from @/utils/loggedFallback, or log in the handler.",
};

/**
 * Ellipsis copy policy (#5379): user-facing text uses the single
 * ellipsis character "…", never three dots "...". The selectors cover the
 * places copy lives: JSX text, string/template literals inside a user-facing
 * JSX attribute (title, label, placeholder, aria-label, tooltip content, …),
 * the same keys in an object literal (menu items, native dialog titles), and
 * toast calls. Spread syntax is a node, not a string, so it never matches;
 * comments are not AST nodes; test files are exempt via the config below.
 */
const THREE_DOTS = "/\\.\\.\\./";
const ELLIPSIS_MESSAGE =
  'Use the ellipsis character "…" instead of three dots "..." in user-facing text (#5379).';
const DOTS_STRING = `:matches(Literal[value=${THREE_DOTS}], TemplateElement[value.raw=${THREE_DOTS}])`;
const ELLIPSIS_COPY = [
  { selector: `JSXText[value=${THREE_DOTS}]`, message: ELLIPSIS_MESSAGE },
  {
    selector: `JSXAttribute[name.name=/(^(title|label|placeholder|content|alt|description)|[Ll]abel|[Tt]itle|[Pp]laceholder)$/] ${DOTS_STRING}`,
    message: ELLIPSIS_MESSAGE,
  },
  {
    selector: `Property[key.name=/^(title|label|placeholder|description)$/] > ${DOTS_STRING}, Property[key.name=/^(title|label|placeholder|description)$/] > TemplateLiteral > TemplateElement[value.raw=${THREE_DOTS}]`,
    message: ELLIPSIS_MESSAGE,
  },
  {
    selector: `CallExpression:matches([callee.name='toast'], [callee.object.name='toast']) ${DOTS_STRING}`,
    message: ELLIPSIS_MESSAGE,
  },
];

/**
 * The shared `no-restricted-syntax` policies for production frontend code
 * (#4104, #4333, #4374). Kept in one list so a per-file override can reuse it.
 */
const RESTRICTED_SYNTAX = [
  {
    selector:
      "CallExpression[callee.name='String'][arguments.length=1][arguments.0.name=/^(e|err|error|ex|exc)$/]",
    message:
      'Use errorMessage(err) from @/utils/errorMessage — String() of a structured IPC error renders "[object Object]" (#4104).',
  },
  {
    // `${err}` has the same "[object Object]" failure as String(err).
    selector: "TemplateLiteral > Identifier[name=/^(e|err|error|ex|exc)$/]",
    message:
      'Interpolate errorMessage(err) from @/utils/errorMessage — "${err}" of a structured IPC error renders "[object Object]" (#4104).',
  },
  {
    // Silent-catch policy (#4333): `.catch(() => {})` swallows a rejection
    // with no trace. A comment-only body counts as empty too.
    selector:
      "CallExpression[callee.property.name='catch'] > :matches(ArrowFunctionExpression, FunctionExpression)[body.type='BlockStatement'][body.body.length=0]",
    message:
      'Do not swallow a rejection silently (#4333). Use fireAndForget(p, "<reason>") for best-effort work, or log/toast the error in the handler.',
  },
  {
    // Name sorting policy (#4374): raw localeCompare uses the
    // engine-default locale and no natural numeric ordering.
    selector: "CallExpression[callee.property.name='localeCompare']",
    message:
      "Sort names with compareNames from @/utils/locale — the shared UI-locale collator with natural number ordering (#4374).",
  },
  {
    // Date formatting policy (#4374): a bare toLocale*String()
    // (or one given `undefined`) uses the engine default — possibly "C".
    selector:
      "CallExpression[callee.property.name=/^toLocale(Date|Time)?String$/]:matches([arguments.length=0], [arguments.0.type='Identifier'][arguments.0.name='undefined'])",
    message:
      "Pass resolveUiLocale() or use the shared helpers in @/utils/formatters (formatAbsoluteTime, formatClockTime, …) (#4374).",
  },
  {
    // Shortcut-hint policy (#4374): a hand-built "Ctrl+X" /
    // "Cmd+X" hint goes stale on the other platform and ignores user
    // overrides. "Ctrl+Alt+Del" names a key sequence sent to a remote host.
    selector:
      "JSXAttribute[name.name=/^(title|aria-label|content)$/] :matches(Literal[value=/\\b(Ctrl|Cmd)\\+(?!Alt\\+Del)/], TemplateElement[value.raw=/\\b(Ctrl|Cmd)\\+(?!Alt\\+Del)/])",
    message:
      "Build shortcut hints with withActionAccelerator / getActionAccelerator from @/services/keybindings (#4374).",
  },
  ...ELLIPSIS_COPY,
];

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // A missing hook dependency is a stale-closure bug, so it fails the build
      // (#4370). A deliberate omission is suppressed on the line
      // with a one-line justification right above it; the hookDepsSuppressions
      // test enforces that.
      "react-hooks/exhaustive-deps": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    // Visual specs import `test` from ./visualTest, which checks every shot for
    // a failure toast and for a raw program error in a toast (#10070).
    files: ["tests/visual/**/*.spec.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@playwright/test",
              importNames: ["test"],
              message:
                "Import test from ./visualTest: it checks every shot for failure toasts (#10070).",
            },
          ],
        },
      ],
    },
  },
  {
    // A pointer parked at a fixed spot lands on whatever control sits there in
    // that window size, and its tooltip shows in the capture. The top-left
    // corner is the Connections button (#10079), the bottom-right corner the
    // notifications bell (#10091). parkPointer finds a spot with no hover target.
    files: ["tests/visual/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.property.name='move'][callee.object.property.name='mouse'][arguments.0.type='Literal'][arguments.1.type='Literal']",
          message:
            "A fixed spot can land on a hover target, e.g. the Connections button in the top-left corner. Use parkPointer(page) from ./parkPointer (#10079, #10091).",
        },
        {
          selector:
            "CallExpression[callee.property.name='move'][callee.object.property.name='mouse'][arguments.0.operator='-'][arguments.0.left.property.name='width'][arguments.0.right.value<48][arguments.1.operator='-'][arguments.1.left.property.name='height'][arguments.1.right.value<48]",
          message:
            "The bottom-right corner is the notifications bell, so its tooltip shows. Use parkPointer(page) from ./parkPointer (#10091).",
        },
      ],
    },
  },
  {
    // `app/src/types/generated/` is ts-rs output committed verbatim;
    // it is not written in the repo's lint/format style and is regenerated by
    // `cargo test`, so linting it would fight the generator.
    ignores: ["dist/", "app/src-tauri/", "coverage/", "app/src/types/generated/"],
  },
  {
    // Production frontend code: enforce the logging policy from .claude/CLAUDE.md —
    // debug output must go through `frontendLog` (→ LogViewer), never `console.*`,
    // which is invisible to users. This ratchet stops a new console.* silently
    // regressing after the migration removed the existing ones.
    files: ["app/src/**/*.{ts,tsx}"],
    rules: {
      "no-console": "error",
      // Silent-catch policy (#4333): an empty `catch {}` hides a failure from the
      // user and the Log Viewer. Log it (frontendLog / fireAndForget), surface it
      // (toast), or rethrow; a deliberately ignored error carries a comment saying why.
      "no-empty": ["error", { allowEmptyCatch: false }],
    },
  },
  {
    // Caught-error rendering policy (#4104). Tauri rejects a command error as a
    // structured `{ code, message }` envelope, not an `Error`, so `String(err)`
    // (or a bare `${err}` interpolation) renders it as "[object Object]" and hides the real failure. Use
    // `errorMessage()` from `@/utils/errorMessage` instead, which surfaces the
    // envelope's `message`. The helper itself is the one legitimate fallback.
    files: ["app/src/**/*.{ts,tsx}"],
    ignores: ["app/src/utils/errorMessage.ts", "app/src/**/*.test.{ts,tsx}", "app/src/test/**"],
    rules: {
      "no-restricted-syntax": ["error", ...RESTRICTED_SYNTAX, SILENT_FALLBACK_CATCH],
    },
  },
  {
    // Copy style policy (#5391): the mechanically checkable parts of
    // docs/copy-style.md — sentence case on buttons, dialog titles and labels,
    // "Close" to acknowledge, "Discard changes" to discard, US spelling, one
    // primary button per footer, Cancel first. Today's violations sit in
    // scripts/internal/copy-style-baseline.json; a new one fails the lint, and
    // fixing copy only deletes baseline entries (`... copy-style-baseline.mjs --prune`).
    files: ["app/src/**/*.{ts,tsx}"],
    ignores: ["app/src/**/*.test.{ts,tsx}", "app/src/test/**", "app/src/testbridge/**"],
    plugins: { copy: copyStylePlugin },
    rules: { "copy/copy-style": "error" },
  },
  {
    // The durable-log forwarder in frontendLog.ts must stay silent: logging its
    // own failure would recurse into the forwarder (#4520). Exempt only that
    // file from the silent value-fallback rule; every other policy still applies.
    files: ["app/src/utils/frontendLog.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...RESTRICTED_SYNTAX],
    },
  },
  {
    // Native file dialogs go through `@/services/nativeDialog` (#4122), the seam
    // where the test-bridge harness pre-programs a dialog's result. A direct
    // plugin import would bypass it and bring back an operator-only dialog in
    // the system tests. The wrapper itself is the one legitimate importer.
    // The fs / opener plugins are limited to what the capability grants (#3115).
    files: ["app/src/**/*.{ts,tsx}"],
    ignores: [
      "app/src/services/nativeDialog.ts",
      "app/src/components/ui/Toast/**",
      "app/src/**/*.test.{ts,tsx}",
      "app/src/test/**",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            // ui/Toast is the app's toast policy (errors persist until dismissed);
            // a direct sonner import bypasses it (#4333). The wrapper is exempt.
            {
              name: "sonner",
              message:
                'Use toast from "@/components/ui" — it applies the persist-errors policy (#4333).',
            },
            {
              name: "@tauri-apps/plugin-dialog",
              importNames: ["open", "save"],
              message:
                "Import open/save from @/services/nativeDialog so the test bridge can stub the dialog (#4122).",
            },
            // The capability grants the webview only the fs plugin's text
            // read/write — on dialog-picked paths — and no path opener (#3115).
            // Anything else would fail at runtime; local files go through the
            // backend's validated commands in @/services/api instead.
            {
              name: "@tauri-apps/plugin-fs",
              allowImportNames: ["readTextFile", "writeTextFile"],
              message:
                "Only readTextFile/writeTextFile on a native-dialog pick are granted (#3115); use the local_* commands in @/services/api.",
            },
            // No opener permission is granted at all (#3115, #7347): the
            // plugin starts the launcher with the app's environment, which
            // from an AppImage is the image's. Links and folders go through
            // the backend instead.
            {
              name: "@tauri-apps/plugin-opener",
              message:
                "The webview has no opener permission (#7347). Open a link with safeOpenExternal from @/utils/safeOpenExternal (or openExternalUrl from @/services/openExternalUrl); open a folder with localOpenFolder from @/services/api.",
            },
          ],
        },
      ],
    },
  },
  {
    // Import-cycle detection. A cycle makes module init order
    // depend on which file is imported first, which surfaces as `undefined`
    // bindings at startup. Only `no-cycle` is enabled — the rest of the
    // import-x ruleset is out of scope here. The TS resolver understands the
    // `@/*` path alias and `.ts`/`.tsx` extensions (see app/tsconfig.eslint.json for
    // why it does not point at app/tsconfig.json directly). `import type` edges are
    // erased at compile time, so import-x ignores them: only runtime cycles count.
    files: ["app/src/**/*.{ts,tsx}"],
    plugins: {
      "import-x": importX,
    },
    settings: {
      // Parser/extension settings from the plugin's TS preset: without them
      // import-x only follows `.js` files, so every `.ts`/`.tsx` edge is
      // dropped and no cycle is ever reported.
      "import-x/extensions": importX.flatConfigs.typescript.settings["import-x/extensions"],
      "import-x/parsers": importX.flatConfigs.typescript.settings["import-x/parsers"],
      "import-x/resolver-next": [
        createTypeScriptImportResolver({
          project: fileURLToPath(new URL("../app/tsconfig.eslint.json", import.meta.url)),
        }),
      ],
    },
    rules: {
      "import-x/no-cycle": ["error", { ignoreExternal: true }],
    },
  },
  {
    // Clipboard policy (#4327): navigator.clipboard rejects on
    // macOS/WKWebView when the window is not focused and silently drops the copy.
    // Use the Tauri clipboard plugin, which every copy action in the app shares.
    // Clock policy (#6150): time and timers go through the seam in @/utils/clock.
    files: ["app/src/**/*.{ts,tsx}"],
    ignores: ["app/src/**/*.test.{ts,tsx}", "app/src/test/**"],
    rules: {
      "no-restricted-properties": [
        "error",
        ...NAVIGATOR_PROPERTIES,
        ...CLOCK_PROPERTIES,
        ...RAW_TIMER_PROPERTIES,
      ],
      "no-restricted-globals": ["error", ...RAW_TIMER_GLOBALS],
    },
  },
  // Raw-timer ratchet (#6150): files that still call setTimeout/setInterval
  // directly. Only ever delete entries; app/src/test/clockLint.test.ts fails when
  // a listed file no longer needs its entry. The other policies still apply.
  // (ESLint rejects an empty `files`, hence the guard once the list is empty.)
  ...(CLOCK_BASELINE.rawTimers.length > 0
    ? [
        {
          files: CLOCK_BASELINE.rawTimers,
          rules: {
            "no-restricted-properties": ["error", ...NAVIGATOR_PROPERTIES, ...CLOCK_PROPERTIES],
            "no-restricted-globals": "off",
          },
        },
      ]
    : []),
  {
    // Real-sleep ratchet for tests (#6150): `await new Promise(r => setTimeout(r, n))`
    // waits on the wall clock, which a starved CI runner stretches into a flake.
    // Use fake timers (`vi.advanceTimersByTimeAsync`) or `flushAsync()` from
    // app/src/test/flushAsync.ts. Files in the baseline still sleep; only shrink it.
    files: ["app/src/**/*.test.{ts,tsx}", "app/src/test/**"],
    ignores: CLOCK_BASELINE.testSleeps,
    rules: {
      "no-restricted-syntax": ["error", ...REAL_SLEEP_SYNTAX],
    },
  },
  {
    // Tests, test harnesses, and the vitest setup are dev-only code that never
    // ships to users, so console.* is fine there — turn the ratchet back off.
    files: ["app/src/**/*.test.{ts,tsx}", "app/src/test/**"],
    rules: {
      "no-console": "off",
    },
  },
  {
    // Accessibility (#6155): jsx-a11y's recommended rules on the app's components.
    // The findings that predated it were burned down in #6190/#6239, so there is no
    // eslint-suppressions.json any more: every finding fails.
    files: ["app/src/**/*.tsx"],
    ignores: ["app/src/**/*.test.tsx", "app/src/test/**"],
    ...jsxA11y.flatConfigs.recommended,
    rules: {
      ...jsxA11y.flatConfigs.recommended.rules,
      // The shared primitives render the real control, so a label around one is
      // associated with it.
      "jsx-a11y/label-has-associated-control": [
        "error",
        {
          controlComponents: [
            "Checkbox",
            "Toggle",
            "Input",
            "NumberInput",
            "SearchInput",
            "Select",
            "Textarea",
          ],
          assert: "either",
          depth: 3,
        },
      ],
      // `role` on a component is a prop (EmptyState's `role={null}` drops its live
      // region); only check it on DOM elements.
      "jsx-a11y/aria-role": ["error", { ignoreNonDOM: true }],
      // A dialog moves the focus to its first field on purpose (Modal, #5550): that
      // is where the user types next, and the dialog is announced with it.
      "jsx-a11y/no-autofocus": "off",
    },
  }
);
