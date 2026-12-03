### Fixed

- Backup restore: the question about what a restore left switched off waits until the
  automations, schedules, tunnels and file servers it lists have loaded, so it no longer
  shows entries without their steps or fails with "not found" right after the restart
  (#6350).
