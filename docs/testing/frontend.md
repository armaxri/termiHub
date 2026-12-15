# Frontend tests (Vitest)

Component and unit tests for the React frontend run under
[Vitest](https://vitest.dev/) in jsdom (`app/vitest.config.ts`, setup file
`app/src/test/setup.ts`). Tests sit next to the code as `*.test.ts` / `*.test.tsx`.

```bash
pnpm exec vitest run --maxWorkers=2 app/src/components/TransferQueue  # one area
pnpm test                 # the whole suite (slow and memory-hungry locally)
pnpm test:watch           # watch mode while you work
pnpm test:coverage        # whole suite with coverage and the vitest floors
```

Prefer a scoped run with `--maxWorkers=2` on a laptop; CI runs the full suite
in the sharded _Frontend Tests_ jobs and checks the coverage floors once in
their merge job.

## Writing a component test

Component tests render with React directly: `createRoot` from
`react-dom/client` and `act` from `"react"`, into a container appended to
`document.body`. Backend calls are mocked at the service layer
(`vi.mock("@/services/api", …)`) or, for stateful flows, with the typed fake
backend described in [Mock external dependencies](best-practices.md#5-mock-external-dependencies).
Shared harnesses for the bigger surfaces (connections, file browser, transfers,
layout and settings regions, xterm) live in `app/src/test/`; reuse one before
writing a new mock. See any `*.test.tsx` next to a component, for example
`app/src/components/TransferQueue/revealDownload.test.tsx`, for the pattern.

## Accessibility (a11y) regression net

Component tests double as an **automated accessibility net**: `jest-axe` + `axe-core`
run the [axe](https://github.com/dequelabs/axe-core) rule set against a rendered
component under jsdom and fail when a role, accessible name, `aria-*`, or invalid-attribute
regression appears. The matcher (`toHaveNoViolations`) is registered globally in
`app/src/test/setup.ts`; the shared helper lives in `app/src/test/axe.ts`.

Add an a11y test alongside a component's other tests — render it, then assert zero
violations:

```tsx
import { checkA11y } from "@/test/axe";

it("has no a11y violations", async () => {
  act(() => root.render(<MyComponent aria-label="…" />));
  expect(await checkA11y()).toHaveNoViolations();
});
```

`checkA11y()` audits `document.body` by default, which also covers Radix content that
portals out of the render container (Modal, Select, dialogs). It disables only the
page-scope landmark/heading rules (`region`, `landmark-one-main`, `page-has-heading-one`),
which don't apply to a component rendered in isolation; every content rule stays on.
`color-contrast` needs layout jsdom lacks, so axe reports it as _incomplete_ (never a false
violation). The seed covers the shared `ui/` primitives plus key dialogs
(`ShortcutsOverlay`, `TrustPrompt`) — extend it as components change. **Real violations
must be fixed, never suppressed**: if one is too large to fix in scope, leave that component
out of the net and file a `Ready2Implement` follow-up rather than shipping a red suite.

## Lazy-import guard

A test that ends while a `React.lazy` import is still loading corrupts the
coverage report of the lazily imported module. V8 reports the half-loaded module
with `startOffset` 0, and when `@vitest/coverage-v8` reads that entry last, every
range in the file shifts by the module-wrapper length.

`app/src/test/lazyImportGuard.ts` (installed from the setup file, which wraps
`React.lazy` through `vi.mock("react")`) prevents this. After each test and each
test file, it waits for any lazy import still in flight and then **fails** the
test, naming the module. To fix a flagged test, stub the lazy surface with
`vi.mock` when the test does not need it, or await what the lazy component
renders when it does.

## Console output guard and `act()`

Component tests drive React directly (`createRoot` + `act` from `"react"`).
`app/src/test/setup.ts` sets `IS_REACT_ACT_ENVIRONMENT = true` once for the whole suite;
do not toggle it per file. Without it every test logs a "not configured to
support act(...)" warning, enough to grow the CI log by gigabytes.

`app/src/test/consoleGuard.ts` (installed from the setup file) keeps the log from
regrowing:

- a test **fails** if it logs an environment-misconfiguration warning (the
  act-environment warning above);
- a test **file fails** when its combined console output exceeds a per-file
  budget (96 KiB). A budget rather than zero-tolerance, because React's
  "update … not wrapped in act(...)" warning is timing-dependent and a strict
  check would flake on a loaded Windows runner.

The suite prints no "not wrapped in act(...)" warnings. When checking
for them, run vitest with `--reporter=default`: when vitest detects a coding
agent (for example `AI_AGENT` or `CLAUDECODE` is set) it picks a reporter that
hides console output from passing tests, so a plain `pnpm exec vitest run <file>`
can show zero warnings for a file that does emit them.

Output a test silences on purpose (`vi.spyOn(console, "error").mockImplementation(…)`)
is not counted. When a file goes over budget, rerun it with
`TERMIHUB_TEST_CONSOLE_TRACE=1` to append the JavaScript stack to every console
call. For an "update … not wrapped in act(...)" warning, that stack names the
promise, timer, or subscription that updated state after `act()` returned. The
usual fixes are:

- mount inside `await act(async () => root.render(…))` followed by `await flushAsync()`
  (from `app/src/test/flushAsync.ts`) so mount-time async work (region subscriptions,
  fetches) settles inside `act`;
- resolve a test-controlled deferred promise inside `act`, not after the last assertion;
- wrap store updates (`useAppStore.setState`) and dispatched DOM events that
  re-render a mounted component in `act`.

Locally, vitest hides console output of passing tests when it detects an AI agent
(`AI_AGENT`, `CLAUDECODE`); use `--reporter=default` to see what CI prints.

## Test ids (`data-testid`)

**Critical**: Add `data-testid` attributes to all interactive elements!

### In React components

```tsx
// Good
<button
  data-testid="new-connection-btn"
  onClick={handleNewConnection}
>
  New Connection
</button>

// Better (dynamic IDs)
<div data-testid={`connection-${connection.id}`}>
  {connection.name}
</div>

// Best (multiple selectors)
<input
  data-testid="ssh-host-input"
  aria-label="SSH Host"
  name="host"
  type="text"
/>
```

### Naming convention

```text
data-testid="<component>-<element>-<action>"

Examples:
- terminal-tab-close
- connection-list-item
- settings-ssh-host-input
- file-browser-upload-btn
```

System / E2E tests are not a `package.json` script: they run through the Python
bridge harness via `./scripts/test-system-py.sh` (see
[System tests](system-harness.md)). The rendered visual checks are
`pnpm test:visual` (see [Rendered visual checks](visual.md)).

## VS Code integration

Install the recommended VS Code extensions (already configured in `.vscode/extensions.json`):

- **Vitest**: Run and debug tests from the editor with inline results
- **Test Explorer UI**: Visual test tree in the sidebar
