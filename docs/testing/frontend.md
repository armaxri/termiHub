# Frontend tests (Vitest)

**What it does**: Tests React components with backend integration
**Use for**: Terminal component, connection settings, file browser

## Setup (Vitest + React Testing Library)

```bash
npm install --save-dev \
  vitest \
  @testing-library/react \
  @testing-library/user-event \
  @testing-library/jest-dom \
  @vitest/ui
```

## Example Component Test

```typescript
// src/components/Terminal/Terminal.test.tsx
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Terminal } from './Terminal';
import { mockIPC } from '@tauri-apps/api/mocks';

describe('Terminal Component', () => {
  beforeEach(() => {
    // Mock Tauri IPC
    mockIPC((cmd, args) => {
      if (cmd === 'create_terminal') {
        return Promise.resolve('session-123');
      }
      if (cmd === 'send_input') {
        return Promise.resolve();
      }
      return Promise.reject('Unknown command');
    });
  });

  it('renders terminal and accepts input', async () => {
    render(<Terminal sessionId="test-session" />);

    const terminal = screen.getByTestId('terminal-viewport');
    expect(terminal).toBeInTheDocument();

    // Simulate typing
    await userEvent.type(terminal, 'ls -la{Enter}');

    // Verify input was sent to backend
    await waitFor(() => {
      expect(mockIPC).toHaveBeenCalledWith('send_input', {
        sessionId: 'test-session',
        data: expect.stringContaining('ls -la')
      });
    });
  });

  it('handles terminal resize correctly', async () => {
    const { container } = render(<Terminal sessionId="test-session" />);

    // Simulate window resize
    window.innerWidth = 1920;
    window.innerHeight = 1080;
    window.dispatchEvent(new Event('resize'));

    await waitFor(() => {
      const terminal = container.querySelector('.xterm-viewport');
      expect(terminal).toHaveStyle({ width: '100%' });
    });
  });
});
```

## Running Component Tests

```bash
# Run all component tests
pnpm test

# Watch mode (during development)
pnpm test:watch

# With UI (visual test runner)
pnpm test:ui

# Coverage report
pnpm test:coverage
```

## Accessibility (a11y) regression net

Component tests double as an **automated accessibility net**: `jest-axe` + `axe-core`
run the [axe](https://github.com/dequelabs/axe-core) rule set against a rendered
component under jsdom and fail when a role, accessible name, `aria-*`, or invalid-attribute
regression appears. The matcher (`toHaveNoViolations`) is registered globally in
`src/test/setup.ts`; the shared helper lives in `src/test/axe.ts`.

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

`src/test/lazyImportGuard.ts` (installed from the setup file, which wraps
`React.lazy` through `vi.mock("react")`) prevents this. After each test and each
test file, it waits for any lazy import still in flight and then **fails** the
test, naming the module. To fix a flagged test, stub the lazy surface with
`vi.mock` when the test does not need it, or await what the lazy component
renders when it does.

## Console output guard and `act()`

Component tests drive React directly (`createRoot` + `act` from `"react"`).
`src/test/setup.ts` sets `IS_REACT_ACT_ENVIRONMENT = true` once for the whole suite;
do not toggle it per file. Before #3356 the flag was unset, and the resulting
"not configured to support act(...)" warnings (~1 GB of stderr per run) pushed the
Windows `Run Tests` CI log past 900 MB.

`src/test/consoleGuard.ts` (installed from the setup file) keeps the log from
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
  (from `src/test/flushAsync.ts`) so mount-time async work (region subscriptions,
  fetches) settles inside `act`;
- resolve a test-controlled deferred promise inside `act`, not after the last assertion;
- wrap store updates (`useAppStore.setState`) and dispatched DOM events that
  re-render a mounted component in `act`.

Locally, vitest hides console output of passing tests when it detects an AI agent
(`AI_AGENT`, `CLAUDECODE`); use `--reporter=default` to see what CI prints.

## Accessibility Testing

```javascript
import { axe, toHaveNoViolations } from "jest-axe";
expect.extend(toHaveNoViolations);

it("should have no accessibility violations", async () => {
  const { container } = render(<Terminal />);
  const results = await axe(container);
  expect(results).toHaveNoViolations();
});
```

## Test Data Attributes

**Critical**: Add `data-testid` attributes to all interactive elements!

### In React Components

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

### Naming Convention

```text
data-testid="<component>-<element>-<action>"

Examples:
- terminal-tab-close
- connection-list-item
- settings-ssh-host-input
- file-browser-upload-btn
```

## Test Scripts for package.json

```json
{
  "scripts": {
    "test": "vitest run",
    "test:watch": "vitest",
    "test:ui": "vitest --ui",
    "test:coverage": "vitest run --coverage",
    "test:visual": "playwright test -c tests/visual/playwright.config.ts"
  }
}
```

System / E2E tests are not a `package.json` script — they run through the Python
bridge harness via `./scripts/test-system-py.sh` (see
[tests/system/README.md](../../tests/system/README.md)).

## Vitest UI

```bash
pnpm test:ui
```

Opens interactive test runner in browser with:

- Live test results
- Component inspection
- Coverage visualization

## VS Code Integration

Install the recommended VS Code extensions (already configured in `.vscode/extensions.json`):

- **Vitest**: Run and debug tests from the editor with inline results
- **Test Explorer UI**: Visual test tree in the sidebar
