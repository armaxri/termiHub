### Fixed

- Automations: a run that fails on several terminals now says it the way a run
  on one terminal does. When every terminal failed at the same step, the toast
  names that step ("failed at step 2 (Wait for output: deployed) on Bash,
  Bash 2") and offers Edit step 2. Its Run again… opens the run picker with only
  the terminals that failed checked. A typed-keys run that loses its terminal
  shows the same failure toast, with Run again… and History instead of Edit
  (#8583).
