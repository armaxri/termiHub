### Fixed

- Starred connections in the Saved tree show their filled star at rest, not
  only on hover, and Favorites rows line up with the Saved tree's root rows.
- The CSV inventory import has a checkbox per host and a select-all box, like
  the other importers. Hosts already in the folder are muted, and the dialog
  names the CSV file it reads.
- The MobaXterm import's "Choose another file…" no longer flashes green. Its
  warning icons sit beside the first line of a note. A missing key file is
  named by its file name, with the full path in a tooltip.
- The ssh-config import is titled "Import from ~/.ssh/config", like the
  other importers.
- The restore notice makes Undo restore its primary action. "Show safety copy"
  is a link, and Delete safety copy sits on a row of its own.
- On a service whose agent cannot be reached, the stop control reads "Stop
  when back" instead of a bare square.
- The remote desktop toolbar names its icon-only actions in tooltips. A
  disabled Files button says why in its tooltip.
- In a narrow transfer view the copy buttons read "Copy to remote" and "Copy
  to local".
- The automation trigger switch's tooltip starts with its state ("Triggers on").
- A host that cannot report stats now reads "this host can't report CPU,
  memory and disk (no sh for exec)" in the status bar.
- In the narrow sidebar, the agent update strip keeps Later and the update
  button together. A focused sidebar resize handle shows one highlight, not
  two.
- A Settings page with a dot (such as Passwords) explains the dot in its
  tooltip.
- The status-bar telnet chip uses the telnet glyph that the tab and sidebar
  show.
