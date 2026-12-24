/**
 * What termiHub is, in one sentence. The first-run welcome and About say the
 * same thing (#6900), so a user meets one description of the product. `types`
 * is the registry's list as prose (`connectionTypesList`, #8469).
 */
export function productSentence(types: string): string {
  return types
    ? `termiHub keeps your ${types} connections in one place.`
    : "termiHub keeps your connections to hosts, devices and desktops in one place.";
}
