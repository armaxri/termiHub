### Fixed

- Monitors and Services: with several rows selected, a run action that applies
  to none of them now reads "Start" instead of "Start 0". Its reason stands
  under it for mouse users too, and it names the real cause, such as "1 is
  already running, 1 needs setting up again" or "needs an SSH connection
  chosen". Before, it wrongly said "All of them already run" (#9969).
