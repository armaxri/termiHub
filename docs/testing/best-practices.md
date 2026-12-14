# Testing best practices

## 1. Test Pyramid

```text
        /\
       /  \     Few E2E tests (slow, expensive)
      /____\
     /      \   More integration tests
    /________\
   /          \ Many unit tests (fast, cheap)
  /____________\
```

**Ratio**: ~70% Unit, ~20% Integration, ~10% E2E

## 2. Test Naming

```javascript
// Good
it("should create local bash terminal when user clicks new connection");

// Bad
it("test1");
```

## 3. AAA Pattern (Arrange, Act, Assert)

```javascript
it("should send terminal input to backend", async () => {
  // Arrange
  const terminal = render(<Terminal sessionId="123" />);
  const input = "echo test";

  // Act
  await userEvent.type(terminal, input);

  // Assert
  expect(mockBackend.sendInput).toHaveBeenCalledWith(input);
});
```

## 4. Isolate Tests

- Each test should be independent
- Clean up after tests (close connections, clear state)
- Use beforeEach/afterEach hooks

## 5. Mock External Dependencies

```typescript
// Mock Tauri APIs
vi.mock("@tauri-apps/api/tauri", () => ({
  invoke: vi.fn(),
}));

// Mock file system
vi.mock("@tauri-apps/api/fs", () => ({
  readTextFile: vi.fn().mockResolvedValue("mock content"),
}));
```

### A typed fake backend instead of string-matched `invoke` mocks

Do not mock `invoke` with `if (cmd === "local_stat")` branches: a renamed or
retyped command keeps such a test green. Use `fakeBackend()` from
`src/test/fakeBackend.ts`. Its handlers are keyed by the generated `Commands`
map (`src/types/commands.generated.ts`): each one receives the arguments the
frontend sends and must return the result type it reads.

```typescript
const backend = fakeBackend({
  local_stat: ({ path }) => fileEntry(path),
  local_read_file: () => "contents",
});
// …
expect(backend.callsTo("local_read_file")).toEqual([{ path: "/a.txt" }]);
```

A command without a handler rejects and fails the test when it finishes, so a
test lists every command its code reaches; put what a component asks on mount in
one shared object and spread it (`CONNECTION_EDITOR_MOUNT` in
`src/test/connectionEditorBackend.ts`, `FILE_BROWSER_MOUNT` in
`src/test/fileBrowserBackend.ts`). `backend.handle({ … })` adds or replaces
handlers mid-test, and `backend.clearCalls()` forgets the calls so far.

The map is generated from every production `invoke` call by
`node scripts/internal/gen-command-types.mjs`. Run it after adding, renaming or
retyping an `invoke`; `scripts/check.sh`, the Code Quality job and
`gen-command-types.test.mjs` fail while it is stale.

### IPC wire-contract fixtures

A hand-typed `invoke` response only proves the frontend handles what the test
author _thinks_ the backend sends. For the main IPC wrappers, use the golden
JSON in `src/test/fixtures/wire/` instead. The `ipc_wire_fixtures` Rust test
(`src-tauri/src/ipc_wire_fixtures.rs`) serializes the real DTOs into those
files. `src/services/wireContract.test.ts` feeds them to the wrappers and pins
the output: null vs absent keys, enum strings, numbers and flattened maps.

After a serde change to one of those DTOs, regenerate the fixtures and commit
them:

```bash
cargo test -p termihub --lib ipc_wire_fixtures
```

The `code-quality` CI job fails if the fixtures are stale. A regenerated
fixture that changes the wire shape then fails the frontend suite until the
frontend handles the new shape.

The same test writes `tests/visual/harness/builtinConnectionTypes.json`, the
built-in connection types the visual harness's connection editor captures
render. It comes from the desktop registry, so a backend schema change
regenerates it and the same CI gate fails until it is committed. The local
shell list and the WSL distributions (WSL registers only on Windows) use fixed
inputs, so every platform generates the same file.

## 6. Component-test timeout

The global Vitest `testTimeout` is raised to **15000ms** in `vitest.config.ts`
(the default is 5000ms). The React-DOM `createRoot` component tests are otherwise
instant — immediately-resolving mocks, no real timers — but the `windows-latest`
CI runner has been observed spending 240s+ on environment setup alone, starving
those tests enough to trip the 5s default (originally seen in
`HttpMonitorPanel.race.test.tsx`). The larger budget absorbs that runner jitter
without masking genuine hangs. If a test legitimately needs to run longer, prefer
a per-`it` override (`it("…", async () => { … }, 30000)`) over lowering the global.

## 7. Time and timers: the clock seam and fake timers

Frontend code reads the time and schedules timers through one seam,
`clock` from `src/utils/clock.ts`: `clock.now()` instead of `Date.now()`,
`clock.monotonic()` instead of `performance.now()`, and
`clock.setTimeout` / `clock.setInterval` (with the matching `clear*`) instead
of the raw timers. The default clock looks the globals up at call time, so
`vi.useFakeTimers()`, `vi.setSystemTime()` and `vi.spyOn(Date, "now")` keep
working. A test that needs a scripted clock installs one with
`installClock({ now: () => 1_000 })` and calls the returned restore function
in `afterEach`.

Tests do not wait on the wall clock. Instead of
`await new Promise((r) => setTimeout(r, 50))`, turn on `vi.useFakeTimers()` in
`beforeEach` (and `vi.useRealTimers()` in `afterEach`) and advance virtual time
with `await vi.advanceTimersByTimeAsync(ms)`; `vi.waitFor` advances fake timers
while it polls. To let pending promises settle without any timer, use
`flushAsync()` / `flushMacrotask()` from `src/test/flushAsync.ts`.

ESLint enforces both: it rejects the raw clock and timers in production code
and the `new Promise(… setTimeout …)` sleep in tests. Files that still do
either are grandfathered in `scripts/internal/clock-baseline.json`. The list
only shrinks: `src/test/clockLint.test.ts` fails when a listed file no longer
needs its entry, so delete the entry in the same change that migrates the file.
