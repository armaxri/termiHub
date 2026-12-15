### Fixed

- Master password: saving a credential while the master password is being changed no
  longer risks leaving the vault sealed under the old password or dropping the saved
  credential. A credential that fails to save is no longer kept in memory as if it had
  been stored (#7675).

### Security

- Key material and decrypted secrets are now wiped from memory after use: the key derived
  from a backup or vault password, decrypted backup and import contents, the AES key
  schedule, Argon2's working memory, and credentials entered at a connection prompt
  (#7677).
