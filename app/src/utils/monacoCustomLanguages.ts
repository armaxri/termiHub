/**
 * Custom Monaco Editor language support for languages not shipped with monaco-editor.
 *
 * TextMate grammars are sourced from shiki's bundled `tm-grammars` package, which
 * re-distributes the same grammars VS Code uses. The grammars are wired into Monaco
 * via `@shikijs/monaco`, which implements Monaco's `ITokensProvider` interface on
 * top of the vscode-textmate engine.
 *
 * Built-in languages (always loaded):
 *  - cmake  (.cmake, CMakeLists.txt)
 *  - toml   (.toml)
 *  - nginx  (nginx.conf)
 *  - nix    (.nix)
 *
 * Additional language packages can be installed by the user via Settings → Editor →
 * Language Packages. Call `registerAdditionalLanguagePackages(ids)` after settings load.
 *
 * Custom TextMate grammars (user's own `.tmLanguage.json` files) can be registered via
 * `registerCustomGrammars(grammars)`.
 *
 * Call `registerCustomMonacoLanguages()` once at application startup. It returns a
 * Promise that resolves once Shiki has loaded all grammars and registered the token
 * providers with Monaco. Editors created before the Promise resolves will briefly
 * show uncoloured text and switch to highlighted once it completes.
 */

// Before any editor exists: route Monaco workers to bundled files, not data: URLs (#3632).
import "@/utils/monacoEnvironment";
import * as monaco from "monaco-editor";
import { createHighlighter, bundledLanguages, bundledLanguagesInfo } from "shiki";
import type {
  HighlighterGeneric,
  BundledLanguage,
  BundledTheme,
  LanguageRegistration,
} from "shiki";
import { shikiToMonaco } from "@shikijs/monaco";
import type { CustomLanguageGrammar } from "@/types/connection";
import { getCurrentTheme, onThemeChange } from "@/themes";
import type { ThemeDefinition } from "@/themes";
import { resetLanguageCache } from "./monacoLanguages";
import { BUILTIN_PACKAGE_IDS } from "./monacoLanguagePackages";
import { frontendLog } from "./frontendLog";
import { HEX_COLOR, getMonacoBase, monacoThemeColors } from "./monacoEditorTheme";
import { errorMessage } from "@/utils/errorMessage";
import { quoteName } from "@/utils/joinWords";

/** Shiki theme used for Monaco's dark mode (matches Monaco's built-in vs-dark palette). */
export const MONACO_DARK_THEME = "dark-plus";
/** Shiki theme used for Monaco's light mode (matches Monaco's built-in vs palette). */
export const MONACO_LIGHT_THEME = "light-plus";

/**
 * Return the Monaco/Shiki theme name that matches the given termiHub theme.
 * Keyed on the theme's `colorScheme` (not its id), so every light theme —
 * built-in Light, Solarized Light, and light custom or plugin themes — gets the
 * light editor, and everything else gets the dark one (#4356).
 */
export function getMonacoTheme(theme: Pick<ThemeDefinition, "colorScheme">): string {
  return theme.colorScheme === "light" ? MONACO_LIGHT_THEME : MONACO_DARK_THEME;
}

/**
 * CSS custom property the editor surface resolves its background from (#4599).
 *
 * The file editor is a content pane in the split view, alongside terminal panes
 * and the file-browser tab — and those paint `--terminal-bg` (`Terminal.css`,
 * `FileBrowserTab.css`). `--bg-primary` is the app chrome around the panes. Using
 * the same token as its sibling panes keeps the editor seamless next to a
 * terminal in every theme, including custom themes that set the two apart.
 */
export const MONACO_BACKGROUND_TOKEN = "--terminal-bg";

/** Monaco colour keys repainted from {@link MONACO_BACKGROUND_TOKEN}. */
export const MONACO_BACKGROUND_COLOR_KEYS = [
  "editor.background",
  "editorGutter.background",
  "minimap.background",
] as const;

/**
 * The Monaco theme data Shiki defined for each theme id, captured during
 * {@link wireShikiToMonaco} so the background patch keeps Shiki's token rules
 * and every other colour untouched.
 */
const shikiThemeData = new Map<string, monaco.editor.IStandaloneThemeData>();
let unsubscribeThemeChange: (() => void) | null = null;

/** Read {@link MONACO_BACKGROUND_TOKEN} from the document root, or null if unset. */
function readBackgroundToken(): string | null {
  if (typeof document === "undefined") return null;
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(MONACO_BACKGROUND_TOKEN)
    .trim();
  return value === "" ? null : value;
}

/**
 * Re-define the Monaco theme for the active colour scheme from the active
 * termiHub theme's tokens, keeping Shiki's token colours:
 * - the editor, gutter and minimap backgrounds from
 *   {@link MONACO_BACKGROUND_TOKEN} (#4599);
 * - the base (`hc-black` / `hc-light` under a high contrast theme) and the
 *   find match and find widget colours from `monacoEditorTheme.ts` (#8579).
 *
 * The theme keeps its Shiki id (`dark-plus` / `light-plus`) because
 * `shikiToMonaco`'s `setTheme` wrapper looks the name up in the highlighter.
 * Monaco refreshes open editors when the active theme is re-defined, so a live
 * theme switch or custom-theme edit repaints them in place. A background token
 * that is missing or not a hex colour leaves Shiki's background in place.
 */
export function applyMonacoThemeBackground(): void {
  const theme = getCurrentTheme();
  const themeId = getMonacoTheme(theme);
  const base = shikiThemeData.get(themeId);
  if (!base) return;
  const colors = { ...base.colors, ...monacoThemeColors(theme) };
  const background = readBackgroundToken();
  if (background && HEX_COLOR.test(background)) {
    for (const key of MONACO_BACKGROUND_COLOR_KEYS) colors[key] = background;
  } else if (background) {
    frontendLog(
      "monaco_theme",
      `${MONACO_BACKGROUND_TOKEN} "${background}" is not a hex colour; keeping ${themeId}'s background`
    );
  }
  monaco.editor.defineTheme(themeId, { ...base, base: getMonacoBase(theme), colors });
}

/**
 * Run `shikiToMonaco`, capturing the theme data it defines, then patch the
 * active theme's background from the theme tokens and re-apply the user's
 * Monaco theme. `shikiToMonaco` re-defines every Shiki theme (dropping any
 * earlier patch) and resets the active theme to `themeIds[0]`, so every call
 * site goes through here.
 */
function wireShikiToMonaco(highlighter: HighlighterGeneric<BundledLanguage, BundledTheme>): void {
  const originalDefineTheme = monaco.editor.defineTheme;
  monaco.editor.defineTheme = (name, data) => {
    shikiThemeData.set(name, data);
    originalDefineTheme(name, data);
  };
  try {
    shikiToMonaco(highlighter, monaco);
  } finally {
    monaco.editor.defineTheme = originalDefineTheme;
  }
  applyMonacoThemeBackground();
  // Set the Monaco theme to match the current app theme so Shiki's colour map is
  // correct and open models re-tokenize.
  monaco.editor.setTheme(getMonacoTheme(getCurrentTheme()));
  // Re-patch on every theme apply (switch, custom-theme save/preview, OS
  // scheme change). Synchronous, so it runs before React re-renders editors
  // with the new theme name.
  unsubscribeThemeChange ??= onThemeChange(applyMonacoThemeBackground);
}

/**
 * A built-in custom language: its Monaco language registration plus the editor
 * configuration (comments, brackets, auto-closing pairs) applied to it.
 */
interface BuiltinLanguageDefinition {
  language: monaco.languages.ILanguageExtensionPoint;
  configuration: monaco.languages.LanguageConfiguration;
}

/**
 * Single source of truth for the custom languages termiHub registers with Monaco
 * at startup. Both {@link registerBuiltinLanguageDefinitions} and the initial
 * Shiki grammar-load set are derived from this list, and the test suite derives
 * its expectations from it too — so adding or removing a built-in language cannot
 * silently drift between the registration code, the grammar loader, and the tests.
 */
export const BUILTIN_LANGUAGE_DEFINITIONS: readonly BuiltinLanguageDefinition[] = [
  {
    language: {
      id: "cmake",
      aliases: ["CMake", "cmake"],
      extensions: [".cmake"],
      filenames: ["CMakeLists.txt"],
    },
    configuration: {
      comments: { lineComment: "#" },
      brackets: [
        ["(", ")"],
        ["{", "}"],
        ["[", "]"],
      ],
      autoClosingPairs: [
        { open: "(", close: ")" },
        { open: '"', close: '"', notIn: ["string"] },
      ],
    },
  },
  {
    language: { id: "toml", aliases: ["TOML", "toml"], extensions: [".toml"] },
    configuration: {
      comments: { lineComment: "#" },
      brackets: [
        ["[", "]"],
        ["{", "}"],
      ],
      autoClosingPairs: [
        { open: "[", close: "]" },
        { open: "{", close: "}" },
        { open: '"', close: '"', notIn: ["string"] },
        { open: "'", close: "'", notIn: ["string"] },
      ],
    },
  },
  {
    language: {
      id: "nginx",
      aliases: ["Nginx", "nginx"],
      extensions: [],
      filenames: ["nginx.conf"],
    },
    configuration: {
      comments: { lineComment: "#" },
      brackets: [["{", "}"]],
      autoClosingPairs: [
        { open: "{", close: "}" },
        { open: '"', close: '"', notIn: ["string"] },
        { open: "'", close: "'", notIn: ["string"] },
      ],
    },
  },
  {
    language: { id: "nix", aliases: ["Nix", "nix"], extensions: [".nix"] },
    configuration: {
      comments: {
        lineComment: "#",
        blockComment: ["/*", "*/"],
      },
      brackets: [
        ["{", "}"],
        ["[", "]"],
        ["(", ")"],
      ],
      autoClosingPairs: [
        { open: "{", close: "}" },
        { open: "[", close: "]" },
        { open: "(", close: ")" },
        { open: '"', close: '"', notIn: ["string"] },
      ],
    },
  },
];

/**
 * Monaco language IDs registered by {@link BUILTIN_LANGUAGE_DEFINITIONS}, in
 * registration order. Note this excludes `lua`, which is loaded as a Shiki
 * grammar (nginx's embedded-Lua dependency) but is not registered as a
 * standalone Monaco language definition.
 */
export const BUILTIN_LANGUAGE_IDS: readonly string[] = BUILTIN_LANGUAGE_DEFINITIONS.map(
  (d) => d.language.id
);

let initPromise: Promise<void> | null = null;
let shikiHighlighter: HighlighterGeneric<BundledLanguage, BundledTheme> | null = null;
/** IDs that have been registered with the Shiki highlighter. */
const loadedLanguageIds = new Set<string>();

/** Register custom Monaco languages backed by TextMate grammars via Shiki. Idempotent. */
export function registerCustomMonacoLanguages(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = doRegister();
  return initPromise;
}

async function doRegister(): Promise<void> {
  // Register language IDs and editor configurations synchronously so Monaco
  // knows about bracket matching, comment toggling, etc. before the tokeniser loads.
  registerBuiltinLanguageDefinitions();

  // Load TextMate grammars via Shiki.
  // Both dark-plus and light-plus are loaded so the editor can switch themes.
  // Derived from the source-of-truth built-in IDs; nginx depends on lua for
  // embedded Lua blocks (ngx_lua), so include it explicitly.
  const langs: BundledLanguage[] = [...BUILTIN_LANGUAGE_IDS, "lua"] as BundledLanguage[];
  shikiHighlighter = await createHighlighter({
    themes: [MONACO_DARK_THEME, MONACO_LIGHT_THEME],
    langs,
  });

  for (const id of langs) loadedLanguageIds.add(id);

  // Wire Shiki's TextMate tokenisers into Monaco, patch the background from
  // the theme tokens, and set the initial Monaco theme before any editor exists.
  wireShikiToMonaco(shikiHighlighter);

  // Invalidate the language list cache so the new IDs appear in the picker.
  resetLanguageCache();
}

/**
 * Load additional language packages (user-installed) into the Shiki highlighter
 * and register their token providers with Monaco.
 *
 * Safe to call multiple times — only loads IDs not already present.
 * Waits for the initial `registerCustomMonacoLanguages()` call to complete first.
 */
export async function registerAdditionalLanguagePackages(langIds: string[]): Promise<void> {
  // Wait for the initial registration to finish.
  await registerCustomMonacoLanguages();

  if (!shikiHighlighter) return;

  const toLoad = langIds.filter((id) => !loadedLanguageIds.has(id) && id in bundledLanguages);
  if (toLoad.length === 0) return;

  // Ensure each language is registered with Monaco before loading its grammar.
  const infoByid = new Map(bundledLanguagesInfo.map((l) => [l.id, l]));
  for (const id of toLoad) {
    if (!monaco.languages.getLanguages().some((l) => l.id === id)) {
      const info = infoByid.get(id);
      monaco.languages.register({
        id,
        aliases: info ? [info.name, ...(info.aliases ?? [])] : [id],
      });
    }
  }

  // Load grammars into the existing highlighter.
  await shikiHighlighter.loadLanguage(
    ...toLoad.map((id) => bundledLanguages[id as BundledLanguage])
  );

  for (const id of toLoad) loadedLanguageIds.add(id);

  // Re-wire all token providers (including newly added languages).
  wireShikiToMonaco(shikiHighlighter);

  resetLanguageCache();
}

/** IDs of all language packages currently loaded (built-ins + user-installed). */
export function getLoadedLanguagePackageIds(): ReadonlySet<string> {
  return loadedLanguageIds;
}

/**
 * Register user-imported custom TextMate grammar definitions with Monaco and Shiki.
 *
 * Each `CustomLanguageGrammar` stores the full `.tmLanguage.json` content so no
 * file path is needed at runtime. Safe to call multiple times — only grammars whose
 * `id` is not already loaded will be processed.
 *
 * Waits for the initial `registerCustomMonacoLanguages()` call to complete first.
 */
export async function registerCustomGrammars(grammars: CustomLanguageGrammar[]): Promise<void> {
  await registerCustomMonacoLanguages();

  if (!shikiHighlighter) return;

  const toLoad = grammars.filter((g) => !loadedLanguageIds.has(g.id));
  if (toLoad.length === 0) return;

  for (const { id, name, grammar } of toLoad) {
    if (!monaco.languages.getLanguages().some((l) => l.id === id)) {
      // Build the Monaco extension list from the grammar's `fileTypes` field, and
      // always include the language ID itself as a default extension (e.g. id "s16"
      // → ".s16") so that files are auto-detected even when fileTypes is absent or
      // contains different extensions.
      const rawFileTypes = Array.isArray(grammar.fileTypes) ? (grammar.fileTypes as string[]) : [];
      const fileTypeExtensions = rawFileTypes.map((t) => (t.startsWith(".") ? t : `.${t}`));
      const extensions = [...new Set([`.${id}`, ...fileTypeExtensions])];
      monaco.languages.register({
        id,
        aliases: [name, id],
        extensions,
      });
      frontendLog(
        "custom_grammars",
        `Registered Monaco language "${id}" with extensions: ${extensions.join(", ")}`
      );
    }

    // Build a LanguageRegistration from the stored grammar JSON.
    // The grammar must have at least a `scopeName` field to be valid.
    // Ensure `id` is included in `aliases` so that shikiToMonaco's
    // getLoadedLanguages() returns the Monaco language ID (Shiki stores
    // grammars by `name`, not `id`, so without this alias the token provider
    // would never be wired).
    const grammarAliases = Array.isArray(grammar.aliases) ? (grammar.aliases as string[]) : [];
    // Only add `id` to aliases when it differs from `name`. If id === name,
    // adding it causes Shiki to report a circular alias and throw on every
    // tokenize() call, silently breaking syntax highlighting.
    // The alias bridge is still needed when id !== name so shikiToMonaco's
    // getLoadedLanguages() can match the Monaco language ID.
    const extraAlias = id !== name ? [id] : [];
    const registration: LanguageRegistration = {
      ...(grammar as Omit<LanguageRegistration, "name" | "aliases">),
      name,
      aliases: [...new Set([...extraAlias, ...grammarAliases])],
    };
    try {
      frontendLog("custom_grammars", `Loading grammar for language "${id}" (${name})`);
      await shikiHighlighter.loadLanguage(registration);
      loadedLanguageIds.add(id);
      frontendLog("custom_grammars", `Grammar loaded successfully for "${id}"`);
    } catch (err) {
      frontendLog("custom_grammars", `Failed to load grammar for "${id}": ${errorMessage(err)}`);
      throw new Error(
        `Failed to load grammar for ${quoteName(name)} (${id}): ${errorMessage(err)}`
      );
    }
  }

  // Verify all custom language IDs appear in getLoadedLanguages() so shikiToMonaco
  // can match them to Monaco language IDs (Shiki indexes by name, the id alias bridges this).
  const loadedLangs = shikiHighlighter.getLoadedLanguages();
  for (const { id } of toLoad) {
    const inLoaded = loadedLangs.includes(id);
    frontendLog(
      "custom_grammars",
      `"${id}" in getLoadedLanguages(): ${inLoaded} — provider will${inLoaded ? "" : " NOT"} be registered`
    );
  }

  wireShikiToMonaco(shikiHighlighter);
  frontendLog("custom_grammars", `Token providers registered for ${toLoad.length} grammar(s)`);
  resetLanguageCache();
}

function registerBuiltinLanguageDefinitions(): void {
  // Register every built-in language from the single source-of-truth list so the
  // set of custom languages cannot drift between here and the grammar loader/tests.
  for (const { language, configuration } of BUILTIN_LANGUAGE_DEFINITIONS) {
    monaco.languages.register(language);
    monaco.languages.setLanguageConfiguration(language.id, configuration);
  }

  // Exclude built-ins from the BUILTIN_PACKAGE_IDS check used elsewhere.
  for (const id of BUILTIN_PACKAGE_IDS) {
    loadedLanguageIds.add(id);
  }
}
