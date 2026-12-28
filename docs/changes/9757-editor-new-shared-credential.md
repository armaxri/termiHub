### Added

- Connection editor: the Password source and Passphrase source list ends with
  **New shared credential…**. It opens the same dialog as Settings ▸ Passwords,
  with the Kind already set, and selects the new credential once it is created.
  A locked password store asks to unlock first. While no shared credential of
  that kind exists, a hint line under the authentication fields offers the same
  entry. "Settings ▸ Passwords" in these hints is now a link to the Shared
  credentials section (#9757).

<!-- system-test: tests/system/tests/test_editor_new_shared_credential.py -->
