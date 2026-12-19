### Added

- SSH: when a server's key changed and the old key is in `~/.ssh/known_hosts`, **Replace trusted
  key…** updates that file (#7819, #8252). A confirmation first names the host and port, the old
  and the new fingerprint and the file. **Replace key in known_hosts** then writes the new key in
  place of only that host's matching entries (plain, hashed or `[host]:port`), saves the previous
  file as `known_hosts.old`, replaces the file in one step with its permissions kept, keeps every
  other line and trusts the new key. termiHub never changes an `@revoked` or `@cert-authority`
  line: when an `@revoked` line covers the host, the confirmation names it and replaces nothing.
  If the file cannot be read or written, the confirmation says why, nothing is changed, and it
  shows the `ssh-keygen -R` command to run instead.

<!-- system-test: tests/system/tests/test_product_run_ssh.py -->
