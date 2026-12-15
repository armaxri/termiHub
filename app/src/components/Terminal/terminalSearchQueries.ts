/**
 * The last search query typed per terminal tab, so closing and reopening the
 * search bar (or the bar remounting when its panel moves) keeps the query
 * instead of making the user retype it (#6527). Forgotten once the tab left
 * the window (#7329): tab ids are never reused.
 */
import { forgetWithTab } from "@/store/departedState";

const lastQueryByTab = new Map<string, string>();

/** The query last typed in `tabId`'s search bar, or `""`. */
export function rememberedSearchQuery(tabId: string): string {
  return lastQueryByTab.get(tabId) ?? "";
}

/** Remember `query` as the last one typed in `tabId`'s search bar. */
export function rememberSearchQuery(tabId: string, query: string): void {
  lastQueryByTab.set(tabId, query);
}

/** How many tabs have a remembered query (tests). */
export function rememberedSearchQueries(): number {
  return lastQueryByTab.size;
}

forgetWithTab((tabId) => lastQueryByTab.delete(tabId));
