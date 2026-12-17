### Added

- **Settings → General → Default shell** offers **Other shell…**, which takes
  the path of a shell termiHub does not detect (tcsh, ksh, a shell under a
  custom prefix, a wrapper script), typed or chosen with **Choose file…**.
  New terminal opens it, and a path that is missing, a folder or not
  executable gets a warning under the field.
- A local shell connection's **Shell executable path** has a **Choose file…**
  button.

### Fixed

- **New terminal** opens the shell chosen in **Settings → General → Default
  shell**; it opened the platform default shell instead.

<!-- system-test: tests/system/tests/test_default_shell_other_path.py -->
