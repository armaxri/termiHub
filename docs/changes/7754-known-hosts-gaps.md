### Security

- SSH host keys: termiHub now reads `known_hosts` the way OpenSSH does. A key
  marked `@revoked` is refused without a prompt. A host recorded only with a
  key of another type warns as a changed key instead of offering first
  contact, and termiHub asks the server for the recorded key type first. Lines
  termiHub cannot read are skipped instead of hiding the rest of the file;
  wildcard and negated host patterns work; and the system-wide
  `/etc/ssh/ssh_known_hosts` (`%ProgramData%\ssh\ssh_known_hosts` on Windows)
  is read as well (#7754).
