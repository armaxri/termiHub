import { compareNames } from "@/utils/locale";

/**
 * The order the Services sidebar shows a kind's saved services in (#9278):
 * the stored order once the user has put them in one of their own, else by
 * name, as the list always showed them. A file written before the user's
 * order existed so keeps its look until the user first moves a row; that move
 * stores the order the user saw.
 */
export function inShownOrder<T extends { name: string }>(
  items: readonly T[],
  userOrder: boolean | undefined
): T[] {
  return userOrder ? [...items] : [...items].sort((a, b) => compareNames(a.name, b.name));
}
