### Fixed

- Local shell: Shell ▸ Custom... now needs a shell executable path. While it is
  empty, Save is blocked and says the path is still needed. A typed path is
  checked as you type, the same check as Settings ▸ Default shell ▸ Other
  shell…, and a path that is not found, is a folder or is not executable is
  named under the field and blocks Save. A saved connection with an empty
  custom path no longer opens the default shell: connecting shows "Couldn't
  start the shell" (#9502).
