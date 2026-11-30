### Changed

- Automations: "To save: give it a name." in the editor's footer is a link that
  scrolls to the Name field and focuses it (#6249).
- Automations: "Special keys" in a Type keys step looks like a button, with a
  keyboard icon and a chevron. Move arrows that cannot act are hidden instead
  of barely dimmed, and a row that is only Enter keys no longer offers
  "Add Enter" (#6249).
- Automations: closing an automation that cannot be saved names what to fix
  in the unsaved-changes prompt, e.g. an unknown escape in a step (#6249).
- Automations: "When you run it" carries an info icon instead of a play
  triangle, and the Add step menu's group label reads "More" (#6249).
- Automations: an automation row's trigger line ("Triggers off · Hotkey
  Ctrl+Alt+Shift+F9") stays on one line; the whole line is its tooltip (#6249).
- Automations: the import summary marks a workflow whose step will fail with
  the warning icon and "imported, with a step to fix", and lists what needs
  attention first (#6249).
- Import and export use one icon pair everywhere: import and restore show an
  arrow into a tray, export and back up an arrow out of one. They were the
  other way round (#6249).
