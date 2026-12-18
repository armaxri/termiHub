### Changed

- Automations: the Automations sidebar reads like the Connections sidebar (#8097). Each
  automation is one row with an icon and its name: a bolt for one that starts by itself, a
  keyboard for typed keys, a list for steps. At most one mark follows the name, for a run that is
  under way, waiting for you, failed, cannot run or needs a look. Run (Stop while it runs) and "…"
  show when you point at or select the row. What the row used to show under the name is still
  there: the description, what starts it, its next scheduled run, where it runs and why it cannot
  run are in the row's tooltip, and switching its triggers on or off, showing or stopping each
  terminal it runs on and opening the setting that blocks it are entries of its menu. The list's
  header counts the automations only while it is closed.
