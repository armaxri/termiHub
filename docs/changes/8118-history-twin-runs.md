### Changed

- Automations: when a History run's second line is short of room, the trigger now gives way
  before the terminal, so runs of one automation on different terminals read apart (#8118). Two
  runs told apart only by their terminal keep it at every sidebar width, cut so the part where
  the terminal names differ stays (`pr-a…local-1` beside `pr-a…ssh-1`); their time and outcome
  word give way first, and the outcome icon still shows how each run ended.
