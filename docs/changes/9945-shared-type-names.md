### Fixed

- Connection kinds read the same everywhere: the schedule and trigger connection pickers, the
  close and workspace-launch loss lists and the fleet onboarding template list now name a
  connection's type as the command palette does ("SSH", "Local shell", a plugin's own name)
  instead of its raw id (`ssh`, `local`) (#9945).
