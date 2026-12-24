### Changed

- Open connections lists the services that need a look first (an error before the running ones),
  as the Services view does. The Quit dialog lists the services someone is connected to first
  (#8420).
- Open connections and the Quit dialog say "3 more below" when their list is cut, the cue the
  transfer panel already shows (#8420).
- Open connections says an agent's state in the app's state words ("Connected", not
  "connected") (#8420).

### Fixed

- An address keeps its port: Open connections never cuts `localhost:15432` beside a long machine
  name, and tooltips no longer wrap `agent-lab.example.com:` / `15432` (#8420).
- At the narrowest Services sidebar a group's name stays whole; its counts give way and the
  group's tooltip names them in full (#8420).
