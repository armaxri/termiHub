### Fixed

- SSH: a wrong key passphrase, a key the server refused and a sign-in method the server does not
  accept are now told apart (#8841, #8842). A passphrase that does not unlock the key is headed
  "Wrong passphrase" and asks for the passphrase again. A key the server refused keeps "Key not
  accepted" and no longer reopens the passphrase prompt, because the passphrase was right. A
  server that does not accept the connection's method (OpenSSH's `Permission denied
(publickey)`) shows "This server doesn't accept password sign-in" (or key sign-in), lists what
  it accepts, such as "It accepts: public key", and offers **Edit connection** instead of asking
  for the same secret again. A saved secret is never marked as rejected in those cases. This
  applies to direct and agent-hosted SSH sessions, remote agents and a VNC connection's linked
  SSH file route.
