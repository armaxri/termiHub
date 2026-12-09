### Changed

- Deleting a connection now names the automations whose triggers use it and
  the schedules that run on it, and says they will stop. Such a delete always
  asks first (#7159).
- A connection's tooltip and its editor say which automations run when it
  connects, and the editor links to each one (#7159).

### Added

- Terminal tabs have **Run automation…** in their menu. It opens the run
  picker aimed at that terminal (#7159).
