### Changed

- Automations: from a failed run, "Edit step N" opens the editor on the step
  that failed, with the steps around it opened, the step scrolled into view,
  its first field focused and why it failed shown at its top until it is
  edited. History's run details, the run's row menu and the failure toast
  offer it; a wait that timed out offers "Run again…" and "Edit step N"
  (#8295).
- Automations: a step's "Add step below…" opens the step kinds where the new
  step will go, below its row, and marks that gap with a line while the list
  is open. Before, the kinds opened beside the menu, over the steps (#8299).
