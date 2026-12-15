/**
 * The settings the command palette can find (#6675). Each entry comes from the
 * Settings search index ({@link SETTINGS_REGISTRY}), so the palette finds a
 * setting by the same label, description, keywords and page name that the
 * Settings search uses, and Enter opens Settings on that setting's page.
 */
import { matchSorter, rankings } from "match-sorter";
import {
  CATEGORIES,
  filterSettings,
  searchWords,
  type SettingsCategory,
} from "@/components/Settings/settingsRegistry";

/** One setting as the palette lists it. */
export interface PaletteSetting {
  /** Stable list key, also what "Recent" remembers. */
  key: string;
  /** The setting's label, the row's primary text. */
  label: string;
  /** The Settings page it lives on, by id: where Enter goes. */
  category: SettingsCategory;
  /** The page's name as the Settings navigation shows it. */
  page: string;
  /** What else finds it: its description, keywords and page; never shown. */
  aliases: string[];
}

/** Each page's name in the Settings navigation, by id. */
const PAGE_NAMES = new Map<string, string>(CATEGORIES.map((c) => [c.id, c.label]));

/**
 * Every setting the palette can find. A setting of an experimental connection
 * type is left out while experimental features are off, as Settings search
 * leaves it out (#5365).
 */
export function paletteSettings(experimental: boolean): PaletteSetting[] {
  return filterSettings("", { experimental }).map((setting) => {
    const page = PAGE_NAMES.get(setting.category) ?? setting.category;
    return {
      key: `setting:${setting.id}`,
      label: setting.label,
      category: setting.category,
      page,
      aliases: [...setting.keywords, setting.description, page],
    };
  });
}

/**
 * The settings that match `query`, best first. A setting must contain the
 * query (no in-order letter matching): there are hundreds of them with long
 * descriptions, and loose matches would bury the list under noise.
 *
 * A query of several words (#7139) finds a setting that contains every word,
 * in any order and across its label and aliases ("dark theme" finds Theme). A
 * setting that contains the whole query as typed still ranks first.
 */
export function rankPaletteSettings<T extends { label: string; aliases: string[] }>(
  settings: T[],
  query: string
): T[] {
  const options = {
    // A setting named what was typed beats one that only lists it as a keyword.
    keys: ["label", { key: (setting: T) => setting.aliases, maxRanking: rankings.STARTS_WITH }],
    threshold: rankings.CONTAINS,
  };
  const phrase = matchSorter(settings, query, options);
  const words = searchWords(query);
  if (words.length < 2) return phrase;
  // Narrow by each word in turn; the first word's ranking orders the rest.
  const everyWord = words.reduceRight<T[]>(
    (remaining, word) => matchSorter(remaining, word, options),
    settings
  );
  const inPhrase = new Set(phrase);
  return [...phrase, ...everyWord.filter((setting) => !inPhrase.has(setting))];
}
