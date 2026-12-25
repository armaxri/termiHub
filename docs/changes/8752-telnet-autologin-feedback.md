### Fixed

- Telnet: an auto-login that fails is no longer silent. When the device asks
  for the login or password again after termiHub sent the password, a strip
  above the terminal says "Auto-login was rejected" and offers Update
  credentials and Edit connection. When no login or password prompt appears
  within the prompt timeout, it says "Auto-login stopped: no password prompt
  within 10 s", shows the last line the device printed, and Edit connection
  opens the connection on that prompt pattern. The session stays open for a
  manual sign-in, auto-login never retries, and the password is never shown
  (#8752).

<!-- system-test: tests/system/tests/test_telnet.py -->
