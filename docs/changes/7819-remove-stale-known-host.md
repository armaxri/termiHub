### Added

- SSH: when a server's key changed and the old key is in `~/.ssh/known_hosts`, **Host key
  changed** offers **Remove old key…** (#7819). After a confirmation that names the host and
  port, the old and the new fingerprint and the file, termiHub removes only that host's matching
  entries (plain, hashed or `[host]:port`, like `ssh-keygen -R`), saves the previous file as
  `known_hosts.old`, keeps the file's permissions and every other entry, and trusts the new key.
  If the file cannot be written, the confirmation says why and nothing is changed.

<!-- system-test: tests/system/tests/test_product_run_ssh.py -->
