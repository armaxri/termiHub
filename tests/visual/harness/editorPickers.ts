/**
 * The `editorPickers` scenario of the rendered visual checks (#6513): the
 * connection editor's SSH key picker lists the private keys found in
 * `~/.ssh` (the public keys and known_hosts are filtered out by the app), the
 * picked key validates, and shared credentials of both kinds exist for the
 * "Password source" / "Passphrase source" picker.
 */

const STAMP = "2026-10-01T12:00:00Z";

/** `local_list_dir` of `/home/visual/.ssh`. */
export const SSH_DIR_ENTRIES = [
  "config",
  "id_ed25519",
  "id_ed25519.pub",
  "id_rsa_legacy-build-server-2019",
  "id_rsa_legacy-build-server-2019.pub",
  "known_hosts",
  "work_github_ed25519",
].map((name) => ({
  name,
  path: `/home/visual/.ssh/${name}`,
  isDirectory: false,
  size: 411,
  modified: STAMP,
  permissions: null,
}));

/** `validate_ssh_key`: every picked key is a valid OpenSSH key. */
export const SSH_KEY_VALID = {
  status: "valid",
  message: "Valid OpenSSH private key.",
  keyType: "OpenSSH",
};

/** A shared credential id no credential has any more. */
export const MISSING_CREDENTIAL_ID = "nc-deleted";

/** `list_named_credentials`: two shared passwords and one shared passphrase. */
export const NAMED_CREDENTIALS = [
  {
    credential: { id: "nc-ops", name: "Ops team password", kind: "password", createdAt: STAMP },
    usages: [{ ownerKind: "connection", ownerId: "c-1", ownerName: "Prod database" }],
  },
  {
    credential: {
      id: "nc-lab",
      name: "Lab machines (shared by the whole hardware-in-the-loop rack)",
      kind: "password",
      createdAt: STAMP,
    },
    usages: [],
  },
  {
    credential: {
      id: "nc-deploy-key",
      name: "Deploy key passphrase",
      kind: "key_passphrase",
      createdAt: STAMP,
    },
    usages: [],
  },
];

/** Ids of the saved connections the scenario seeds (folder/name, like the wire). */
export const EDITOR_PICKER_CONNECTIONS = {
  /** Key auth with no key picked yet: the key picker lists `~/.ssh`. */
  key: "Work/Build agent",
  /** Password auth through a shared credential that was deleted. */
  missing: "Work/Old shared login",
} as const;

/** The saved connections the scenario seeds. */
export const EDITOR_PICKER_ROWS = [
  {
    id: EDITOR_PICKER_CONNECTIONS.key,
    name: "Build agent",
    folderId: "Work",
    config: {
      type: "ssh",
      config: { host: "build-agent.example.com", port: 22, username: "ci", authMethod: "key" },
    },
  },
  {
    id: EDITOR_PICKER_CONNECTIONS.missing,
    name: "Old shared login",
    folderId: "Work",
    config: {
      type: "ssh",
      config: {
        host: "legacy.example.com",
        port: 22,
        username: "ops",
        authMethod: "password",
        credentialRef: MISSING_CREDENTIAL_ID,
      },
    },
  },
];
