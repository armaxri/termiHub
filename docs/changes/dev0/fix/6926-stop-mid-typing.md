### Fixed

- Automations: stopping a run while a "Type keys" step is typing no longer
  leaves the half-typed command at the prompt unannounced. The stop toast now
  says which step's keys may still be on the command line, offers to show that
  terminal, and stays until you dismiss it. termiHub does not clear the line
  itself, because the terminal may not be at a shell prompt (#6926).
