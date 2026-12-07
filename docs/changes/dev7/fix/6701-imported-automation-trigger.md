### Fixed

- Automations: an automation imported from a file now always arrives with its
  triggers off (hotkey, connect, disconnect and output match), even when the file
  says they are on, so an imported hotkey does nothing until you turn it on. The
  backend enforces this as well as the import dialog (#6701).
- Settings: "Allow automations to run local programs" is disabled while
  experimental features are off, and says so with a link to General settings,
  instead of looking usable and doing nothing (#6701).
