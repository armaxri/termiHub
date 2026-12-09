/**
 * Ids of the saved connections the stored-secrets scenario seeds (#4431).
 * A plain module so both the browser mock and the Node spec can import it.
 */
export const STORED_SECRET_CONNECTIONS = {
  plugin: "Work/Metrics API",
  hop: "Work/Behind Bastion",
  /** Its own password saved (#6965). */
  password: "Work/Web Server",
  /** Its own key passphrase saved (#6965). */
  passphrase: "Work/Deploy Box",
} as const;
