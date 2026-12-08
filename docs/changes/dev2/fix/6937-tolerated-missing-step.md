### Changed

- Before an automation runs, the run dialog, its multi-terminal confirmation and
  the command palette now say when one of its steps runs a deleted automation
  that the run goes on past (continue on error): "Step N runs a deleted
  automation and will be skipped". When that step sits in a branch, they say the
  run may stop there (#6937).
