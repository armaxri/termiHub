### Changed

- Picking the wrong file is no longer a dead end (#6813). Restore backup recognises a connections
  export and a password export from an older termiHub, says what the file is and offers **Import
  connections…** or **Restore passwords from an older export…** right there. Onboarding hosts
  from a file and importing connections now show why a file could not be read (for example
  "Could not read hosts.csv: line 4: it is not a text file"), and the inventory section names the
  accepted CSV columns, which the "No hosts found" message repeats.
