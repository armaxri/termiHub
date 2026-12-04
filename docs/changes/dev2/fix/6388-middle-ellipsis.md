### Fixed

- Names cut in their middle (services, schedules, automation history, tunnel diagrams and tab
  titles) no longer show a gap after the "…" and are cut between words when they have spaces:
  `Edge gateway in the…datacenter rack` instead of `Edge gate…    datacenter rack`, and
  `Production database…datacenter` instead of `Production…tacenter`. A short host such as
  `localhost:1080` or `192.168.1.20:6969` is never cut in its middle; only its scheme gives way
  (#6388).
