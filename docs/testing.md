# Testing

termiHub is tested in layers, from fast unit tests that gate every pull request
to nightly lanes that drive the real app on Linux, macOS and Windows. This page
says where each layer lives and how to run it. Each layer has its own page under
[`docs/testing/`](testing/).

```text
┌───────────────────────────────────────────────────┐
│  Manual / guided-manual grades (release gate)     │  real OS UI, hardware, taste
├───────────────────────────────────────────────────┤
│  Product run (on demand, weekly in CI)            │  every feature, screenshots
├───────────────────────────────────────────────────┤
│  System tests (Python bridge harness, nightly)     │  the real app, all three OSes
├───────────────────────────────────────────────────┤
│  Integration tests (Rust + Docker fixtures)       │  backends against real servers
├───────────────────────────────────────────────────┤
│  Unit + component tests (cargo, Vitest)           │  every PR
│  Rendered visual checks (Playwright)              │  post-merge
└───────────────────────────────────────────────────┘
```

## Test layers

| Layer                        | Run it locally                                                               | Where it runs in CI                                    | Guide                                                          |
| ---------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------- |
| Rust unit + integration      | `cargo test -p <crate>`                                                      | _Run Tests_ (Code Quality), per PR touching Rust       | [Rust tests](testing/rust.md)                                  |
| Frontend unit + component    | `pnpm vitest run --maxWorkers=2 <path>`                                      | _Frontend Tests_ shards, per PR touching the frontend  | [Frontend tests](testing/frontend.md)                          |
| Rendered visual checks       | `pnpm test:visual`                                                           | _Rendered Visual Checks_, post-merge                   | [Rendered visual checks](testing/visual.md)                    |
| Docker integration fixtures  | `docker compose -f tests/docker/docker-compose.yml up -d`, then `cargo test` | `integration-fixtures.yml`, nightly and post-merge     | [Docker integration fixtures](testing/integration-fixtures.md) |
| System tests (bridge)        | `./scripts/test-system-py.sh -k <name>`                                      | `system-integration.yml`, nightly on three OSes        | [System tests](testing/system-harness.md)                      |
| Native OS lanes              | per lane, see the page                                                       | native sshd, Windows SSH host, WSL, OS input, keychain | [Native OS lanes and grades](testing/native-lanes.md)          |
| Post-merge smoke             | `./tests/system/pytest.sh -m "integration and smoke"`                        | `post-merge-smoke.yml`, after each merge               | [CI lanes and gates](testing/ci.md#post-merge-smoke)           |
| Stress repeat                | `python -m termihub_harness.stress_repeat run …`                             | `stress-repeat.yml`, dispatch only                     | [CI lanes and gates](testing/ci.md#stress-repeat)              |
| Product run                  | `./scripts/internal/product-run.sh`                                          | `product-run.yml`, weekly; Windows per release         | [Product run](testing/product-run.md)                          |
| Coverage                     | `./scripts/coverage.sh`                                                      | `coverage.yml`, nightly                                | [Coverage](testing/coverage.md)                                |
| Performance + plugin sandbox | `./tests/system/pytest.sh tests/test_performance.py`                         | `plugin-sandbox-nightly.yml`, nightly                  | [Performance](testing/performance.md)                          |
| Release smoke                | `./scripts/smoke-test.sh`                                                    | release install smokes                                 | [Smoke tests](testing/smoke.md)                                |
| Manual / guided-manual       | `./tests/system/pytest.sh --manual -s`                                       | none: the release gate                                 | [Manual tests](testing/manual.md)                              |

## All pages

- [Rust tests](testing/rust.md): running per crate, how CI splits and shards
  the Rust suite, and the inventory of every `#[ignore]` and what runs it.
- [Frontend tests](testing/frontend.md): Vitest, the accessibility net, the
  lazy-import and console guards, test ids.
- [Testing best practices](testing/best-practices.md): naming, isolation, the
  typed fake backend, IPC wire-contract fixtures and the clock seam.
- [Rendered visual checks](testing/visual.md): the Playwright layout checks and
  their allowlist.
- [System tests](testing/system-harness.md): the Python bridge harness,
  deadlines and timing, cross-platform shells, the display-backed runner.
- [Docker integration fixtures](testing/integration-fixtures.md): the
  container fleet, test suites, skip behaviour and the agent test hooks.
- [Parallel test isolation](testing/parallel-isolation.md): running several
  checkouts' tests side by side with `dev.local.json`.
- [CI lanes and gates](testing/ci.md): the per-PR and nightly lanes, skip and
  rerun budgets, stress repeat, crash guard, JS error and egress gates.
- [Native OS lanes and grades](testing/native-lanes.md): the native sshd
  fixture, the Windows SSH host, polkit, the OS keychain, real OS input and file
  drops, WSL and the update rehearsal.
- [Coverage](testing/coverage.md): the unified report, the ratchet and the
  nightly integration and harness overlays.
- [Performance and plugin-sandbox tests](testing/performance.md).
- [Product run](testing/product-run.md): the on-demand full product run and
  its UI review loop.
- [Smoke tests](testing/smoke.md): the post-build smoke script and the release
  install smokes.
- [Manual and guided-manual tests](testing/manual.md): the release-gating
  checklist and the grades that need a person.

## Accessibility scans

Two layers run axe, each for what the other cannot see:

- **One component, in jsdom:** `jest-axe` in the component's Vitest tests
  ([Frontend → Accessibility](testing/frontend.md#accessibility-a11y-regression-net)).
  It checks roles, names and `aria-*` of the component alone.
- **The composed app, in Chromium:** `tests/visual/a11yScan.spec.ts` runs
  `@axe-core/playwright` (WCAG 2.0 A/AA, 2.1 AA, 2.2 AA) over the main window,
  a split of tabs, the command palette, every Settings page, a connection
  editor and the confirm dialogs, in dark and light. It finds what only shows
  when components are combined (a button inside a tree, clashing ids) and
  the rules that need layout: `color-contrast` and `target-size`.

Known failures are listed in `tests/visual/a11yScanBaseline.json`, one entry
per rule and element, each with the issue that tracks it. A violation that
is not listed fails the run, and the message prints the entry. Fix the cause
when you can; list it only with an issue filed. When a fix lands, delete its
entries. To see every finding, listed or not, run
`A11Y_SCAN_REPORT=/tmp/axe.jsonl pnpm test:visual a11yScan --workers=1`.

## Rules that apply everywhere

- **Automate where possible.** A check stays manual only when no script can
  reach it; then it is a guided-manual pytest, never prose.
- **Every skip and every `#[ignore]` names what runs the test**, and the
  allowlists and inventories that enforce this are checked in CI.
- **Never run a bare `pnpm tauri dev` side by side with another checkout**
  unless `dev.local.json` gives it its own ports; see
  [Parallel test isolation](testing/parallel-isolation.md).
- **Real shells in local tests use a scratch `HOME`.** Tests that start
  bash, zsh, fish, PowerShell or an sshd set `HOME`, `XDG_*` and `HISTFILE` to a
  scratch directory, so nothing touches your own history or dotfiles.

## Related documentation

- [Contributing](contributing.md): development setup, building, workflow,
  coding standards and performance profiling
- [Test bridge protocol](testing/test-bridge.md): how the Python harness drives the app
- [tests/system/README.md](../tests/system/README.md): the system-test harness
  guide
- [tests/docker/README.md](../tests/docker/README.md): the Docker fixture fleet
- [Vitest](https://vitest.dev/), [React Testing Library](https://testing-library.com/react)
