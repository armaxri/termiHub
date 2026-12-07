### Fixed

- Connections: clicking away from the folder name field no longer throws the typed name away.
  A valid name creates or renames the folder; an empty or unchanged one cancels, and a name
  that clashes stays open with its message (#6843).
- Connections: creating a folder with a name its neighbours already use is refused inline, as
  rename already does, instead of the folder silently becoming `<name> (1)` (#6843).
