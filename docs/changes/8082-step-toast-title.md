### Fixed

- Automations: when a step fails, the toast's title names the step in one short line (#8082).
  A "Run local process" step is named by its program ("Run local process: touch"), without its
  folder or arguments, and other long steps are shortened with "…". The full command is under
  "Details" in the toast, so a long command line no longer makes the toast cover the terminal.
