### Fixed

- Automations: a step-by-step run now stops the same way as one that types keys.
  The terminal toolbar shows its Stop chip ("Stop “Health check” (step 2 of 3)"),
  the palette's Run automation… stops it, and the "Running automation…" toast
  offers Stop and Hide. Hide takes the toast off screen while the run goes on, so
  two long runs no longer leave two toasts over the terminal (#8581).
