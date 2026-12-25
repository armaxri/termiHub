/**
 * The settings the command palette can find (#6675). Each entry comes from the
 * Settings search index ({@link SETTINGS_REGISTRY}), so the palette finds a
 * setting by the same label, description, keywords and page name that the
 * Settings search uses, and Enter opens Settings on the setting itself: its
 * page, scrolled to its field, the control focused (#8736).
 */
import { matchSorter, matchSorterWithRankInfo, rankings } from "match-sorter";
import {
  CATEGORIES,
  filterSettings,
  searchWords,
  type SettingsCategory,
} from "@/components/Settings/settingsRegistry";
import { settingAnchor } from "@/components/Settings/settingsAnchors";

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
  /** The field's `data-settings-anchor` on that page: where Enter lands (#8736). */
  anchor: string;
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
      anchor: settingAnchor(setting.id),
      aliases: [...setting.keywords, setting.description, page],
    };
  });
}

/** A setting that matched, with how well (#8536): a match-sorter rank and key index. */
export interface RankedSetting<T> {
  item: T;
  rank: number;
  keyIndex: number;
}

/**
 * The rank of a setting that contains every word of the query but not the
 * query as typed: below a contiguous match, above an acronym or scattered one.
 */
export const EVERY_WORD_RANK = (rankings.CONTAINS + rankings.ACRONYM) / 2;

/**
 * The settings that match `query`, best first, with how well each matched, so
 * the palette can rank them among its other entries (#8536). A setting must
 * contain the query (no in-order letter matching): there are hundreds of them
 * with long descriptions, and loose matches would bury the list under noise.
 *
 * A query of several words (#7139) finds a setting that contains every word,
 * in any order and across its label and aliases ("dark theme" finds Theme). A
 * setting that contains the whole query as typed still ranks first.
 */
export function rankedPaletteSettings<T extends { label: string; aliases: string[] }>(
  settings: T[],
  query: string
): RankedSetting<T>[] {
  const options = {
    // A setting named what was typed beats one that only lists it as a keyword,
    // and a keyword never outranks a command whose name starts a word with the
    // query (#8536): "panel" finds Maximize panel before a setting about panels.
    keys: [
      "label",
      { key: (setting: T) => setting.aliases, maxRanking: rankings.WORD_STARTS_WITH },
    ],
    threshold: rankings.CONTAINS,
  };
  const phrase = matchSorterWithRankInfo(settings, query, options).map(
    ({ item, rank, keyIndex }) => ({ item, rank, keyIndex })
  );
  const words = searchWords(query);
  if (words.length < 2) return phrase;
  // Narrow by each word in turn; the first word's ranking orders the rest.
  const everyWord = words.reduceRight<T[]>(
    (remaining, word) => matchSorter(remaining, word, options),
    settings
  );
  const inPhrase = new Set(phrase.map(({ item }) => item));
  return [
    ...phrase,
    ...everyWord
      .filter((setting) => !inPhrase.has(setting))
      .map((item) => ({ item, rank: EVERY_WORD_RANK, keyIndex: 0 })),
  ];
}

/** The settings that match `query`, best first ({@link rankedPaletteSettings}). */
export function rankPaletteSettings<T extends { label: string; aliases: string[] }>(
  settings: T[],
  query: string
): T[] {
  return rankedPaletteSettings(settings, query).map(({ item }) => item);
}
