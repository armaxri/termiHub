// First: must run before anything imports an xterm addon.
import "./bufferPool";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { cancelDebouncedWrites } from "@/utils/debouncedWrites";
import { resetHiddenSets } from "@/utils/hiddenItems";
import { dropPendingDeletes } from "@/utils/pendingDeleteDrops";
import { clearEditorBuffers } from "@/utils/editorBufferRegistry";
import { toHaveNoViolations } from "jest-axe";
import { installConsoleGuard } from "./consoleGuard";
import { installLazyImportGuard } from "./lazyImportGuard";

// Register the jest-axe accessibility matcher globally so any test can assert
// `expect(await checkA11y()).toHaveNoViolations()`. The
// audit helper + the "how to add an a11y test" pattern live in `app/src/test/axe.ts`.
// The matcher is framework-agnostic (a plain `{ pass, message }` result), so it
// plugs straight into Vitest's `expect.extend`.
expect.extend(toHaveNoViolations);

// Tell React this is an act()-aware test environment. The component tests drive
// React directly (`createRoot` + `act` from "react"); there is no
// @testing-library/react, which would otherwise set this flag. Without it every
// state update flushed inside `act()` logs "The current testing environment is
// not configured to support act(...)" with a component stack: that warning alone
// was ~985 MB of stderr per run and bloated the Windows CI log (#3356). With the
// flag set, React instead reports the real problem (an update NOT wrapped in
// act), which the console guard below turns into a test failure.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Fail on environment-misconfiguration warnings and on any test file whose
// console output exceeds a per-file budget, so the log cannot silently regrow.
installConsoleGuard();

// Fail any test that ends while a React.lazy import is still loading: such a
// stray import corrupts the coverage report of the lazily imported module
// (#5358, #5370). The mock wraps `lazy` so the guard can see each import; the
// rest of React is the real module.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("react") & { default: typeof import("react") }
  >();
  const { createTrackedLazy } = await import("./lazyImportGuard");
  const lazy = createTrackedLazy(actual.lazy);
  return { ...actual, lazy, default: { ...actual.default, lazy } };
});
installLazyImportGuard();

// Writes debounced by the store (the layout, the last session) belong to the test
// that started them: one that fires after it, its mocks gone, fails another (#6094).
afterEach(() => cancelDebouncedWrites());
// A delete a test left inside its Undo window must not hide items in the next,
// nor commit into the next test's store when its real-time window ends there.
afterEach(() => {
  dropPendingDeletes();
  resetHiddenSets();
});
// An editor whose tab is still in the store stashes its unsaved state when it
// unmounts (#9227); tests reuse tab ids, so no stash may reach the next test.
beforeEach(() => clearEditorBuffers());
afterEach(() => clearEditorBuffers());
// A section a test opened or closed must not stay so in the next (#7904).
// Imported late, so the setup itself does not load React ahead of a test's mocks.
afterEach(async () => {
  const { useSidebarSections } = await import("@/components/Sidebar/sidebarSections");
  useSidebarSections.setState({ choices: {} });
});

declare module "vitest" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- must mirror Vitest's own `Assertion<T = any>` signature for declaration merging.
  interface Assertion<T = any> {
    toHaveNoViolations(): T;
  }
  interface AsymmetricMatchersContaining {
    toHaveNoViolations(): void;
  }
}

// jsdom omits several DOM APIs that Radix primitives (Tooltip, Select) touch when
// they measure, portal, or probe pointer capture. These shims are global,
// environment-level, and idempotent — each is installed only when jsdom lacks a
// real implementation, so they never clobber a genuine one. Centralizing them here
// lets every component test mount Radix-backed UI without repeating the block.
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (!("ResizeObserver" in globalThis)) {
  (globalThis as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver =
    ResizeObserverStub;
}
// `Element` is absent in the node test environment (e.g. WebSocket bridge tests),
// so guard the DOM-only shims — they only matter for jsdom component tests anyway.
if (typeof Element !== "undefined") {
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }

  // jsdom does not implement `window.matchMedia`. uPlot (the monitoring/latency
  // charts) calls it at *module load* to pick a pixel ratio, and the theme
  // engine reads `prefers-color-scheme` through it — so a test that mounts any
  // chart-bearing UI (or the whole App shell) blows up on import without this.
  // Return an inert, listener-shaped MediaQueryList so callers can subscribe
  // without effect. Idempotent: only installed when jsdom lacks it, so tests
  // that stub their own matchMedia (e.g. themes/engine.test.ts) still win.
  if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
    window.matchMedia = (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList;
  }
}

// Mock monaco-editor so tests don't need a browser environment.
// NOTE: the hard-coded `getLanguages()` list below includes termiHub's built-in
// custom languages (cmake, toml, nginx, nix). It is kept in sync with the real
// registration by `monacoCustomLanguages.setup-sync.test.ts` —
// if you add/remove a built-in language in `utils/monacoCustomLanguages.ts`,
// update this list too or that guard test will fail.
vi.mock("monaco-editor", () => ({
  editor: {
    setTheme: vi.fn(),
    registerLinkOpener: vi.fn(),
  },
  languages: {
    getLanguages: vi.fn(() => [
      { id: "plaintext", aliases: ["Plain Text"] },
      { id: "javascript", aliases: ["JavaScript"] },
      { id: "typescript", aliases: ["TypeScript"] },
      { id: "json", aliases: ["JSON"] },
      { id: "python", aliases: ["Python"] },
      { id: "shell", aliases: ["Shell Script"] },
      { id: "ini", aliases: ["Ini"] },
      { id: "yaml", aliases: ["YAML"] },
      { id: "xml", aliases: ["XML"] },
      { id: "dockerfile", aliases: ["Dockerfile"] },
      { id: "makefile", aliases: ["Makefile"] },
      { id: "cmake", aliases: ["CMake"] },
      { id: "toml", aliases: ["TOML"] },
      { id: "nginx", aliases: ["Nginx"] },
      { id: "nix", aliases: ["Nix"] },
      { id: "ruby", aliases: ["Ruby"] },
      { id: "java", aliases: ["Java"] },
      { id: "cpp", aliases: ["C++"] },
      { id: "rust", aliases: ["Rust"] },
      { id: "go", aliases: ["Go"] },
      { id: "html", aliases: ["HTML"] },
      { id: "css", aliases: ["CSS"] },
      { id: "hcl", aliases: ["HCL"] },
    ]),
    register: vi.fn(),
    setMonarchTokensProvider: vi.fn(),
    setLanguageConfiguration: vi.fn(),
  },
}));

// Mock shiki and @shikijs/monaco to avoid WASM loading in tests.
vi.mock("shiki", () => ({
  createHighlighter: vi.fn().mockResolvedValue({
    loadLanguage: vi.fn().mockResolvedValue(undefined),
  }),
  bundledLanguages: {
    astro: vi.fn(),
    svelte: vi.fn(),
    zig: vi.fn(),
  },
  bundledLanguagesInfo: [
    { id: "astro", name: "Astro" },
    { id: "svelte", name: "Svelte" },
    { id: "zig", name: "Zig" },
    { id: "cmake", name: "CMake" },
    { id: "toml", name: "TOML" },
    { id: "nginx", name: "Nginx" },
    { id: "nix", name: "Nix" },
    { id: "lua", name: "Lua" },
  ],
}));

vi.mock("@shikijs/monaco", () => ({
  shikiToMonaco: vi.fn(),
}));

// Mock Tauri core API to prevent import errors when modules load
// `invoke` is a plain `vi.fn()` behind a wrapper that folds a successful
// `save_settings` into the settings region double, as the backend does (#7337).
vi.mock("@tauri-apps/api/core", async () => {
  const { foldingInvoke } = await import("./savedSettingsFold");
  return { invoke: foldingInvoke(vi.fn()) };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: vi.fn(() => ({
    label: "main",
    onFocusChanged: vi.fn(() => Promise.resolve(() => {})),
    onCloseRequested: vi.fn(() => Promise.resolve(() => {})),
    onDragDropEvent: vi.fn(() => Promise.resolve(() => {})),
    setSize: vi.fn(() => Promise.resolve()),
    destroy: vi.fn(() => Promise.resolve()),
    requestUserAttention: vi.fn(() => Promise.resolve()),
  })),
  UserAttentionType: { Critical: 1, Informational: 2 },
  LogicalSize: class {
    constructor(
      public width: number,
      public height: number
    ) {}
  },
  availableMonitors: vi.fn(() => Promise.resolve([])),
  primaryMonitor: vi.fn(() => Promise.resolve(null)),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: vi.fn().mockResolvedValue(""),
  writeText: vi.fn().mockResolvedValue(undefined),
}));

// External links leave the app through one helper (#7347); no test opens one.
vi.mock("@/services/openExternalUrl", () => ({
  openExternalUrl: vi.fn().mockResolvedValue(undefined),
}));
