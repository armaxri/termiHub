### Changed

- Automations: when a run fails at a step inside a Condition or a Loop, the
  failure toast, the History's run details and the run's row menu offer "Edit
  step N.M" (for example "Edit step 4.1"), and the editor opens on that inner
  step, with its Condition or Loop opened, instead of on the container. The
  History names the inner step too ("Failed at step 4.1 of 5"). Runs recorded
  before still open the top-level step (#8326).
