/**
 * The `savePassword` a remote agent's connect passes to
 * `resolveConnectionCredential` and the unlock gate (#6963). Saved connections
 * read a stored secret only with their "Save credentials" box on; agents keep
 * their earlier rule until their flag gets the same meaning: a stored password
 * is always read, a passphrase only with the flag.
 */
export function agentReadsStoredSecret(config: {
  authMethod: string;
  savePassword?: boolean;
}): boolean {
  return config.authMethod === "password" || config.savePassword === true;
}
