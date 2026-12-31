### Fixed

- Set up agent: the source texts no longer point at a system and processor
  "chosen above"; they name the system shown above and say the build can be
  changed under Details. The architecture warning and the failed-detection
  next step say "agent file" instead of "binary", and the system line reads
  "For Linux on riscv64" in every state, matching the warning and Details
  (#9973).
