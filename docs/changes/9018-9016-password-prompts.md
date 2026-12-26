### Fixed

- Connect password prompt: an empty field no longer submits. Connect is
  disabled until a password or passphrase is typed, and Enter does nothing,
  the same as the Unlock and sudo prompts. Before, a terminal connect sent the
  empty password to the server and spent one of its sign-in attempts, and a
  remote-agent connect closed the prompt without a word (#9018).
- Update credentials and Save as connection now use the same "Save password"
  row as the connect prompt. With saving off they say "Passwords aren't saved"
  with a "Turn on saving…" link, instead of hiding the box or showing a
  disabled one. Before any storage choice, ticking the box only ticks it;
  termiHub asks where to keep the password once the reconnect succeeds or the
  connection is saved (#9016).
