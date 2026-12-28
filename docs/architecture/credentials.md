# Credentials

Decision record: [ADR-6](../architecture.md#adr-6-credential-storage-modes).

## Storage modes

The UI calls what is stored **saved passwords**, in every mode and on every surface ("Unlock saved
passwords", "Lock saved passwords", Settings ▸ Passwords ▸ Saved passwords), and names a mode by
its option card (**OS Keychain**, **Master password**). "Credential store" and "vault" are code
names only; `app/src/i18n/catalog.test.ts` rejects them in catalog copy, and the copy-style lint's
glossary check rejects them in other UI text.

termiHub provides optional credential storage with three modes (`StorageMode` in
`app/src-tauri/src/credential/types.rs`):

- **Master password** — Encrypts all credentials into a single `credentials.enc` file using Argon2id key derivation and AES-256-GCM authenticated encryption. Supports auto-lock after a configurable inactivity timeout, and optional biometric unlock (see below).
- **OS keychain** — Stores each credential as an entry in the native OS credential store (macOS Keychain, Windows Credential Manager, Linux Secret Service) through `keyring-core` and one platform store crate per OS (`app/src-tauri/src/credential/os_keychain.rs`, `keyring_backend.rs`). Each entry's identity (service and account; the Windows target `<account>.<service>`; the Linux attributes `service`, `username` and `target = default`) is the one keyring 3.6 used, so entries written by earlier builds stay readable. There is no in-app lock: the OS protects the entries with the login session. Because termiHub can read its own entries without an OS prompt, exporting them requires a fresh [OS user verification](#os-user-verification-and-biometric-unlock). See [ADR-6](../architecture.md#adr-6-credential-storage-modes) for the trade-offs.
  - **Key index.** The native stores cannot be enumerated through `keyring-core`, so
    termiHub keeps `keychain-index.json` in the config directory: the **names** of the keys it has
    written (`<owner-id>:<type>`), never their values (`app/src-tauri/src/credential/keychain_index.rs`).
    A key is added once its keychain write succeeded and removed only once its keychain delete
    succeeded. Listing the store's keys reads only the index, never the keychain; an indexed key
    whose item has gone (deleted outside termiHub) is pruned by the read that finds it missing.
    Keys only an agent's listing reveals (`agent-graphical:*`) are recorded by name as
    _candidates_ when the definitions are listed, again without reading the keychain. **Seeding is
    lazy:** right before a backup with passwords or a store switch, termiHub probes every derivable key —
    saved connections (file-scoped and legacy bare ids) and agents, embedded servers and shared
    named credentials, each with every credential type — plus the recorded candidates, and indexes
    the items it finds. Probing reads the keychain, and on a build with another code signature
    macOS may ask for access, so **keychain access prompts can appear only when the user exports credentials or
    switches the credential store**, never at startup. The export and the switch then carry, or
    (for a switch to `none`) remove, per-connection, graphical and host-label secrets alike.
    **Limitation:** a keychain item that was never indexed and whose key cannot be derived cannot
    be discovered; re-saving it records it.
  - **Items another build wrote.** On macOS a keychain item trusts the app that wrote it by its
    designated requirement (DR). An ad-hoc signed build's DR is its build hash, so every ad-hoc
    build (each dev rebuild) is a stranger to the items of the one before. Release builds are
    signed with the project's self-signed identity
    ([Contributing → macOS Signing Identity](../contributing.md#macos-signing-identity)), whose DR
    names the certificate and stays the same across updates, so an updated release reads its
    predecessor's items silently. A stranger's read is `errSecAuthFailed`, or an access
    prompt; "Always Allow" trusts only the build that asked. termiHub reads an unindexed one as absent and fails closed on an indexed one with
    a message that names the recovery (allow the prompt, or save the secret again). Saving
    replaces an item this build may not read: it is looked up by its attributes and deleted
    without reading its value (no prompt), then written again
    (`app/src-tauri/src/credential/keychain_unread.rs`). Dev and test-instance builds go further
    (`ItemPolicy::Isolated`): their namespace is shared by every build and profile of a
    checkout, so an item their index does not list is never read or deleted, and a write
    always replaces the item without reading it. A rebuilt dev build with a fresh profile
    therefore never prompts for an earlier build's item.
- **None** — Passwords are prompted at connection time and never persisted (the default for new installations).

Credential storage is managed through the Security section in Settings.

### Master-password store

- **Key derivation:** Argon2id with 64 MiB memory, 3 iterations and parallelism 1, a 32-byte random
  salt, and a 256-bit key (`app/src-tauri/src/credential/crypto.rs`). The parameters are stored with
  the file, and loading rejects values above a fixed ceiling.
- **Encryption:** AES-256-GCM with a fresh 12-byte nonce per write. The whole credential map is one
  ciphertext; the envelope version is the associated data, so a changed version fails
  authentication.
- **Locking.** While locked, no secret is readable and connections prompt instead. The auto-lock
  timer (`auto_lock.rs`, `credentialAutoLockMinutes`, none or `0` = never) locks the store after
  that many minutes without credential access, clears the decrypted map and emits
  `credential-store-locked` with `auto: true`. Established connections stay open. If the timer
  thread cannot start, the store stays locked and refuses to unlock (fail-safe).
- **Forgotten master password.** The secrets cannot be decrypted without it. **Forgot master
  password?** resets the store (`reset_credential_store`): the file is renamed to an owner-only
  `credentials.enc.reset-<UTC stamp>` (`reset_backup.rs`), never deleted, and the mode stays
  master password with no file. `set_up_master_password` then creates the new, empty store; it
  refuses while a file exists. A waiting connect falls back to a typed password.
- **Restoring a kept file.** `list_credential_reset_backups` lists the kept files by name.
  `preview_credential_reset_restore` and `restore_credential_reset_backup` take a listed name
  (never a path) and the old master password, decrypt the file read-only through a throwaway
  `MasterPasswordStore`, and merge it into the current store through the older-export import
  (`vault::plan_import` / `apply_import`): missing entries are added, an entry saved since the
  reset is kept (`skip`, the default) or replaced (`overwrite`), and the write is all-or-nothing.
  The kept file is never renamed over the live one and stays in place.
- **Wrong master password.** Every path reports it as one typed kind with one message,
  `WRONG_MASTER_PASSWORD_MESSAGE` ("Incorrect master password."): the unlock error's
  `wrongMasterPassword` flag, and the `wrongMasterPassword` kind of `ChangeMasterPasswordError`,
  `BiometricUnlockError` and `VaultError`. The frontend branches on the kind, never on the text.

### Credential types

Each secret is stored under `<owner-id>:<type>` (`CredentialType` in
`app/src-tauri/src/credential/types.rs`):

| Type             | Holds                                                                                                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `password`       | A connection's login password (SSH, FTP, VNC, RDP)                                                                                                                    |
| `key_passphrase` | The passphrase of an SSH private key                                                                                                                                  |
| `sudo_password`  | The password for an elevated (`sudo`) file save, keyed by the host label `user@host:port` (see [Files](files.md#read-only-files-and-sudo-save))                       |
| `field_secrets`  | Every other secret a connection's settings schema declares (a VNC/RDP SSH-tunnel password, a plugin's password field, a jump-host hop's password), as one JSON object |

**Connect-time resolution.** A connection that needs a secret reads it from the store when the
store is unlocked. Otherwise the connect-time prompt asks for it (`PasswordPrompt`), and its
"Save password" checkbox writes it to the store (on first use through the
[storage chooser](#first-use-storage-chooser)).
A key passphrase is asked for only when the key is encrypted (`is_ssh_key_encrypted`,
`app/src-tauri/src/utils/ssh_key_validate.rs`). A password and a key passphrase are separate types, so
saving one never overwrites the other. Secrets never reach `connections.json` or the logs.

### First-use storage chooser

A new installation starts in **None** mode without a storage choice. The first attempt to save
a secret — ticking "Save password" in the connect-time prompt or in credential re-entry, turning
on the editor's "Save credentials" toggle, or "Save password" when saving a
recent session as a connection — opens a one-time chooser, "Where should termiHub keep
passwords?", with the system store (named per platform, e.g. **macOS Keychain**) pre-selected,
**Master password** and **Don't save passwords**
(`app/src/components/CredentialStorage/CredentialStorageChooser.tsx`). In portable mode
**Master password** is pre-selected and badged instead, and the system store's card says its
passwords stay on this computer; Settings → Passwords warns while a portable copy uses the system
store and offers "Use Master password instead".

- Choosing a store switches to it (`switch_credential_store`); Master password first asks for the
  new master password with the same setup fields as Settings → Passwords. Only then does the
  waiting save write the secret, through its normal path — nothing is written before the choice
  is confirmed.
- "Don't save passwords" keeps None mode and records the choice
  (`mark_credential_storage_chosen`).
- Cancel records nothing and saves nothing; the next save asks again.

The choice is persisted as the backend-owned `credentialStorageChosen` setting and reported as
`storageChosen` on the credential-store status. Any store switch records it, and an install with
a persisted storage mode or an active store counts as chosen (`storage_choice_made`), so an install
that already chose is never asked. The frontend's whole-document settings save never changes the storage
mode or the choice. Both stay changeable under Settings → Passwords → Saved passwords.

Picking a card there has no side effect: Radix selects as the arrow keys move, so only the
"Switch to …" button under the cards starts a switch (unlock gate, confirmation, set-up form).
A later switch there that moves or deletes saved passwords asks first: the confirmation
names how many and from where, using `count_saved_credentials`, which lists the current store's
keys without reading a secret. A switch with nothing saved runs at once. An OS Keychain count
comes from termiHub's key index, which can miss unindexed items, so an
empty keychain count still asks before a switch to Don't save passwords.
Settings → Backup & restore → Stored data deletes every saved password while the store is unlocked
with `delete_all_saved_credentials`, removing each key through the store, so the mode and any
master password stay. On the OS Keychain it first probes every key derivable from saved state and
adopts the items it finds into the key index, the same seed a store switch runs, so unindexed items are deleted too. The confirmation's count comes from
`count_all_saved_credentials`, which seeds the same way; both read the keychain, so they run only
after the user asks to delete, and the row itself shows no keychain count. Only termiHub's own
service and account names are looked up.

### Credential vault format and import

Saved passwords are backed up with everything else in **Backup & restore** (see
[Workspaces, settings and backup](workspaces.md#unified-backup-and-restore)); its credentials section
is a sealed credential vault (`app/src-tauri/src/credential/vault/`). A standalone vault file can be
imported into the **current** store from Backup & restore ▸ **Restore passwords from an older
export…** (`OlderPasswordImport.tsx`, `preview_credential_vault_import`,
`import_credential_vault`). `tests/fixtures/credentials/older-export.json` is such a file.

- **Sealing** (the backup's credentials section) requires re-authentication (in master-password mode the store must be unlocked and the
  master password re-entered) and an **export passphrase** entered twice (minimum 12 characters,
  different from the master password, with a strength hint). In **OS-keychain mode** termiHub can
  read its own keychain items without a prompt, so every export instead requires a fresh **OS user
  verification** (Touch ID / login password on macOS, Windows Hello on Windows, the account password
  through polkit on Linux — see
  [OS user verification and biometric unlock](#os-user-verification-and-biometric-unlock));
  where the OS cannot verify the user (e.g. a Linux AppImage without the polkit action) the export
  stays refused (backend and UI). Import into
  the keychain is allowed. The file is written only after encryption; plaintext never reaches the disk, the logs
  or the clipboard, and in-memory copies are zeroized.
- **File format** — a versioned JSON header around the standard envelope:

  ```json
  {
    "format": "termihub-credential-vault",
    "formatVersion": 1,
    "createdAt": "2026-09-26T12:00:00+00:00",
    "envelope": {
      "version": 1,
      "kdf": {
        "algorithm": "argon2id",
        "memoryCost": 65536,
        "timeCost": 3,
        "parallelism": 1,
        "salt": "…"
      },
      "nonce": "…",
      "data": "…"
    }
  }
  ```

  The envelope is the same Argon2id + AES-256-GCM format as `credentials.enc`, sealed at the
  production KDF cost. The header is repeated inside the ciphertext and must match on import, so an
  edited header is detected; no connection ids or counts are stored in the clear. A file written
  by a newer format version is rejected with an "update termiHub" message.

- **Import** decrypts with the passphrase, shows a preview (new / unchanged / conflicting
  credentials, and credentials for connections not saved on this machine), lets the user keep or
  replace conflicting credentials, then writes everything as one all-or-nothing batch. A wrong
  passphrase or a tampered file fails before anything is written.

```mermaid
sequenceDiagram
    participant UI as Backup & restore
    participant BE as credential::vault
    participant Store as Current store
    UI->>BE: seal(master password or OS verification, passphrase)
    BE->>Store: read all credentials
    BE-->>UI: sealed section (ciphertext only)
    UI->>BE: preview(file, passphrase)
    BE-->>UI: counts + conflicts (no secrets)
    UI->>BE: import(file, passphrase, skip | overwrite)
    BE->>Store: set_many (atomic, rolled back on failure)
```

The sealed object is self-contained; the unified backup embeds it verbatim as its credentials
section.

### Shared named credentials

A **shared (named) credential** is one password or SSH key passphrase that several saved
connections and remote agents use, so a shared bastion secret is stored and rotated in one place
(`app/src-tauri/src/credential/named/`). Settings → Passwords → **Shared credentials** creates, renames,
rotates and deletes them; a connection picks one in its Authentication settings (the picker offers
only credentials of the kind its auth method needs and hides the connection's own password fields
while one is chosen).

**Data model.** A named credential is split in two, so no new place ever holds a secret:

- **Metadata** — `{ id: "nc-<uuid>", name, kind: password | key_passphrase, createdAt, rotatedAt? }`
  in `named_credentials.json` (a `VersionedStore`, schema **v1**, with the standard recovery rules:
  a newer file is left untouched and never overwritten, a corrupt entry is dropped, unknown
  top-level fields survive a save).
- **Secret** — in the active credential store under the owner id `named-credential:<id>` and the
  credential type of its kind. Because it is an ordinary `CredentialKey`, the master-password file,
  OS-keychain entries, vault export / import, the unified backup's credentials section and the
  OS re-authentication gate all carry it without a format change.
- **Reference** — `credentialRef: "<id>"` in a connection's settings, or `credentialRef` on a remote
  agent's `RemoteAgentConfig`. Ids never change, so renames and connection moves keep references.

**Resolution precedence.** A connection with a reference resolves **only** the named credential —
never its own per-connection secret, even if one is still stored — so a rotated shared secret can
never be shadowed by a stale per-connection copy. Without a reference, the connection's own secret is used. A
reference to a missing credential, to one of the other kind, or to one with no saved secret
resolves to no secret plus a typed reason (`NamedCredentialMissing`: `notFound`, `wrongKind` or
`empty`). The connect prompt — for a saved connection and for a remote agent — states that reason
in its notice and offers the fix: **Edit connection** (on its Password source field) for a missing
or wrong-kind credential, or Settings ▸ Passwords ▸ Shared credentials for an empty one. The
editor also warns about a dangling reference. The same precedence applies in the backend jump-host resolver, so a referenced hop
connection uses its shared credential. On an authentication failure the shared credential is
**never deleted** (other connections use it) and a prompted secret is **never saved per-connection**
in its place (the prompt offers no Save box); the user rotates the shared credential instead.

**Secret exposure.** Secrets travel into the backend only on create / rotate and are zeroized once
stored; there is no "reveal" command. The single read path, `resolve_named_credential`, serves the
connect flow exactly like the existing per-connection `resolve_credential` — the secret reaches the
webview only where a per-connection secret already did.

**Storage modes.** With storage off (`none`) a named credential cannot be created or rotated —
there is nowhere to keep the secret. A master-password ↔ OS-keychain switch migrates named secrets
like any other; the keychain lists them from its key index and the switch also probes the keys
known from the metadata, so they migrate in both directions.

**Deleting an in-use credential is refused**, and the refusal lists every referencing connection
and agent (main and external connection files). Silently deleting it — or deleting it with a
warning — would turn every referencing connection into one that fails or prompts at connect time,
possibly on an unattended reconnect, far from the action that caused it; refusing keeps the failure
at the point of the decision. The user re-points or detaches those connections first. Deleting also
requires a writable store, so the secret is removed together with the metadata.

**Backup.** The unified backup carries the metadata as its **Shared credentials** section
(`namedCredentials`, no secrets, no encryption required) and the secrets in the sealed credentials
section, whose preview labels them "`<name>` (shared credential)". Restoring both brings every
reference back.

**Connection export / import.** The "Export connections" file adds a `namedCredentials`
list (id, name, kind — no secret) of only the credentials the exported connections and agents
reference, and — with an export passphrase — their secrets in a separate `$namedCredentialSecrets`
envelope sealed like the per-connection `$encrypted` one. Without a passphrase only the references
travel. The export passphrase follows the backup passphrase's rules, checked by the backend
(`credential::vault::validate_export_passphrase`): at least 12 characters and not the master
password. An export with credentials re-authenticates through the same
`credential::vault::authorize_export` rule as the vault export and the backup's credentials
section: the master password is re-entered (and verified server-side) in master-password mode,
and OS user verification is required in OS-keychain mode (fail closed). Before the connections are imported, each referenced
credential is mapped: the **same id** already present is kept untouched (only a missing local
secret is filled in); a local credential with the **same name, kind and identical secret** is
reused and the references re-pointed; otherwise it is **created** under its id with an
`(imported)` name suffix on a clash — an existing credential is never silently overwritten.
Without the secret it is created secret-less and connections prompt until it is rotated. With
storage off the references are dropped with a warning (connections prompt); a locked store refuses
the import.

```mermaid
flowchart LR
    C1[Connection A<br/>credentialRef: nc-1] --> R{resolve}
    C2[Remote agent B<br/>credentialRef: nc-1] --> R
    C3[Connection C<br/>no reference] --> P[own secret<br/>C:password]
    R --> M[named_credentials.json<br/>nc-1: Bastion, password]
    R --> S[credential store<br/>named-credential:nc-1:password]
```

### Per-connection credential keys and connection files

A saved connection's secrets live under a credential **owner id** plus the credential type
(`app/src-tauri/src/connection/credential_scope.rs`). Connection ids are tree paths
(`Folder/Name`) and only unique within one connection file, so the owner id is scoped by file:

| Where the connection lives | Owner id                                    |
| -------------------------- | ------------------------------------------- |
| Main store (and agents)    | `<connection-id>`                           |
| External connection file   | `connection-file:<file-id>:<connection-id>` |

The **file id** is a random UUID stored in the external file itself (`"fileId"`), so renaming or
moving the file — or adding it again from another path — keeps its secrets, and a vault export
carries them to the same file on another machine. Because a file's content is not trusted, the
machine also remembers which file (canonical path) it bound each id to
(`connection-file-scopes.json` in the config directory), and that local binding wins: a file
edited to claim another file's id keeps its own, a copy of a configured file gets a fresh id (and
starts without secrets), and a file that lost its id (rewritten by another tool) gets it back. A
read-only file keeps a locally remembered id.

Every place that reads, writes or deletes a per-connection secret uses the scoped owner id: the
`store_credential` / `resolve_credential` commands (which take the connection's `sourceFile`),
saving, renaming, moving (including between files, which changes the scope even when the id
stays) and deleting connections, the jump-host resolver, and the vault / backup owner list. There
is deliberately no command to delete a single connection secret: a secret the server rejects is
kept until the user replaces it with one that connects.

**Bare-id secrets.** A secret stored under the bare connection id (unscoped) is moved once. The first time an
external file is seen with the store unlocked (at startup for the OS keychain, on unlock for the
master-password store, or lazily on the next credential access), its connections' secrets are
**copied** to the scoped keys in one batch; a scoped key that already holds a secret is kept. A bare
key is deleted only after every copy is written, and only when neither the main store (or an
agent) nor another not-yet-migrated file uses the id. Where a bare key was shared, every holder
keeps the value although it may belong to only one of them; a one-time notice (shown in the
recovery dialog) lists those connections so the user can re-enter any that fail. Migration is
recorded per file id, so it runs once, never re-copies a secret removed later, and works from the
known connection ids alone (the OS keychain cannot list its entries).

```mermaid
flowchart TD
    L[External file loaded / store unlocked] --> B{File bound on this machine?}
    B -- no --> R[Bind: id from the file, or a fresh id if it has none, is invalid or is taken]
    B -- yes --> M
    R --> M{Migrated?}
    M -- yes --> D[Use scoped keys]
    M -- no --> U{Store unlocked?}
    U -- no --> D
    U -- yes --> C[Copy bare-id secrets to scoped keys, one batch]
    C --> K{Bare id still used by main store, agent or unmigrated file?}
    K -- yes --> N[Keep bare key; notice if shared]
    K -- no --> X[Delete bare key]
    N --> F[Record file id as migrated]
    X --> F
    F --> D
```

### OS user verification and biometric unlock

`app/src-tauri/src/credential/os_auth/` asks the operating system to confirm that the person at the
keyboard is the logged-in user. Every platform implements the `OsUserVerifier` trait; the contract is **fail closed** —
only an explicit OS confirmation is success, and cancel, failure, timeout and "not available" all
refuse the operation.

| Platform | Mechanism                                                                                                                                                                                                             | Enrollment binding                                                               |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| macOS    | LocalAuthentication `LAContext` (`objc2-local-authentication`): `deviceOwnerAuthentication` (Touch ID **or** login password) for export; `deviceOwnerAuthenticationWithBiometrics` (Touch ID only) for unlock         | SHA-256 of `evaluatedPolicyDomainState` (changes when a finger is added/removed) |
| Windows  | Windows Hello `UserConsentVerifier` (face / fingerprint / PIN) via `IUserConsentVerifierInterop`, parented to the termiHub window (`windows` crate)                                                                   | None — Windows exposes no enrollment state                                       |
| Linux    | polkit: `CheckAuthorization` with `AllowUserInteraction` on the `com.termihub.app.reauthenticate` action (`zbus`); the session's polkit agent asks for the user's **own** password. Export only — no biometric unlock | None — password only                                                             |
| Other    | **Unavailable** — verification always fails closed                                                                                                                                                                    | —                                                                                |

**Linux (polkit).** Linux has no per-user "confirm it is you" API, so termiHub ships a polkit
action, `app/src-tauri/packaging/linux/com.termihub.app.policy`, installed to
`/usr/share/polkit-1/actions/` by the `.deb` and `.rpm` packages (`bundle.linux.*.files` in
`tauri.conf.json`). Its only default is `allow_active = auth_self` — the user's own password, not an
administrator's, and **not** `auth_self_keep`, so polkit retains nothing and every export prompts
again; inactive and remote sessions get `no`. The subject is termiHub's own system-bus connection
(`system-bus-name`), which polkit resolves to this process, user and session without the PID-reuse
race of a `unix-process` subject. The mapping is fail closed:

| polkit outcome                                                           | Result                                                     |
| ------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `is_authorized = true`                                                   | success (the only one)                                     |
| `polkit.dismissed` detail (dialog closed)                                | cancelled                                                  |
| `is_challenge = true` despite `AllowUserInteraction` (no agent running)  | unavailable — "no polkit authentication agent"             |
| not authorized otherwise                                                 | failed                                                     |
| action not registered (AppImage / portable build, package not installed) | unavailable — install the .deb/.rpm or use Master password |
| polkit / system bus unreachable, D-Bus error                             | unavailable / error                                        |
| prompt open longer than 5 minutes                                        | `CancelCheckAuthorization`, failed                         |

Known limitations: the AppImage and portable builds cannot install a system polkit action, so
keychain export stays blocked there (switch to Master password storage to export); a headless or
SSH session without a polkit agent is likewise refused; and a local administrator can override the
action with a polkit rule (e.g. `return polkit.Result.YES`) — that is their machine's policy, the
same way an administrator can reconfigure PAM. The prompt text comes from the installed policy
file, not from termiHub at runtime.

It is used for two things:

- **OS-keychain export re-authentication** — `credential::vault::authorize_export` requires a
  successful verification **immediately before every** backup that includes the credentials
  section and every connection export with secrets. Nothing is cached: two exports prompt twice. The export passphrase is
  validated first so a weak passphrase never costs a prompt. Master-password mode is unchanged
  (the master password is re-entered; OS verification cannot stand in for it).
- **Biometric unlock of the master-password store** (opt-in, Settings → Passwords → Master password
  Options → _Unlock with Touch ID / Windows Hello_; the option is only shown where supported). The
  master password is **not** weakened or replaced — the vault stays sealed with its Argon2id key,
  and the master password remains required to set up, change, or opt in.

```mermaid
sequenceDiagram
    participant UI as Unlock dialog
    participant M as CredentialManager
    participant OS as OsUserVerifier
    participant KC as OS credential store
    participant F as biometric-unlock.json
    participant V as credentials.enc
    UI->>M: unlock_credential_store_biometric
    M->>F: read bindings + protection, compare salt fingerprint with V (no prompt yet)
    alt OS-enforced
        M->>KC: release key (Secure Enclave Touch ID sheet / Hello sign)
        KC-->>M: wrapping key (only after the OS verified the user)
    else App-enforced (fallback)
        M->>OS: verify(BiometricUnlock)
        OS-->>M: ok + enrollment fingerprint
        M->>M: fingerprint == enrolled? (else delete enrollment)
        M->>KC: read wrapping key
    end
    M->>M: AES-GCM unwrap vault key (AAD = protection + salt fp + enrollment fp)
    M->>V: unlock_with_key (AEAD-authenticated)
    opt was app-enforced and OS-enforced is available
        M->>KC: create OS-enforced key, re-wrap, delete app-enforced key
    end
```

**Key protection.** On opt-in (master password re-verified **and** a successful OS verification)
termiHub seals a copy of the already-derived vault key with AES-256-GCM under a 256-bit _wrapping
key_ into `biometric-unlock.json` next to `credentials.enc`. The AEAD associated data binds the
ciphertext to the vault's salt fingerprint, the enrollment fingerprint and the protection kind, so
editing the file cannot re-bind it. Neither half alone reveals the key; the file never contains the
vault key or the wrapping key. The wrapping key is held in one of two ways, chosen at runtime by
`credential/hw_key/` (`HardwareKeyProtector::probe`, which never prompts):

| Protection                  | macOS                                                                                                                                                                                                                                                                                                                                      | Windows                                                                                                                                                                                                                                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **OS-enforced** (preferred) | Random key in the **data-protection keychain** with `SecAccessControl(.biometryCurrentSet)`, `WhenPasscodeSetThisDeviceOnly`. Reading it makes the Secure Enclave require Touch ID of a currently enrolled finger; an enrollment change makes the item unreadable. Needs a code-signed build with the `keychain-access-groups` entitlement | Windows Hello `KeyCredentialManager` key (`termiHub-biometric-unlock-v2`). Wrapping key = HKDF-SHA256 over the Hello signature of a fixed challenge, so it only exists after Hello verified the user. The key credential is created and signed **twice** on enable; differing signatures (a non-deterministic padding) fall back to app-enforced |
| **App-enforced** (fallback) | Random key in the login Keychain (`termiHub-biometric-unlock`), read after termiHub's `LAContext` verification                                                                                                                                                                                                                             | Random key in Credential Manager (DPAPI), read after termiHub's `UserConsentVerifier` verification                                                                                                                                                                                                                                               |

**One key per config folder.** Both keys are named per termiHub profile: the account (macOS
keychain, Credential Manager) or key-credential name (Windows Hello) ends in a tag, the first 8
bytes as hex of the SHA-256 of the canonical config folder path (`biometric_slot::profile_tag`).
The installed app and a portable copy, or a second `TERMIHUB_CONFIG_DIR`, therefore never overwrite
or delete each other's key. Moving a config folder changes its tag, so biometric unlock has to be
turned on again there. A key still under the old per-machine name (`master-password-store`, or the
bare `termiHub-biometric-unlock-v2` Hello key) is read as a fallback and moved to the per-profile
name after it has opened this profile's vault; a per-machine key that does not open it may be
another profile's and is never deleted (`credential/biometric_legacy.rs`).

Runtime selection: on macOS the probe writes and removes a throwaway data-protection item without
access control; `errSecMissingEntitlement` (every build without a Developer ID provisioning
profile: ad hoc builds and the self-signed releases) selects app-enforced. The entitlement is deliberately **not** added to unsigned builds —
`keychain-access-groups` is restricted and needs a provisioning profile, without which macOS refuses
to launch the app. On Windows, `KeyCredentialManager::IsSupportedAsync` decides. While the unlock is
on, Settings shows a note under the toggle (`BiometricUnlockStatus.protection` /
`osEnforcedAvailable`): app-enforced reads "Less secure: other apps running as you could read
the unlock key." with a warning icon; OS-enforced reads a short "Protected by the operating system"
note. Nothing shows while the unlock is off.

Prompts: an OS-enforced unlock shows **only** the OS's own prompt (the keychain's Touch ID sheet /
the Hello dialog) — termiHub's separate verification is skipped. On enable, macOS verifies with
`LAContext` first (creating the item does not prompt); on Windows the Hello prompts of creating and
signing replace `UserConsentVerifier`. `KeyCredentialManager` has no HWND interop (unlike
`UserConsentVerifier`), so while a Hello request is pending a helper thread finds the system
`Credential Dialog Xaml Host` window and raises it with `SetForegroundWindow` (allowed because
termiHub is the foreground process when the user clicked).

**Upgrade to OS-enforced.** App-enforced enrollments (metadata version 1, no `protection` field)
keep working. After the next **successful** biometric unlock, if
OS-enforced protection is available, the vault key is transparently re-wrapped under a fresh
OS-enforced key (metadata version 2) and the app-enforced key is deleted. On Windows this shows the
Hello create/sign dialogs once. A cancelled or failed upgrade never fails the unlock: the old
enrollment stays, and the upgrade is retried at most once per app run.

**Invalidation.** Any mismatch **deletes both halves** and the user falls back to the master
password (`invalidated`): the vault salt changed (master password changed, even behind termiHub's
back), the biometric enrollment changed (macOS: fingerprint mismatch, or the OS-enforced item is
gone), the wrapping key is missing or wrong, the OS-enforced key can no longer be used by this
build / device, the file is unreadable, or the unwrapped key no longer opens the vault. The
enrollment is also deleted on a master-password change, a store reset, a switch away from
master-password mode, and on opt-out. A cancelled or failed prompt does **not** delete it.
Auto-lock applies unchanged — biometric unlock passes the same auto-lock fail-safe gate as a
password unlock.

**Threat model.**

| Threat                                                                   | Mitigation                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone at an unattended, unlocked session exports every keychain secret | OS verification is required for each export; cancel/failure refuses it; no verification window is cached                                                                                                                                                                                                                                                    |
| Someone at an unattended session unlocks a locked master-password store  | Biometric unlock needs the enrolled finger/face (or Hello PIN on Windows); the master password still works                                                                                                                                                                                                                                                  |
| A finger is enrolled later by someone who knows the login password       | macOS OS-enforced: the Secure Enclave invalidates the `.biometryCurrentSet` item → enrollment deleted. macOS app-enforced: enrollment fingerprint changes → enrollment deleted. Windows: not detectable (any Hello credential of the user, including the PIN, is accepted) — documented limitation                                                          |
| Master password changed or vault replaced                                | Salt fingerprint mismatch → enrollment deleted before any prompt                                                                                                                                                                                                                                                                                            |
| Metadata file tampered to re-bind the enrollment or downgrade protection | Bindings and the protection kind are AEAD associated data, and version-1 files are only accepted as app-enforced; any edit fails authentication → enrollment deleted                                                                                                                                                                                        |
| Offline theft of the config directory                                    | Without biometric unlock: Argon2id(master password). With it, OS-enforced: the wrapping key never leaves the Secure Enclave-guarded keychain item / the Hello private key (TPM-backed where present). App-enforced: bounded by the user's login (Keychain / DPAPI), not by the master password — the accepted trade-off of opting in, stated in the setting |
| Malware running as the logged-in user                                    | **OS-enforced:** cannot obtain the wrapping key without the OS showing its own Touch ID / Hello prompt; it can still read termiHub's memory while the store is unlocked, or keylog the master password. **App-enforced (unsigned builds, fallback):** not in scope — it can read the keychain item without a prompt; Settings says "Less secure: …"         |
| Unit tests popping real prompts or silently succeeding                   | In test builds the platform verifier and the OS-enforced protector are always the unavailable ones and the wrapping-key slot is in-memory; tests inject a scripted `MockVerifier` / `MockHwKey`                                                                                                                                                             |

**Known limitations.** Release builds are self-signed, without a Developer ID, so on macOS every
build uses the app-enforced path (Settings: "Less secure: …"). A build signed with a Developer ID
and the `keychain-access-groups` entitlement would upgrade existing enrollments on their next
unlock. The release pipeline's Developer ID mode (off until the maintainer provides the
certificate, see [contributing.md](../contributing.md#developer-id-signing-and-notarization))
does not add that entitlement: it needs an Apple provisioning profile as well. Switching
the signing identity changes the app's designated requirement, so macOS asks once more for each
keychain item the previous release saved.
Windows uses the OS-enforced Hello key wherever Hello key credentials are set up. Windows cannot
detect a newly enrolled finger. Linux has no biometric unlock (polkit verifies export only).
