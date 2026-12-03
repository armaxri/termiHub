### Fixed

- Automation history: a run another automation started sits under its caller,
  one step in; opened details line up with the row's text; row titles use the
  same size as the automation list; the clear confirmation no longer repeats
  its title (#6342).
- Connection editor: the `${VAR}` hint stays inside the field it belongs to,
  and path fields' browse buttons are a folder icon named "Choose folder…" or
  "Choose file…" (#6342).
- Terminal: a failed command's mark is a clear "[" bracket next to the solid
  success bar, so it does not rely on colour (#6342).
- Sidebars: description and status lines start at the name's left edge in
  every view; a schedule's cadence no longer splits across lines; the
  Services run button is the same outline play icon as elsewhere; a filter
  that matches only an agent's connections shrinks the empty Saved section;
  plugin descriptions show two lines (#6342).
- Services: "Don't start" and "Cancel" look like buttons; a waiting service
  says "Waits until 08:45" in its own sentence; an offline agent's stopped
  services stand under its line too; Not reachable has a slashed ring of its
  own; the running count is no longer repeated above the list; a tunnel to
  the SSH server names its port in its generated description (#6342).
