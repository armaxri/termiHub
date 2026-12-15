/**
 * The notice after an update reset settings to their defaults (#6924), or
 * `undefined` when none were reset. `resetSettings` are the setting keys the
 * backend dropped because their stored values no longer fit the new schema.
 */
export function resetSettingsMessage(
  name: string,
  resetSettings: readonly string[] | undefined
): string | undefined {
  if (!resetSettings || resetSettings.length === 0) return undefined;
  const list = resetSettings.join(", ");
  return resetSettings.length === 1
    ? `${name} was updated. This setting no longer fits the new version and was reset to its default: ${list}.`
    : `${name} was updated. These settings no longer fit the new version and were reset to their defaults: ${list}.`;
}
